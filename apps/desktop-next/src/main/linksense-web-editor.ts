import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { MessageChannelMain, WebContentsView, session, type BrowserWindow, type Session } from 'electron'
import { editorFontChannel, windowsFontFile } from '../shared/desktop-fonts'
import { editorBounds, editorCommandSchema, editorDestination, inEditorOrigin, settingsSearchShortcut, type EditorBounds, type ShowEditor } from '../shared/inline-editor'
import {
  linkSenseAccountScope,
  LinkSenseSessionExpiredError,
  REFRESH_COOKIE,
  type LinkSenseAuthClient,
} from './linksense-auth'

const cookiePath = '/api/v1/auth'

interface ActiveEditor {
  id: string
  scope: string
  parent: BrowserWindow
  origin: string
  session: Session
  view: WebContentsView
  controller: AbortController
  authorized: Promise<void>
  bounds: EditorBounds
  navigation: number
  visible: boolean
  firstLoad?: Promise<void>
  cancelLeave?: () => void
}

/** One isolated child view per mounted editor. Switching tabs reuses its authenticated session. */
export class LinkSenseWebEditor {
  private active: ActiveEditor | null = null
  private covered = false

  constructor(private readonly auth: LinkSenseAuthClient) {}

  setCovered(covered: boolean): void {
    this.covered = covered
    if (this.active) this.place(this.active)
  }

  accountChanged(scope: string | null): void {
    if (this.active && this.active.scope !== scope) this.close()
  }

  close(): void {
    const editor = this.active
    if (!editor) return
    this.active = null
    editor.cancelLeave?.()
    editor.controller.abort()
    if (!editor.parent.isDestroyed()) editor.parent.contentView.removeChildView(editor.view)
    if (!editor.view.webContents.isDestroyed()) editor.view.webContents.close()
    // A cookie write may already be in flight. Dispose only after it settles.
    void editor.authorized.then(
      () => this.clearSession(editor),
      () => this.clearSession(editor),
    )
  }

  // Each check has a private reply port. A late answer cannot approve another
  // selection, navigate a replacement view or supply a destination.
  async canLeaveSettings(parent: BrowserWindow): Promise<boolean> {
    const editor = this.active
    if (!editor || !editor.visible) return true
    if (editor.parent !== parent || editor.scope !== linkSenseAccountScope(this.auth.status())) return false
    const contents = editor.view.webContents
    editor.cancelLeave?.()
    const { port1, port2 } = new MessageChannelMain()
    return new Promise(resolve => {
      const finish = (allow: boolean) => {
        if (editor.cancelLeave !== cancel) return
        editor.cancelLeave = undefined
        clearTimeout(timeout)
        port1.close()
        resolve(allow && this.active === editor && editor.scope === linkSenseAccountScope(this.auth.status()))
      }
      const cancel = () => finish(false)
      const timeout = setTimeout(cancel, 3000)
      editor.cancelLeave = cancel
      port1.once('close', cancel)
      port1.on('message', ({ data }) => {
        if (data === 'confirming') {
          clearTimeout(timeout)
          if (editor.cancelLeave === cancel && !contents.isDestroyed()) contents.focus()
          return
        }
        finish(data === true)
      })
      port1.start()
      contents.postMessage('linksense:settings:leave', null, [port2])
    })
  }

  async handle(input: unknown, parent: BrowserWindow): Promise<void> {
    const action = editorCommandSchema.parse(input)
    if (action.type === 'show') return this.show(action, parent)
    const editor = this.active
    if (!editor || editor.parent !== parent || editor.id !== action.id) return
    if (action.type === 'close') return this.close()
    if (action.type === 'resize') {
      editor.bounds = action.bounds
      this.place(editor)
    } else if (editor.visible && !this.covered && !editor.view.webContents.isDestroyed()) {
      editor.view.webContents.focus()
    }
  }

  private async show(action: ShowEditor, parent: BrowserWindow): Promise<void> {
    const status = this.auth.status()
    const scope = linkSenseAccountScope(status)
    if (!status.signedIn || !scope || !status.origin) throw new LinkSenseSessionExpiredError()
    const origin = new URL(status.origin).origin
    const destination = editorDestination(action, origin, scope)
    let editor = this.active
    if (!editor || editor.id !== action.id || editor.scope !== scope || editor.parent !== parent) {
      this.close()
      editor = this.create(action, parent, origin)
      this.active = editor
    }
    const navigation = ++editor.navigation
    const current = () => this.active === editor && navigation === editor.navigation
    editor.bounds = action.bounds
    try {
      await editor.authorized
      if (!current()) return
      if (scope !== linkSenseAccountScope(this.auth.status())) throw new LinkSenseSessionExpiredError()
      const contents = editor.view.webContents
      const initial = !editor.firstLoad
      editor.firstLoad ??= contents.loadURL(destination)
      await editor.firstLoad
      if (!current()) return
      if (scope !== linkSenseAccountScope(this.auth.status())) throw new LinkSenseSessionExpiredError()
      if (!initial) contents.send('linksense:settings:select', destination)
      editor.visible = true
      this.place(editor)
    } catch (error) {
      // A newer sidebar selection can cancel an unfinished navigation.
      if (!current()) return
      this.close()
      if (error instanceof LinkSenseSessionExpiredError) throw error
      throw new Error('Unable to load LinkSense editor')
    }
  }

