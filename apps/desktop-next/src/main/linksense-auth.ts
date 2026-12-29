import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { aiHarnessKindSchema, DEFAULT_AI_HARNESS } from '@linksense/shared'
import {
  authUserSchema,
  authSessionSchema,
  type AuthUser,
} from '@linksense/shared/auth'
import {
  DESKTOP_LEGACY_BUILD_SENTINEL,
  DESKTOP_PROTOCOL_HEADER,
  desktopProtocolVersion,
} from '@linksense/shared/client-build'
import type { DesktopInstanceDescriptor } from '@linksense/shared/desktop-device'
import {
  desktopLoginAuthorizeInputSchema,
  desktopLoginChallengeSchema,
  desktopLoginCodeSchema,
  desktopLoginExchangeInputSchema,
  desktopLoginRedirectUri,
} from '@linksense/shared/desktop-login'
import { z } from 'zod'

import type {
  LinkSenseBootstrapState,
  LinkSenseConnectionState,
} from '../shared/linksense'
import { inspectLinkSenseInstance } from './linksense-instance.ts'
import { waitWithSignal } from './wait-with-signal.ts'
import {
  LinkSenseSessionStore,
  type StoredLinkSenseSession,
} from './linksense-session-store.ts'

const LOGIN_TIMEOUT_MS = 5 * 60_000
const ACCESS_TOKEN_SKEW_MS = 60_000
const JSON_RESPONSE_MAX_BYTES = 2 * 1024 * 1024
export const REFRESH_COOKIE = 'linksense_refresh'

const apiEnvelopeSchema = z
  .object({
    data: z.unknown(),
  })
  .passthrough()

const bootstrapDataSchema = z
  .object({
    initialized: z.boolean().optional(),
    system_name: z.string().optional(),
    organization_display_name: z.string().optional(),
    desktop_cloud_tasks: z.literal(true).optional(),
    ai_harness: aiHarnessKindSchema.optional(),
    default_ai_harness_selection_required: z.boolean().optional(),
    initial_setup_required: z.boolean().optional(),
    available_ai_harnesses: z.array(z.string()).optional(),
    selection_required: z.boolean().optional(),
    maintenance: z
      .object({ active: z.boolean() })
      .passthrough()
      .optional(),
  })
  .passthrough()

