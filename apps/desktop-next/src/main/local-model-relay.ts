import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import { finished } from 'node:stream/promises'
import type { AddressInfo } from 'node:net'
import { z } from 'zod'
import { readProviderError } from './model-providers.ts'
import { failureText, safeFailureText } from '../shared/failure-message.ts'

const maxRequestBody = 16 * 1024 * 1024
const requestTimeoutMs = 15 * 60_000
const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,239}$/u

export interface LocalModelRelayAuth {
  accountScope(): string | null
  authorizedRequest(pathname: string, init: RequestInit, scope: string): Promise<Response>
  requestWithBearer(
    pathname: string,
    bearer: string,
    init?: RequestInit,
  ): Promise<Response>
}

export interface LocalModelRelay {
  /** Private Responses endpoint used by the gateway. */
  url: string
  /** Per-process bearer token held by the main process. */
  token: string
  close(): Promise<void>
}

interface GrantEnvelope {
  success?: boolean
  data?: { token?: unknown }
}

type GrantResult =
  | { token: string }
  | { status: number; code: string; message?: string }

function bearerToken(request: IncomingMessage): string | null {
  const value = request.headers.authorization
  if (typeof value !== 'string' || !value.startsWith('Bearer ')) return null
  return value.slice('Bearer '.length)
}

function sameToken(actual: string | null, expected: string): boolean {
  if (actual === null) return false
  const left = Buffer.from(actual)
  const right = Buffer.from(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}

function sendError(response: ServerResponse, status: number, code: string, message = code): void {
  if (response.headersSent) {
    response.destroy()
    return
  }
  response.statusCode = status
  response.setHeader('content-type', 'application/json')
  response.setHeader('cache-control', 'no-store')
  response.end(JSON.stringify({ error: { code, message } }))
}

async function readBody(request: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += bytes.length
    if (size > maxRequestBody) return null
    chunks.push(bytes)
  }
  return Buffer.concat(chunks)
}

const grantFailure = z.object({ error: z.object({ code: z.string().regex(/^[A-Za-z][\w.-]{0,119}$/u) }) })

async function grantToken(
  auth: LocalModelRelayAuth,
  model: string,
  scope: string,
  signal: AbortSignal,
): Promise<GrantResult> {
  const response = await auth.authorizedRequest('/api/v1/desktop/local-model/grant', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model }),
    redirect: 'error',
    signal,
  }, scope)
  if (!response.ok) {
    const body = await readProviderError(response, signal)
    const result = grantFailure.safeParse(body)
    return {
      status: response.status >= 400 && response.status <= 599 ? response.status : 502,
      code: result.success ? result.data.error.code : 'DESKTOP_CODEX_REQUEST_FAILED',
      message: safeFailureText(failureText(body)) || undefined,
    }
  }
  const envelope = (await response.json()) as GrantEnvelope
  return envelope.success === true &&
    envelope.data != null &&
    typeof envelope.data.token === 'string' &&
    envelope.data.token.length > 0
    ? { token: envelope.data.token }
    : { status: 502, code: 'DESKTOP_CODEX_REQUEST_FAILED' }
}

function responseHeaders(upstream: Response): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [name, value] of upstream.headers) {
    if (
      name === 'content-length' ||
      name === 'content-encoding' ||
      name === 'transfer-encoding' ||
      name === 'connection' ||
      name === 'keep-alive'
    ) {
      continue
    }
    headers[name] = value
  }
  headers['cache-control'] = 'no-store'
  if ((upstream.headers.get('content-type') ?? '').startsWith('text/event-stream')) {
    headers['x-accel-buffering'] = 'no'
  }
  return headers
}

async function proxy(
  request: IncomingMessage,
  response: ServerResponse,
  auth: LocalModelRelayAuth,
): Promise<void> {
  if (request.method !== 'POST' || request.url !== '/v1/responses') {
    sendError(response, 404, 'NOT_FOUND')
    return
  }
  const expectedHost = request.headers.host
  if (!expectedHost || !expectedHost.startsWith('127.0.0.1:')) {
    sendError(response, 404, 'NOT_FOUND')
    return
  }
  const scope = auth.accountScope()
  if (!scope) {
    sendError(response, 401, 'AUTH_REQUIRED')
    return
  }
  const contentType = (request.headers['content-type'] ?? '').split(';', 1)[0]?.trim()
  if (contentType !== 'application/json') {
    sendError(response, 400, 'VALIDATION_ERROR')
    return
  }
  const body = await readBody(request)
  if (body === null) {
    sendError(response, 413, 'DESKTOP_CODEX_REQUEST_TOO_LARGE')
    return
  }
  let model: string
  try {
    const parsed = JSON.parse(body.toString('utf8')) as { model?: unknown }
    if (typeof parsed.model !== 'string' || !modelPattern.test(parsed.model)) {
      sendError(response, 400, 'VALIDATION_ERROR')
      return
    }
    model = parsed.model
  } catch {
    sendError(response, 400, 'VALIDATION_ERROR')
    return
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), requestTimeoutMs)
  timer.unref?.()
  const abort = () => {
    if (!response.writableFinished) controller.abort()
  }
  request.once('aborted', abort)
  response.once('close', abort)
  try {
    const grant = await grantToken(auth, model, scope, controller.signal)
    if (scope !== auth.accountScope()) {
      sendError(response, 401, 'AUTH_REQUIRED')
      return
    }
    if ('status' in grant) {
      sendError(response, grant.status, grant.code, grant.message)
      return
    }
    const upstream = await auth.requestWithBearer(
      '/api/v1/desktop/local-model/responses',
      grant.token,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: new Uint8Array(body),
        redirect: 'error',
        signal: controller.signal,
      },
    )
    response.statusCode = upstream.status
    for (const [name, value] of Object.entries(responseHeaders(upstream))) {
      response.setHeader(name, value)
    }
    if (upstream.body === null) {
      response.end()
      return
    }
    const stream = Readable.fromWeb(upstream.body as import('node:stream/web').ReadableStream, {
      signal: controller.signal,
    })
    stream.once('error', () => {
      if (response.destroyed || response.writableEnded) return
      if (!response.headersSent) sendError(response, controller.signal.aborted ? 504 : 502, 'NETWORK_UNAVAILABLE')
      else response.destroy()
    })
    stream.pipe(response)
    await finished(response, { cleanup: true })
  } catch (error) {
    if (response.destroyed || response.writableEnded) return
    if (controller.signal.aborted) {
      if (!response.headersSent) sendError(response, 504, 'NETWORK_UNAVAILABLE')
      else response.destroy()
      return
    }
    if (!response.headersSent) sendError(response, 502, 'NETWORK_UNAVAILABLE')
    else response.destroy()
  } finally {
    clearTimeout(timer)
    request.off('aborted', abort)
    response.off('close', abort)
  }
}

export async function startLocalModelRelay(
  auth: LocalModelRelayAuth,
): Promise<LocalModelRelay> {
  const token = randomBytes(32).toString('base64url')
  const sockets = new Set<import('node:net').Socket>()
  const server: Server = createServer((request, response) => {
    const actual = bearerToken(request)
    if (!sameToken(actual, token)) {
      sendError(response, 404, 'NOT_FOUND')
      return
    }
    void proxy(request, response, auth)
  })
  server.on('connection', socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address() as AddressInfo
  const url = `http://127.0.0.1:${address.port}/v1`
  return {
    url,
    token,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy()
        sockets.clear()
        server.close(() => resolve())
      }),
  }
}