  private place(editor: ActiveEditor): void {
    if (editor.parent.isDestroyed() || editor.view.webContents.isDestroyed()) return
    const [width, height] = editor.parent.getContentSize()
    const bounds = editorBounds(editor.bounds, width, height, editor.parent.webContents.getZoomFactor())
    editor.view.setBounds(bounds)
    editor.view.setVisible(!this.covered && editor.visible && bounds.width > 0 && bounds.height > 0)
  }

  private create(action: ShowEditor, parent: BrowserWindow, origin: string): ActiveEditor {
    const temporary = session.fromPartition('linksense-editor-' + randomUUID(), { cache: false })
    temporary.setPermissionCheckHandler(() => false)
    temporary.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
    const view = new WebContentsView({
      webPreferences: {
        session: temporary, contextIsolation: true, nodeIntegration: false, sandbox: true,
        preload: path.join(__dirname, '../preload/inline-editor.js'),
        additionalArguments: [
          '--linksense-editor-language=' + action.locale,
          '--linksense-editor-theme=' + action.theme,
        ],
      },
    })
    view.setVisible(false)
    if (process.platform === 'win32') {
      // This isolated Web document cannot load file: assets. Only its top frame
      // can obtain the single bundled typeface, never a renderer-supplied path.
      const contents = view.webContents
      contents.ipc.handle(editorFontChannel, async event => {
        const frame = event.senderFrame
        if (!frame || frame !== contents.mainFrame || !inEditorOrigin(frame.url, origin)) return null
        const directory = process.env.ELECTRON_RENDERER_URL ? '../../resources/fonts' : '../renderer'
        return readFile(path.join(__dirname, directory, windowsFontFile)).catch(() => null)
      })
    }
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    view.webContents.on('before-input-event', (event, input) => {
      if (this.active?.view !== view || parent.isDestroyed() || !settingsSearchShortcut(input)) return
      const url = URL.parse(view.webContents.getURL())
      if (!url || url.origin !== origin || url.searchParams.get('desktop_settings') !== '1') return
      event.preventDefault()
      parent.webContents.focus()
      parent.webContents.send('linksense:settings:search')
    })
    view.webContents.on('will-navigate', event => {
      if (!inEditorOrigin(event.url, origin)) event.preventDefault()
    })
    view.webContents.on('will-redirect', event => {
      if (!inEditorOrigin(event.url, origin)) event.preventDefault()
    })
    view.webContents.on('render-process-gone', () => {
      if (this.active?.view !== view) return
      this.close()
      if (!parent.isDestroyed()) parent.webContents.send('linksense:editor:failed', action.id)
    })
    parent.contentView.addChildView(view)
    const controller = new AbortController()
    const authorized = this.authorize(temporary, origin, action.accountScope, controller.signal)
    return {
      id: action.id, scope: action.accountScope, parent, origin, session: temporary, view,
      controller, authorized, bounds: action.bounds, navigation: 0, visible: false,
    }
  }

  private async authorize(temporary: Session, origin: string, scope: string, signal: AbortSignal) {
    const token = await this.auth.createEditorSession(
      origin, scope, AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    )
    try {
      if (signal.aborted || linkSenseAccountScope(this.auth.status()) !== scope) {
        throw new LinkSenseSessionExpiredError()
      }
      await temporary.cookies.set({
        url: new URL(cookiePath, origin).href, path: cookiePath, name: REFRESH_COOKIE,
        value: token, secure: origin.startsWith('https:'), httpOnly: true, sameSite: 'lax',
      })
    } catch (error) {
      await this.auth.revokeRefreshSession(origin, token).catch(() => undefined)
      throw error
    }
  }

  private async clearSession(editor: ActiveEditor): Promise<void> {
    const url = new URL(cookiePath, editor.origin).href
    const [cookie] = await editor.session.cookies.get({ url, name: REFRESH_COOKIE }).catch(() => [])
    await editor.session.clearStorageData().catch(() => undefined)
    if (cookie) await this.auth.revokeRefreshSession(editor.origin, cookie.value).catch(() => undefined)
  }
}