type PendingLogin = {
  state: string
  verifier: string
  origin: string
  descriptor: DesktopInstanceDescriptor
  resolve: (code: string) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export interface LinkSenseAuthClientOptions {
  openExternal: (url: string) => Promise<void>
  fetcher?: typeof fetch
  now?: () => number
  appVersion?: string
}

export function linkSenseAccountScope(state: LinkSenseConnectionState): string | null {
  if (!state.origin || !state.instance || !state.user) return null
  return JSON.stringify([state.origin, state.instance.id, state.user.id])
}

export class LinkSenseSessionExpiredError extends Error {
  constructor() {
    super('LinkSense session expired')
    this.name = 'LinkSenseSessionExpiredError'
  }
}

function randomProof(): string {
  return randomBytes(32).toString('base64url')
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomProof()
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

function desktopHeaders(json = false): Record<string, string> {
  return {
    accept: 'application/json',
    [DESKTOP_PROTOCOL_HEADER]: String(desktopProtocolVersion),
    'x-linksense-client-build': DESKTOP_LEGACY_BUILD_SENTINEL,
    ...(json ? { 'content-type': 'application/json' } : {}),
  }
}

function hasDesktopProtocol(response: Response): boolean {
  return response.headers.get(DESKTOP_PROTOCOL_HEADER) === String(desktopProtocolVersion)
}

function setCookies(headers: Headers): string[] {
  const extended = headers as Headers & { getSetCookie?: () => string[] }
  if (typeof extended.getSetCookie === 'function') return extended.getSetCookie()
  const raw = headers.get('set-cookie')
  return raw ? raw.split(/,(?=\s*[^;,\s]+=)/u) : []
}

function refreshTokenFrom(headers: Headers): string | null {
  for (const cookie of setCookies(headers)) {
    const pair = cookie.split(';', 1)[0] ?? ''
    const separator = pair.indexOf('=')
    if (separator < 1) continue
    const name = pair.slice(0, separator).trim()
    if (name !== REFRESH_COOKIE) continue
    const value = pair.slice(separator + 1).trim()
    if (value.length >= 32 && value.length <= 16_384) return value
  }
  return null
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (Buffer.byteLength(text, 'utf8') > JSON_RESPONSE_MAX_BYTES) {
    throw new Error('LinkSense response is too large')
  }
  if (!text) throw new Error('LinkSense returned an empty response')
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('LinkSense returned invalid JSON')
  }
}

export class LinkSenseAuthClient {
  private stored: StoredLinkSenseSession | null = null
  private readonly refreshes = new WeakMap<StoredLinkSenseSession, Promise<void>>()
  private descriptor: DesktopInstanceDescriptor | null = null
  private user: AuthUser | null = null
  private accessToken: string | null = null
  private accessExpiresAt = 0
  private bootstrapState: LinkSenseBootstrapState | null = null
  private pending: PendingLogin | null = null
  private readonly fetcher: typeof fetch
  private readonly now: () => number
  private readonly store: LinkSenseSessionStore
  private readonly options: LinkSenseAuthClientOptions

  constructor(
    store: LinkSenseSessionStore,
    options: LinkSenseAuthClientOptions,
  ) {
    this.store = store
    this.options = options
    this.fetcher = options.fetcher ?? fetch
    this.now = options.now ?? Date.now
  }

  status(): LinkSenseConnectionState {
    const origin = this.stored?.origin ?? null
    return {
      origin,
      instance: this.stored
        ? {
            id: this.stored.instanceId,
            displayName: this.stored.displayName,
            minimumDesktopVersion: this.stored.minimumDesktopVersion,
          }
        : null,
      user: this.user
        ? {
            id: this.user.id,
            name: this.user.name,
            email: this.user.email,
            role: this.user.role,
            runningMessageAction: this.user.running_message_action,
          }
        : null,
      signedIn:
        !!this.stored &&
        !!this.user &&
        !!this.accessToken &&
        this.now() < this.accessExpiresAt,
      bootstrap: this.bootstrapState ? { ...this.bootstrapState } : null,
    }
  }

  async restore(): Promise<LinkSenseConnectionState> {
    const stored = await this.store.load()
    if (!stored) return this.status()
    this.stored = stored
    this.descriptor = {
      instance_id: stored.instanceId,
      display_name: stored.displayName,
      desktop_login_path: stored.loginPath,
      minimum_desktop_version: stored.minimumDesktopVersion,
    }
    try {
      await this.refreshAccessToken()
      await this.loadBootstrap()
    } catch {
      this.user = null
      this.accessToken = null
      this.accessExpiresAt = 0
      this.bootstrapState = null
    }
    return this.status()
  }

  async login(rawOrigin: string): Promise<LinkSenseConnectionState> {
    if (this.pending) throw new Error('LinkSense sign-in is already in progress')
    const inspected = await inspectLinkSenseInstance(
      rawOrigin,
      this.fetcher,
      this.options.appVersion,
    )
    const { verifier, challenge } = createPkcePair()
    const state = randomProof()
    const authorization = new URL(inspected.descriptor.desktop_login_path, inspected.origin)
    authorization.searchParams.set('redirect_uri', desktopLoginRedirectUri)
    authorization.searchParams.set('state', state)
    authorization.searchParams.set('code_challenge', challenge)
    authorization.searchParams.set('code_challenge_method', 'S256')

    const codePromise = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending?.state === state) this.pending = null
        reject(new Error('LinkSense sign-in timed out'))
      }, LOGIN_TIMEOUT_MS)
      timer.unref?.()
      this.pending = {
        state,
        verifier,
        origin: inspected.origin,
        descriptor: inspected.descriptor,
        resolve,
        reject,
        timer,
      }
    })

    // A browser can answer (or cancel) before openExternal resolves.
    const [code] = await Promise.all([
      codePromise,
      Promise.resolve().then(() => this.options.openExternal(authorization.toString())),
    ]).catch(error => {
      this.cancelPending(state, error instanceof Error ? error : new Error(String(error)))
      throw error
    })
    return this.finishLogin(inspected.origin, inspected.descriptor, code, verifier)
  }

  async handleCallback(rawUrl: string): Promise<boolean> {
    if (!rawUrl.startsWith(desktopLoginRedirectUri + '?') || rawUrl.includes('#')) return false
    let callback: URL
    try {
      callback = new URL(rawUrl)
    } catch {
      return false
    }
    if (callback.searchParams.size !== 2) return false
    const state = callback.searchParams.get('state')
    const code = callback.searchParams.get('code')
    if (!state || !desktopLoginChallengeSchema.safeParse(state).success) return false

    const pending = this.pending
    if (!pending) return false
    const expected = Buffer.from(pending.state)
    const actual = Buffer.from(state)
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false

    if (callback.searchParams.get('error') === 'access_denied') {
      this.cancelPending(state, new Error('DESKTOP_LOGIN_CANCELLED'))
      return true
    }
    if (!code || !desktopLoginChallengeSchema.safeParse(code).success) return false
    clearTimeout(pending.timer)
    this.pending = null
    pending.resolve(code)
    return true
  }

  async logout(): Promise<void> {
    const stored = this.stored
    if (stored) {
      try {
        await this.revokeRefreshSession(stored.origin, stored.refreshToken)
      } catch {
        // Local sign-out is authoritative even if the server is unreachable.
      }
    }
    await this.clearSession()
  }

  async revokeRefreshSession(origin: string, refreshToken: string): Promise<void> {
    const response = await this.fetcher(new URL('/api/v1/auth/logout', origin), {
      method: 'POST',
      headers: { ...desktopHeaders(true), cookie: REFRESH_COOKIE + '=' + refreshToken },
      body: '{}',
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    })
    await response.body?.cancel()
  }

  async createEditorSession(origin: string, scope: string, signal: AbortSignal): Promise<string> {
    const { verifier, challenge } = createPkcePair()
    const body = desktopLoginAuthorizeInputSchema.parse({
      redirect_uri: desktopLoginRedirectUri,
      state: randomProof(),
      code_challenge: challenge,
      code_challenge_method: 'S256',
    })
    const response = await this.authorizedRequest('/api/v1/auth/desktop/authorize', {
      method: 'POST',
      headers: desktopHeaders(true),
      body: JSON.stringify(body),
      signal,
    }, scope)
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('LinkSense could not authorize the editor')
    }
    const data = apiEnvelopeSchema.parse(await readJson(response)).data
    const { code } = desktopLoginCodeSchema.parse(data)
    signal.throwIfAborted()
    if (linkSenseAccountScope(this.status()) !== scope) throw new LinkSenseSessionExpiredError()
    return this.exchangeCode(origin, code, verifier, signal)
  }

  async bootstrap(): Promise<LinkSenseBootstrapState> {
    await this.loadBootstrap()
    if (!this.bootstrapState) throw new Error('LinkSense bootstrap is unavailable')
    return { ...this.bootstrapState }
  }

  async authorizedRequest(pathname: string, init: RequestInit = {}, scope?: string): Promise<Response> {
    return this.authorizedRequestInternal(pathname, init, scope)
  }

  async setRunningMessageAction(input: unknown, accountScope: string): Promise<void> {
    const action = authUserSchema.shape.running_message_action.parse(input)
    const response = await this.authorizedRequest('/api/v1/me', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ running_message_action: action }),
      signal: AbortSignal.timeout(10_000),
    }, accountScope)
    if (!response.ok) throw new Error('Could not update LinkSense preference')
    const preference = z.object({
      id: authUserSchema.shape.id,
      running_message_action: authUserSchema.shape.running_message_action,
    }).parse(apiEnvelopeSchema.parse(await readJson(response)).data)
    if (linkSenseAccountScope(this.status()) !== accountScope || preference.id !== this.user?.id) {
      throw new LinkSenseSessionExpiredError()
    }
    this.user = { ...this.user, running_message_action: preference.running_message_action }
  }

  /**
   * Send a request to the signed-in origin with a caller-supplied bearer token.
   * The desktop local-model relay uses this for one-time grants; the account
   * access token must never replace the grant on the proxy request.
   */
  async requestWithBearer(
    pathname: string,
    bearer: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const stored = this.stored
    if (!stored) throw new LinkSenseSessionExpiredError()
    const headers = new Headers(init.headers)
    if (!headers.has('accept')) headers.set('accept', 'application/json')
    headers.set(DESKTOP_PROTOCOL_HEADER, String(desktopProtocolVersion))
    headers.set('x-linksense-client-build', DESKTOP_LEGACY_BUILD_SENTINEL)
    headers.set('authorization', `Bearer ${bearer}`)
    return this.fetcher(new URL(pathname, stored.origin), {
      ...init,
      headers: Object.fromEntries(headers.entries()),
      redirect: 'error',
    })
  }

  private cancelPending(state: string, error: Error): void {
    const pending = this.pending
    if (!pending || pending.state !== state) return
    clearTimeout(pending.timer)
    this.pending = null
    pending.reject(error)
  }

  private async finishLogin(
    origin: string,
    descriptor: DesktopInstanceDescriptor,
    code: string,
    verifier: string,
  ): Promise<LinkSenseConnectionState> {
    const refreshToken = await this.exchangeCode(origin, code, verifier)
    this.user = null
    this.accessToken = null
    this.accessExpiresAt = 0
    this.bootstrapState = null
    this.stored = {
      version: 1,
      origin,
      instanceId: descriptor.instance_id,
      displayName: descriptor.display_name,
      loginPath: descriptor.desktop_login_path,
      minimumDesktopVersion: descriptor.minimum_desktop_version,
      refreshToken,
    }
    this.descriptor = descriptor
    await this.store.save(this.stored)

    try {
      await this.refreshAccessToken()
      await this.loadBootstrap()
    } catch (error) {
      if (error instanceof LinkSenseSessionExpiredError) await this.clearSession()
      throw error
    }
    return this.status()
  }

  private async exchangeCode(origin: string, code: string, verifier: string, signal?: AbortSignal): Promise<string> {
    const input = desktopLoginExchangeInputSchema.parse({
      code,
      code_verifier: verifier,
      redirect_uri: desktopLoginRedirectUri,
    })
    const response = await this.fetcher(new URL('/api/v1/auth/desktop/exchange', origin), {
      method: 'POST',
      headers: desktopHeaders(true),
      body: JSON.stringify(input),
      redirect: 'error',
      signal,
    })
    if (response.status !== 204 || !hasDesktopProtocol(response)) {
      throw new Error('LinkSense desktop login exchange failed')
    }
    const refreshToken = refreshTokenFrom(response.headers)
    if (!refreshToken) throw new Error('LinkSense did not issue a refresh session')
    return refreshToken
  }

  private async refreshAccessToken(signal?: AbortSignal | null): Promise<void> {
    const stored = this.stored
    if (!stored) throw new LinkSenseSessionExpiredError()
    signal?.throwIfAborted()
    // The server rotates the cookie. Cancel only this caller's wait, never a shared rotation.
    let refresh = this.refreshes.get(stored)
    if (!refresh) {
      refresh = this.rotateAccessToken(stored).finally(() => this.refreshes.delete(stored))
      this.refreshes.set(stored, refresh)
    }
    return signal ? waitWithSignal(refresh, signal) : refresh
  }

  private async rotateAccessToken(stored: StoredLinkSenseSession): Promise<void> {
    const response = await this.fetcher(new URL('/api/v1/auth/refresh', stored.origin), {
      method: 'POST',
      signal: AbortSignal.timeout(30_000),
      headers: {
        ...desktopHeaders(),
        cookie: `${REFRESH_COOKIE}=${stored.refreshToken}`,
      },
      redirect: 'error',
    })
    if (this.stored !== stored) {
      if (this.stored?.origin === stored.origin && this.stored.instanceId === stored.instanceId &&
          this.accessToken && this.accessExpiresAt > this.now()) return
      throw new LinkSenseSessionExpiredError()
    }
    if (response.status === 401 || response.status === 403) {
      await this.clearSession()
      throw new LinkSenseSessionExpiredError()
    }
    if (!response.ok || !hasDesktopProtocol(response)) {
      throw new Error(`LinkSense session refresh failed (HTTP ${response.status})`)
    }

    const parsed = apiEnvelopeSchema.parse(await readJson(response))
    const session = authSessionSchema.parse(parsed.data)
    if (this.stored !== stored) throw new LinkSenseSessionExpiredError()
    const rotated = refreshTokenFrom(response.headers)
    if (rotated) {
      // Keep the same refresh key until the rotated credential is durable.
      stored.refreshToken = rotated
      await this.store.save(stored)
      if (this.stored !== stored) throw new LinkSenseSessionExpiredError()
    }
    this.user = session.user
    this.accessToken = session.access_token
    this.accessExpiresAt = Date.parse(session.access_token_expires_at)
  }

  private async ensureAccessToken(signal?: AbortSignal | null): Promise<void> {
    if (!this.stored) throw new LinkSenseSessionExpiredError()
    if (
      this.accessToken &&
      this.accessExpiresAt - ACCESS_TOKEN_SKEW_MS > this.now()
    ) {
      return
    }
    await this.refreshAccessToken(signal)
  }

  private async authorizedRequestInternal(pathname: string, init: RequestInit = {}, scope?: string): Promise<Response> {
    const assertScope = () => {
      if (scope !== undefined && linkSenseAccountScope(this.status()) !== scope)
        throw new LinkSenseSessionExpiredError()
      init.signal?.throwIfAborted()
    }
    assertScope()
    await this.ensureAccessToken(init.signal)
    const stored = this.stored
    if (!stored || !this.accessToken) throw new LinkSenseSessionExpiredError()
    const request = () => {
      assertScope()
      const headers = new Headers(init.headers)
      if (!headers.has('accept')) headers.set('accept', 'application/json')
      headers.set(DESKTOP_PROTOCOL_HEADER, String(desktopProtocolVersion))
      headers.set('x-linksense-client-build', DESKTOP_LEGACY_BUILD_SENTINEL)
      headers.set('authorization', `Bearer ${this.accessToken}`)
      return this.fetcher(new URL(pathname, stored.origin), {
        ...init,
        headers: Object.fromEntries(headers.entries()),
        redirect: 'error',
      })
    }
    let response = await request()
    if (response.status === 401 || (response.status === 403 && scope === undefined)) {
      assertScope()
      await this.refreshAccessToken(init.signal)
      response = await request()
    }
    return response
  }

  private async loadBootstrap(): Promise<void> {
    const scope = linkSenseAccountScope(this.status())
    if (!scope) throw new LinkSenseSessionExpiredError()
    const response = await this.authorizedRequestInternal(
      '/api/v1/system/bootstrap', { signal: AbortSignal.timeout(10_000) }, scope,
    )
    if (!response.ok || !hasDesktopProtocol(response)) {
      throw new Error(`LinkSense bootstrap failed (HTTP ${response.status})`)
    }
    const parsed = apiEnvelopeSchema.parse(await readJson(response))
    const data = bootstrapDataSchema.parse(parsed.data)
    if (scope !== linkSenseAccountScope(this.status())) throw new LinkSenseSessionExpiredError()
    this.bootstrapState = {
      initialized: data.initialized === true,
      systemName:
        data.system_name ??
        data.organization_display_name ??
        this.descriptor?.display_name ??
        'LinkSense',
      desktopCloudTasks: data.desktop_cloud_tasks === true,
      aiHarness: data.ai_harness ?? DEFAULT_AI_HARNESS,
      availableAiHarnesses: data.available_ai_harnesses ?? [],
      selectionRequired: data.initial_setup_required === true ||
        (data.default_ai_harness_selection_required ?? data.selection_required) === true,
    }
  }

  private async clearSession(): Promise<void> {
    this.stored = null
    this.descriptor = null
    this.user = null
    this.accessToken = null
    this.accessExpiresAt = 0
    this.bootstrapState = null
    await this.store.clear()
  }
}
