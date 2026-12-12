import { randomUUID } from 'node:crypto'
import { BrowserWindow, session, type Session } from 'electron'
import { z } from 'zod'
import { LINK_SENSE_WEB_EDITORS, type LinkSenseWebEditor } from '../shared/linksense'
import {
  linkSenseAccountScope,
  LinkSenseSessionExpiredError,
  REFRESH_COOKIE,
  type LinkSenseAuthClient,
} from './linksense-auth'

const editorPaths = {
  applications: '/capabilities/applications/new',
  sites: '/capabilities?section=application&app_scope=sites',
  automations: '/automations',
  knowledge: '/knowledge-bases',
} satisfies Record<LinkSenseWebEditor, string>

const editorTarget = z.enum(LINK_SENSE_WEB_EDITORS)
const cookiePath = '/api/v1/auth'

interface OpenEditor {
  scope: string
  controller: AbortController
  window: BrowserWindow | null
}

export class LinkSenseWebEditorWindow {
  private active: OpenEditor | null = null

  constructor(private readonly auth: LinkSenseAuthClient) {}

  accountChanged(scope: string | null): void {
    if (this.active && this.active.scope !== scope) this.close()
  }

  close(): void {
    const previous = this.active
    this.active = null
    previous?.controller.abort()
    if (previous?.window && !previous.window.isDestroyed()) previous.window.destroy()
  }

  async open(input: unknown, parent: BrowserWindow): Promise<void> {
    const destination = editorPaths[editorTarget.parse(input)]
    const status = this.auth.status()
    const scope = linkSenseAccountScope(status)
    if (!scope || !status.origin) throw new LinkSenseSessionExpiredError()
    const origin = new URL(status.origin)
    const secure = origin.protocol === 'https:'
    if (!secure && (origin.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))) {
      throw new Error('The editor requires a secure LinkSense connection')
    }
    const existing = this.active
    if (existing?.scope === scope && existing.window?.isVisible()) {
      if (existing.window.webContents.getURL() !== new URL(destination, origin).href) {
        await existing.window.loadURL(new URL(destination, origin).href)
      }
      existing.window.focus()
      return
    }

    this.close()
    const active: OpenEditor = { scope, controller: new AbortController(), window: null }
    this.active = active
    const temporary = session.fromPartition('linksense-editor-' + randomUUID(), { cache: false })
    const { signal } = active.controller
    const cookieUrl = new URL(cookiePath, origin).href
    try {
      temporary.setPermissionCheckHandler(() => false)
      temporary.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
      const token = await this.auth.createEditorSession(
        origin.origin, scope, AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      )
      if (signal.aborted || parent.isDestroyed() || linkSenseAccountScope(this.auth.status()) !== scope) {
        await this.auth.revokeRefreshSession(origin.origin, token).catch(() => undefined)
        throw new LinkSenseSessionExpiredError()
      }
      await temporary.cookies.set({
        url: cookieUrl, path: cookiePath, name: REFRESH_COOKIE, value: token,
        secure, httpOnly: true, sameSite: 'lax',
      })
      signal.throwIfAborted()
      const window = new BrowserWindow({
        parent, width: 1080, height: 760, show: false,
        title: 'LinkSense', autoHideMenuBar: true,
        webPreferences: { session: temporary, contextIsolation: true, nodeIntegration: false, sandbox: true },
      })
      active.window = window
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      window.webContents.on('will-navigate', (event) => {
        if (!inEditorOrigin(event.url, origin.origin)) event.preventDefault()
      })
      window.webContents.on('will-redirect', (event) => {
        if (!inEditorOrigin(event.url, origin.origin)) event.preventDefault()
      })
      window.once('closed', () => {
        if (this.active === active) this.active = null
        active.controller.abort()
        void this.clearSession(temporary, origin.origin, cookieUrl)
      })
      await window.loadURL(new URL(destination, origin).href)
      if (!signal.aborted) window.show()
    } catch (error) {
      if (!active.window) await this.clearSession(temporary, origin.origin, cookieUrl)
      else if (!active.window.isDestroyed()) active.window.destroy()
      if (this.active === active) this.active = null
      throw error
    }
  }

  private async clearSession(temporary: Session, origin: string, cookieUrl: string): Promise<void> {
    const [cookie] = await temporary.cookies.get({ url: cookieUrl, name: REFRESH_COOKIE }).catch(() => [])
    await temporary.clearStorageData().catch(() => undefined)
    if (cookie) await this.auth.revokeRefreshSession(origin, cookie.value).catch(() => undefined)
  }
}

function inEditorOrigin(value: string, origin: string): boolean {
  const url = URL.parse(value)
  return url !== null && (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === origin
}
