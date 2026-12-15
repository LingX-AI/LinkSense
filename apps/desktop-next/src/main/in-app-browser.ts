import { randomUUID } from 'node:crypto'
import { session, shell, WebContentsView, type BrowserWindow, type Input } from 'electron'
import {
  browserAddress, browserShortcut, browserUrl, desktopBrowserCommandSchema, desktopBrowserTabLimit,
  type DesktopBrowserState, type DesktopBrowserTab,
} from '../shared/in-app-browser'
import { fitViewBounds, type ViewBounds } from '../shared/view-bounds'

type BrowserTab = Omit<DesktopBrowserTab, 'canGoBack' | 'canGoForward'> & {
  view: WebContentsView | null
  requestedUrl: string | null
  request: number
}

export class InAppBrowser {
  private tabs: BrowserTab[] = []
  private active: BrowserTab | null = null
  private visible = false
  private bounds: ViewBounds | null = null
  private attached: WebContentsView | null = null
  private addressFocus = 0
  private atTabLimit = false
  private queued = false
  private browserSession: Electron.Session | null = null

  constructor(private readonly parent: BrowserWindow, private readonly coverEditor: (covered: boolean) => void) {}

  state(): DesktopBrowserState {
    return {
      visible: this.visible,
      activeId: this.active?.id ?? null,
      addressFocus: this.addressFocus,
      atTabLimit: this.atTabLimit,
      tabs: this.tabs.map(tab => {
        const contents = tab.view?.webContents
        const history = contents?.isDestroyed() === false ? contents.navigationHistory : null
        return {
          id: tab.id, url: tab.url, title: tab.title, loading: tab.loading, error: tab.error,
          canGoBack: history?.canGoBack() ?? false, canGoForward: history?.canGoForward() ?? false,
        }
      }),
    }
  }

  show(): void {
    if (!this.active) this.addTab(null)
    this.setVisible(true)
    this.focusAddress()
  }

  open(value: string): boolean {
    const url = browserUrl(value)
    if (!url) return false
    this.setVisible(true)
    const existing = this.tabs.find(tab => tab.url === url || tab.requestedUrl === url)
    if (existing) this.select(existing)
    else if (this.active && !this.active.requestedUrl) this.load(this.active, url)
    else this.addTab(url)
    return true
  }

  hide(): void {
    this.bounds = null
    this.setVisible(false)
  }

  reset(): void {
    this.hide()
    for (const tab of this.tabs) this.disposeView(tab)
    this.tabs = []
    this.active = null
    this.atTabLimit = false
    this.publish()
  }

  shortcut(input: Input): boolean {
    if (!this.visible) return false
    switch (browserShortcut(input)) {
      case 'address': this.focusAddress(); return true
      case 'new-tab': this.addTab(null); return true
      case 'close': if (this.active) this.close(this.active); return true
      case 'reload': this.reload(); return true
      default: return false
    }
  }

  handle(input: unknown): void | Promise<void> {
    const command = desktopBrowserCommandSchema.parse(input)
    if (command.type === 'open') {
      if (!this.open(command.url)) throw new Error('Invalid web address')
      return
    }
    if (!this.visible) return
    if (command.type === 'bounds') {
      this.bounds = command.bounds
      this.place()
      return
    }
    if (command.type === 'hide') return this.hide()
    if (command.type === 'new-tab') { this.addTab(null); return }
    if (command.type === 'close' || command.type === 'select') {
      const tab = this.tabs.find(item => item.id === command.id)
      if (tab) {
        if (command.type === 'close') this.close(tab)
        else this.select(tab)
      }
      return
    }
    const tab = this.active
    if (!tab) return
    const contents = tab.view?.webContents
    switch (command.type) {
      case 'navigate': {
        if (command.id !== tab.id) return
        const url = browserAddress(command.url)
        if (url) this.load(tab, url)
        return
      }
      case 'back': if (contents?.navigationHistory.canGoBack()) contents.navigationHistory.goBack(); break
      case 'forward': if (contents?.navigationHistory.canGoForward()) contents.navigationHistory.goForward(); break
      case 'reload': this.reload(); break
      case 'stop': {
        if (!contents) return
        tab.request++
        contents.stop()
        tab.requestedUrl = tab.url = browserUrl(contents.getURL())
        tab.loading = false
        this.publish()
        break
      }
      case 'focus-page': if (tab.view === this.attached) contents?.focus(); break
      case 'external': {
        if (tab.url) return shell.openExternal(tab.url)
      }
    }
  }

  private reload(): void {
    const tab = this.active
    if (!tab) return
    if (tab.view && !tab.error) tab.view.webContents.reload()
    else if (tab.requestedUrl) this.load(tab, tab.requestedUrl)
  }

  private setVisible(visible: boolean): void {
    if (visible === this.visible) return
    this.visible = visible
    this.place()
    this.coverEditor(visible)
    this.publish()
  }

  private focusAddress(): void {
    if (!this.parent.isDestroyed()) this.parent.webContents.focus()
    this.addressFocus++
    this.publish()
  }

  private addTab(url: string | null, foreground = true): void {
    if (this.tabs.length >= desktopBrowserTabLimit) {
      this.atTabLimit = true
      this.publish()
      return
    }
    const tab: BrowserTab = {
      id: randomUUID(), view: null, url, requestedUrl: url, title: '', loading: false, error: null, request: 0,
    }
    this.tabs.push(tab)
    if (foreground) this.select(tab)
    else this.publish()
  }

  private select(tab: BrowserTab): void {
    this.active = tab
    this.atTabLimit = false
    if (!tab.view && tab.requestedUrl && !tab.error) this.load(tab, tab.requestedUrl)
    else if (!tab.requestedUrl) this.focusAddress()
    this.place()
    this.publish()
  }

  private close(tab: BrowserTab): void {
    const index = this.tabs.indexOf(tab)
    this.tabs.splice(index, 1)
    this.atTabLimit = false
    if (this.active === tab) {
      this.active = null
      const next = this.tabs[Math.min(index, this.tabs.length - 1)]
      if (next) this.select(next)
      else this.hide()
    }
    this.disposeView(tab)
    this.publish()
  }

  private disposeView(tab: BrowserTab): void {
    const view = tab.view
    tab.view = null
    if (!view) return
    this.place()
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false })
  }

  private load(tab: BrowserTab, url: string): void {
    const view = tab.view ?? this.createView(tab)
    tab.view = view
    const request = ++tab.request
    tab.requestedUrl = url
    tab.url ??= url
    tab.error = null
    tab.loading = true
    this.place()
    this.publish()
    void view.webContents.loadURL(url).catch((error: unknown) => {
      if (tab.view !== view || tab.request !== request || (error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED')) return
      this.fail(tab, 'load')
    })
  }

  private fail(tab: BrowserTab, error: NonNullable<DesktopBrowserTab['error']>): void {
    tab.url = tab.requestedUrl ?? tab.url
    tab.error = error
    tab.loading = false
    this.place()
    this.publish()
  }

  private createView(tab: BrowserTab): WebContentsView {
    const view = new WebContentsView({
      webPreferences: {
        session: this.getSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, safeDialogs: true,
      },
    })
    const contents = view.webContents
    const validate = (event: Electron.Event & { isMainFrame: boolean; url: string }) => {
      if (browserUrl(event.url) || (!event.isMainFrame && /^(?:about:(?:blank|srcdoc)$|blob:|data:)/iu.test(event.url))) return
      event.preventDefault()
      if (event.isMainFrame && tab.loading) this.fail(tab, 'blocked')
    }
    const committed = (url: string) => {
      const destination = browserUrl(url)
      if (!destination || tab.view !== view) return
      tab.url = tab.requestedUrl = destination
      tab.error = null
      this.place()
      this.publish()
    }
    contents.on('will-frame-navigate', validate)
    contents.on('will-redirect', validate)
    contents.setWindowOpenHandler(({ url, disposition, postBody }) => {
      const destination = browserUrl(url)
      if (destination && !postBody && this.visible && this.active === tab) {
        this.addTab(destination, disposition !== 'background-tab')
      }
      return { action: 'deny' }
    })
    contents.on('before-input-event', (event, input) => {
      if (this.active === tab && this.shortcut(input)) event.preventDefault()
    })
    const recordDestination = (details: { isMainFrame: boolean; url: string }) => {
      const url = details.isMainFrame && browserUrl(details.url)
      if (url && tab.view === view) tab.requestedUrl = url
    }
    const loading = (loading: boolean) => {
      if (tab.view !== view) return
      tab.loading = loading
      this.publish()
    }
    contents.on('did-start-navigation', recordDestination)
    contents.on('did-redirect-navigation', recordDestination)
    contents.on('did-start-loading', () => loading(true))
    contents.on('did-stop-loading', () => loading(false))
    contents.on('did-navigate', (_event, url) => committed(url))
    contents.on('did-navigate-in-page', (_event, url, mainFrame) => { if (mainFrame) committed(url) })
    contents.on('page-title-updated', (_event, title) => {
      if (tab.view !== view) return
      tab.title = title.trim().slice(0, 256)
      this.publish()
    })
    contents.on('did-fail-load', (_event, code, _description, url, mainFrame) => {
      if (tab.view === view && mainFrame && code !== -3 && (!tab.requestedUrl || browserUrl(url) === tab.requestedUrl)) {
        this.fail(tab, 'load')
      }
    })
    contents.on('render-process-gone', () => {
      if (tab.view !== view) return
      this.fail(tab, 'crashed')
      this.disposeView(tab)
    })
    contents.on('destroyed', () => {
      if (tab.view !== view) return
      tab.view = null
      this.fail(tab, 'crashed')
    })
    return view
  }

  private getSession(): Electron.Session {
    if (this.browserSession) return this.browserSession
    const browsing = session.fromPartition('linksense-in-app-browser')
    browsing.setPermissionCheckHandler(() => false)
    browsing.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
    browsing.setDevicePermissionHandler(() => false)
    browsing.setDisplayMediaRequestHandler((_request, respond) => respond({}))
    this.browserSession = browsing
    return browsing
  }

  private place(): void {
    if (this.parent.isDestroyed()) return
    const panel = this.visible && this.active && !this.active.error ? this.bounds : null
    const [width, height] = this.parent.getContentSize()
    const bounds = panel && fitViewBounds(panel, width, height, this.parent.webContents.getZoomFactor())
    const next = bounds && bounds.width > 0 && bounds.height > 0 ? this.active?.view ?? null : null
    if (this.attached !== next) {
      if (this.attached) {
        this.attached.setVisible(false)
        this.parent.contentView.removeChildView(this.attached)
      }
      this.attached = next
      if (next) {
        this.parent.contentView.addChildView(next)
        next.setVisible(true)
      }
    }
    if (next && bounds) next.setBounds(bounds)
  }

  private publish(): void {
    if (this.queued) return
    this.queued = true
    setImmediate(() => {
      this.queued = false
      if (!this.parent.isDestroyed()) this.parent.webContents.send('in-app-browser:state', this.state())
    })
  }
}
