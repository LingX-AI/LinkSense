import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { session, shell, WebContentsView, type BrowserWindow, type Input } from 'electron'
import {
  browserAddress, browserAnnotationBounds, browserShortcut, browserUrl, defaultDesktopBrowserAnnotationState,
  isDesktopRendererUrl,
  desktopBrowserAnnotationCommandSchema, desktopBrowserAnnotationPageEventSchema,
  desktopBrowserAnnotationRequestSchema, desktopBrowserCommandSchema,
  desktopBrowserRequestSchema, desktopBrowserScopeIdSchema, desktopBrowserTabLimit,
  globalDesktopBrowserScope, localDesktopBrowserScope,
  type BrowserAnnotation, type DesktopBrowserAnnotationPageEvent,
  type DesktopBrowserAnnotationState,
  type DesktopBrowserState, type DesktopBrowserTab,
} from '../shared/in-app-browser'
import { browserViewPlacement } from '../shared/browserViewPlacement'
import type { ViewBounds } from '../shared/view-bounds'
import { inAppBrowserPartition } from './browser-partition'
import type { InAppBrowserAutomationHost } from './in-app-browser-automation.ts'

type BrowserTab = Omit<DesktopBrowserTab, 'canGoBack' | 'canGoForward'> & {
  view: WebContentsView | null
  requestedUrl: string | null
  request: number
  annotation: DesktopBrowserAnnotationState
  annotationIds: Set<string>
  annotationMap: Map<string, BrowserAnnotation>
}

class InAppBrowserScope {
  private tabs: BrowserTab[] = []
  private active: BrowserTab | null = null
  private visible = false
  private occluded = false
  private bounds: ViewBounds | null = null
  private lastBounds: ViewBounds | null = null
  private attached: WebContentsView | null = null
  private awakened: WebContentsView | null = null
  private activation = 0
  private addressFocus = 0
  private atTabLimit = false
  private queued = false
  private browserSession: Electron.Session | null = null
  private appearance: { locale: string; theme: 'light' | 'dark'; labels: Record<string, string> } = {
    locale: 'zh-CN', theme: 'light', labels: {},
  }
  private pendingCaptures = new Map<string, { resolve: () => void; timer: NodeJS.Timeout }>()

  private selectedForWindow = false

  constructor(
    private readonly parent: BrowserWindow,
    private readonly scopeId: string,
    private readonly onChange: () => void,
    private readonly rendererUrl?: string,
  ) {}

  get isVisible(): boolean {
    return this.visible
  }

  setSelected(selected: boolean): void {
    if (this.selectedForWindow === selected) return
    this.selectedForWindow = selected
    if (!selected) this.bounds = null
    this.place()
    this.onChange()
  }

  state(): DesktopBrowserState {
    return {
      visible: this.visible,
      activeId: this.active?.id ?? null,
      activation: this.activation,
      addressFocus: this.addressFocus,
      atTabLimit: this.atTabLimit,
      annotation: this.active?.annotation ?? { ...defaultDesktopBrowserAnnotationState },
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
    this.activation++
    if (!this.active) this.addTab(null)
    this.setVisible(true)
    this.focusAddress()
  }

  open(value: string, options: { reveal?: boolean } = {}): boolean {
    const reveal = options.reveal !== false
    const url = browserUrl(value)
    if (!url) return false
    if (reveal) {
      this.activation++
      this.setVisible(true)
    }
    const existing = this.tabs.find(tab => tab.url === url || tab.requestedUrl === url)
    if (existing) this.select(existing, reveal)
    else if (this.active && !this.active.requestedUrl) this.load(this.active, url)
    else this.addTab(url, true, reveal)
    this.publish()
    return true
  }

  automation(): InAppBrowserAutomationHost {
    const tabs = () => this.tabs.map((tab, index) => ({
      id: tab.id, index, url: tab.url, title: tab.title, active: tab === this.active,
    }))
    // Automation never reveals the panel: it only keeps the active page
    // attached (hidden when collapsed) so background input and scripting work.
    const ensureAttached = () => {
      if (!this.active) return
      this.place()
    }
    const waitForIdle = async (timeoutMs = 15_000) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const tab = this.active
        if (!tab) return
        if (tab.error) throw new Error(`Browser page failed to load (${tab.error})`)
        if (!tab.loading) return
        await new Promise(resolve => setTimeout(resolve, 40))
      }
      throw new Error('Browser page load timed out')
    }
    return {
      tabs,
      ensureAttached,
      panelVisible: () => this.attached?.getVisible() ?? false,
      activeWebContents: () => {
        const contents = this.active?.view?.webContents
        return contents && !contents.isDestroyed() ? contents : null
      },
      openInApp: async url => {
        if (!this.open(url, { reveal: false })) throw new Error('Invalid web address')
        await waitForIdle()
      },
      navigate: async url => {
        if (!this.active) this.addTab(url, true, false)
        else this.load(this.active, url)
        this.publish()
        await waitForIdle()
      },
      newTab: async (url = null) => {
        if (this.tabs.length >= desktopBrowserTabLimit) throw new Error('Browser tab limit reached')
        this.addTab(url, true, false)
        this.publish()
        if (url) await waitForIdle()
      },
      selectTab: async index => {
        const tab = this.tabs[index]
        if (!tab) throw new Error('Browser tab not found')
        this.select(tab, false)
        await waitForIdle()
      },
      closeTab: async index => {
        const tab = index === undefined ? this.active : this.tabs[index]
        if (tab) this.close(tab, false)
      },
      goBack: async () => {
        const tab = this.active
        const contents = tab?.view?.webContents
        if (!tab || !contents || contents.isDestroyed()) throw new Error('No active browser page')
        if (!contents.navigationHistory.canGoBack()) throw new Error('Cannot go back')
        const before = contents.getURL()
        contents.navigationHistory.goBack()
        const start = Date.now()
        while (Date.now() - start < 1_000 && !tab.loading && contents.getURL() === before) {
          await new Promise(resolve => setTimeout(resolve, 30))
        }
        await waitForIdle()
      },
      waitForIdle,
    }
  }

  hide(): void {
    // Cached bounds size the hidden page only. A reopened pane must supply its current position.
    this.bounds = null
    this.setVisible(false)
  }

  reset(): void {
    this.clearPendingCaptures()
    this.hide()
    for (const tab of this.tabs) this.disposeView(tab)
    this.tabs = []
    this.active = null
    this.atTabLimit = false
    this.lastBounds = null
    this.awakened = null
    this.publish()
  }

  async dispose(): Promise<void> {
    this.reset()
    const browsing = this.browserSession
    this.browserSession = null
    if (!browsing) return
    await Promise.allSettled([browsing.clearStorageData(), browsing.clearCache()])
  }

  accepts(contents: Electron.WebContents): boolean {
    return this.tabs.some(tab => tab.view?.webContents === contents)
  }

  handleAnnotationCommand(input: unknown): void {
    const parsed = desktopBrowserAnnotationCommandSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid browser annotation command')
    const command = parsed.data
    if (command.type === 'configure') {
      this.appearance = { locale: command.locale, theme: command.theme, labels: command.labels }
      for (const tab of this.tabs) this.sendConfigure(tab)
      return
    }
    const tab = this.active
    const view = tab?.view
    if (!tab || !view || view.webContents.isDestroyed()) return
    if (command.type === 'set-mode') tab.annotation.active = command.active
    if (command.type === 'set-tool') {
      tab.annotation.tool = command.tool
      tab.annotation.active = true
      tab.annotation.toolsVisible = true
    }
    if (command.type === 'set-tools-visible') tab.annotation.toolsVisible = command.visible
    if (command.type === 'restore') {
      tab.annotationMap = new Map(command.annotations.map(annotation => [annotation.id, annotation]))
      tab.annotationIds.clear()
      for (const annotation of command.annotations) tab.annotationIds.add(annotation.id)
      tab.annotation = { ...tab.annotation, selectedId: null, count: tab.annotationMap.size }
      const currentUrl = view.webContents.getURL()
      view.webContents.send('in-app-browser:annotation-command', {
        type: 'restore',
        annotations: command.annotations.filter(annotation => annotation.url === currentUrl),
      })
      this.publish()
      return
    }
    if (command.type === 'clear') {
      tab.annotationIds.clear()
      tab.annotationMap.clear()
      tab.annotation.selectedId = null
    }
    if (command.type === 'remove') {
      tab.annotationIds.delete(command.id)
      tab.annotationMap.delete(command.id)
      if (tab.annotation.selectedId === command.id) tab.annotation.selectedId = null
    }
    if (command.type === 'update-note') {
      const tracked = tab.annotationMap.get(command.id)
      if (tracked) tab.annotationMap.set(command.id, { ...tracked, note: command.note })
    }
    view.webContents.send('in-app-browser:annotation-command', command)
    this.publish()
  }

  async receiveAnnotationEvent(contents: Electron.WebContents, input: unknown): Promise<void> {
    const parsed = desktopBrowserAnnotationPageEventSchema.safeParse(input)
    if (!parsed.success) return
    const event = parsed.data
    const tab = this.tabs.find(item => item.view?.webContents === contents)
    if (!tab) return
    if (event.type === 'capture-ready') {
      this.pendingCaptures.get(event.requestId)?.resolve()
      return
    }
    if (event.type === 'ready') {
      this.sendConfigure(tab)
      this.sendRestore(tab)
      return
    }
    if (event.type === 'state') {
      tab.annotation = event.state
      this.publish()
      return
    }
    if (event.type === 'created') {
      if (tab.annotationIds.has(event.annotation.id)) return
      tab.annotationIds.add(event.annotation.id)
      tab.annotationMap.set(event.annotation.id, event.annotation)
      tab.annotation.selectedId = event.annotation.id
      const screenshot = await this.captureAnnotation(tab, event.annotation).catch(() => undefined)
      if (tab.view?.webContents !== contents || !tab.annotationIds.has(event.annotation.id)) return
      this.sendAnnotationEvent({
        ...event, annotation: { ...event.annotation, ...(screenshot && { screenshot }) },
      })
      this.publish()
      return
    }
    if (event.type === 'updated') {
      if (tab.annotationIds.has(event.annotation.id)) {
        tab.annotationMap.set(event.annotation.id, event.annotation)
        this.sendAnnotationEvent(event)
      }
      return
    }
    if (event.type === 'removed') {
      tab.annotationIds.delete(event.id)
      tab.annotationMap.delete(event.id)
      if (tab.annotation.selectedId === event.id) tab.annotation.selectedId = null
      this.sendAnnotationEvent(event)
      this.publish()
      return
    }
    if (event.type === 'cleared') {
      const hadAnnotations = tab.annotationIds.size > 0
      tab.annotationIds.clear()
      tab.annotationMap.clear()
      tab.annotation.selectedId = null
      if (hadAnnotations) this.sendAnnotationEvent(event)
      this.publish()
      return
    }
    if (event.type === 'commit' || event.type === 'notice') {
      this.sendAnnotationEvent(event)
    }
  }

  shortcut(input: Input): boolean {
    if (!this.selectedForWindow || !this.visible || this.occluded) return false
    const action = browserShortcut(input)
    // Only the address shortcut may bring a background workbench tab to the front.
    if (action === 'address') {
      if (this.bounds) this.focusAddress()
      else this.show()
      return true
    }
    if (!this.bounds) return false
    switch (action) {
      case 'new-tab': this.addTab(null); return true
      case 'close': if (this.active) this.close(this.active); return true
      case 'reload': this.reload(); return true
      default: return false
    }
  }

  handle(input: unknown): void | Promise<void> {
    const command = desktopBrowserCommandSchema.parse(input)
    if (command.type === 'show') {
      this.show()
      return
    }
    if (command.type === 'open') {
      if (!this.open(command.url)) throw new Error('Invalid web address')
      return
    }
    if (command.type === 'occlude') {
      if (this.occluded !== command.occluded) {
        this.occluded = command.occluded
        this.place()
      }
      return
    }
    if (!this.visible) return
    if (command.type === 'bounds') {
      this.bounds = command.bounds.width > 0 && command.bounds.height > 0 ? command.bounds : null
      if (this.bounds) this.lastBounds = this.bounds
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
      case 'focus-page': if (tab.view === this.attached && tab.view?.getVisible()) contents?.focus(); break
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
    this.publish()
  }

  private focusAddress(): void {
    if (this.selectedForWindow && !this.parent.isDestroyed()) this.parent.webContents.focus()
    this.addressFocus++
    this.publish()
  }

  private addTab(url: string | null, foreground = true, focus = true): void {
    if (this.tabs.length >= desktopBrowserTabLimit) {
      this.atTabLimit = true
      this.publish()
      return
    }
    const tab: BrowserTab = {
      id: randomUUID(), view: null, url, requestedUrl: url, title: '', loading: false, error: null, request: 0,
      annotation: { ...defaultDesktopBrowserAnnotationState }, annotationIds: new Set(),
      annotationMap: new Map(),
    }
    this.tabs.push(tab)
    if (foreground) this.select(tab, focus)
    else this.publish()
  }

  private select(tab: BrowserTab, focus = true): void {
    this.active = tab
    this.atTabLimit = false
    if (!tab.view && tab.requestedUrl && !tab.error) this.load(tab, tab.requestedUrl)
    else if (!tab.requestedUrl && focus) this.focusAddress()
    this.place()
    this.publish()
  }

  private close(tab: BrowserTab, focus = true): void {
    const index = this.tabs.indexOf(tab)
    this.tabs.splice(index, 1)
    this.atTabLimit = false
    if (this.active === tab) {
      this.active = null
      const next = this.tabs[Math.min(index, this.tabs.length - 1)]
      if (next) this.select(next, focus)
      else this.hide()
    }
    this.disposeView(tab)
    this.publish()
  }

  private disposeView(tab: BrowserTab): void {
    const view = tab.view
    tab.view = null
    if (!view) return
    if (this.awakened === view) this.awakened = null
    this.place()
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false })
  }

  private load(tab: BrowserTab, url: string): void {
    if (isDesktopRendererUrl(url, this.rendererUrl)) {
      tab.requestedUrl = url
      tab.url = url
      tab.error = 'load'
      tab.loading = false
      this.place()
      this.publish()
      return
    }
    const view = tab.view ?? this.createView(tab)
    tab.view = view
    this.sendConfigure(tab)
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
        backgroundThrottling: false,
        preload: join(__dirname, '../preload/in-app-browser.js'),
      },
    })
    const contents = view.webContents
    const validate = (event: Electron.Event & { isMainFrame: boolean; url: string }) => {
      if (isDesktopRendererUrl(event.url, this.rendererUrl)) {
        event.preventDefault()
        if (event.isMainFrame && tab.loading) this.fail(tab, 'load')
        return
      }
      if (browserUrl(event.url) || (!event.isMainFrame && /^(?:about:(?:blank|srcdoc)$|blob:|data:)/iu.test(event.url))) return
      event.preventDefault()
      if (event.isMainFrame && tab.loading) this.fail(tab, 'blocked')
    }
    const committed = (url: string) => {
      const destination = browserUrl(url)
      if (!destination || tab.view !== view) return
      tab.url = tab.requestedUrl = destination
      tab.error = null
      this.resetPageAnnotations(tab)
      this.place()
      this.publish()
    }
    contents.on('will-frame-navigate', validate)
    contents.on('will-redirect', validate)
    contents.setWindowOpenHandler(({ url, disposition, postBody }) => {
      const destination = browserUrl(url)
      if (destination && !postBody && this.active === tab) {
        this.addTab(destination, disposition !== 'background-tab')
      }
      return { action: 'deny' }
    })
    contents.on('before-input-event', (event, input) => {
      if (this.active === tab && view.getVisible() && this.shortcut(input)) event.preventDefault()
    })
    const recordDestination = (details: { isMainFrame: boolean; url: string }) => {
      const url = details.isMainFrame && browserUrl(details.url)
      if (!url || tab.view !== view) return
      tab.requestedUrl = url
      if (this.awakened === view) this.awakened = null
    }
    const loading = (loading: boolean) => {
      if (tab.view !== view) return
      tab.loading = loading
      if (!loading) this.place()
      this.publish()
    }
    contents.on('did-start-navigation', recordDestination)
    contents.on('did-redirect-navigation', recordDestination)
    contents.on('did-start-loading', () => loading(true))
    contents.on('did-stop-loading', () => loading(false))
    contents.on('did-finish-load', () => this.sendConfigure(tab))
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
    const browsing = session.fromPartition(inAppBrowserPartition(this.scopeId))
    browsing.setPermissionCheckHandler(() => false)
    browsing.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
    browsing.setDevicePermissionHandler(() => false)
    browsing.setDisplayMediaRequestHandler((_request, respond) => respond({}))
    this.browserSession = browsing
    return browsing
  }

  private place(): void {
    if (this.parent.isDestroyed()) return
    const active = this.active
    const [width, height] = this.parent.getContentSize()
    const placement = browserViewPlacement({
      selected: this.selectedForWindow, visible: this.visible, occluded: this.occluded,
      hasView: Boolean(active?.view), hasError: Boolean(active?.error),
      bounds: this.bounds, lastBounds: this.lastBounds, width, height,
      zoom: this.parent.webContents.getZoomFactor(),
    })
    const next = placement.attached ? active?.view ?? null : null
    if (this.attached !== next) {
      this.detachView()
      this.attached = next
      if (next) this.parent.contentView.addChildView(next)
    }
    if (!next) return
    if (placement.bounds) next.setBounds(placement.bounds)
    if (placement.visible) {
      this.awakened = next
      next.setVisible(true)
      return
    }
    if (this.awakened !== next && !active?.loading) {
      // macOS only routes programmatic input to a WebContentsView after it has
      // been visible once. Toggling it within the same turn initializes input
      // without presenting a frame, so background automation works before the
      // user ever opens the browser panel.
      this.awakened = next
      next.setVisible(true)
      next.setVisible(false)
      return
    }
    next.setVisible(false)
  }

  private detachView(): void {
    if (!this.attached) return
    this.attached.setVisible(false)
    this.parent.contentView.removeChildView(this.attached)
    this.attached = null
  }

  private publish(): void {
    this.onChange()
    if (this.queued) return
    this.queued = true
    setImmediate(() => {
      this.queued = false
      if (!this.parent.isDestroyed()) this.parent.webContents.send('in-app-browser:state', {
        scopeId: this.scopeId,
        state: this.state(),
      })
    })
  }

  private sendAnnotationEvent(event: DesktopBrowserAnnotationPageEvent): void {
    if (!this.parent.isDestroyed()) {
      this.parent.webContents.send('in-app-browser:annotation-event', { scopeId: this.scopeId, event })
    }
  }

  private sendConfigure(tab: BrowserTab): void {
    const view = tab.view
    if (!view || view.webContents.isDestroyed()) return
    view.webContents.send('in-app-browser:annotation-command', { type: 'configure', ...this.appearance })
    view.webContents.send('in-app-browser:annotation-command', { type: 'set-mode', active: tab.annotation.active })
    if (!tab.annotation.toolsVisible) {
      view.webContents.send('in-app-browser:annotation-command', { type: 'set-tools-visible', visible: false })
    }
  }

  private sendRestore(tab: BrowserTab): void {
    const view = tab.view
    if (!view || view.webContents.isDestroyed()) return
    const currentUrl = view.webContents.getURL()
    const annotations = [...tab.annotationMap.values()].filter(annotation => annotation.url === currentUrl)
    if (annotations.length === 0) return
    view.webContents.send('in-app-browser:annotation-command', { type: 'restore', annotations })
  }

  private resetPageAnnotations(tab: BrowserTab): void {
    // Unsent annotations belong to the task, not the document: a navigation keeps
    // them in the draft list and restores the ones matching the new page URL.
    tab.annotation = {
      ...tab.annotation,
      active: false,
      tool: 'select',
      selectedId: null,
      count: tab.annotationMap.size,
    }
  }

  private clearPendingCaptures(): void {
    for (const pending of this.pendingCaptures.values()) clearTimeout(pending.timer)
    this.pendingCaptures.clear()
  }

  private async captureAnnotation(tab: BrowserTab, annotation: BrowserAnnotation) {
    const view = tab.view
    if (!view || view.webContents.isDestroyed()) return undefined
    const requestId = randomUUID()
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCaptures.delete(requestId)
        reject(new Error('CAPTURE_TIMEOUT'))
      }, 2500)
      this.pendingCaptures.set(requestId, {
        timer,
        resolve: () => {
          clearTimeout(timer)
          this.pendingCaptures.delete(requestId)
          resolve()
        },
      })
    })
    view.webContents.send('in-app-browser:annotation-capture', requestId, true)
    try {
      await ready
      const image = await view.webContents.capturePage()
      if (image.isEmpty()) return undefined
      const bounds = browserAnnotationBounds(annotation)
      const viewport = annotation.viewport
      const size = image.getSize()
      const scaleX = size.width / viewport.width
      const scaleY = size.height / viewport.height
      const padding = 28
      const desiredWidth = Math.max(260, bounds.width + padding * 2)
      const desiredHeight = Math.max(150, bounds.height + padding * 2)
      let left = bounds.x + bounds.width / 2 - desiredWidth / 2
      let top = bounds.y + bounds.height / 2 - desiredHeight / 2
      left = Math.max(0, Math.min(left, Math.max(0, viewport.width - desiredWidth)))
      top = Math.max(0, Math.min(top, Math.max(0, viewport.height - desiredHeight)))
      const right = Math.max(left + 1, Math.min(viewport.width, left + desiredWidth))
      const bottom = Math.max(top + 1, Math.min(viewport.height, top + desiredHeight))
      const x = Math.max(0, Math.floor(left * scaleX))
      const y = Math.max(0, Math.floor(top * scaleY))
      const width = Math.max(1, Math.min(size.width - x, Math.ceil((right - left) * scaleX)))
      const height = Math.max(1, Math.min(size.height - y, Math.ceil((bottom - top) * scaleY)))
      let result = image.crop({ x, y, width, height })
      if (result.getSize().width > 1600) result = result.resize({ width: 1600 })
      let mimeType: 'image/png' | 'image/jpeg' = 'image/png'
      let buffer = result.toPNG()
      if (buffer.length > 4_000_000) {
        mimeType = 'image/jpeg'
        buffer = result.toJPEG(82)
      }
      if (buffer.length > 5_500_000) {
        result = result.resize({ width: 1200 })
        mimeType = 'image/jpeg'
        buffer = result.toJPEG(78)
      }
      if (buffer.length > 5_500_000) return undefined
      return { mimeType, data: buffer.toString('base64') }
    } finally {
      if (!view.webContents.isDestroyed()) view.webContents.send('in-app-browser:annotation-capture', requestId, false)
    }
  }
}

export class InAppBrowsers {
  private scopes = new Map<string, InAppBrowserScope>()
  private selectedScopeId: string | null = null
  private covered = false

  constructor(
    private readonly parent: BrowserWindow,
    private readonly coverEditor: (covered: boolean) => void,
    private readonly rendererUrl?: string,
  ) {}

  state(input: unknown): DesktopBrowserState | null {
    const scopeId = desktopBrowserScopeIdSchema.parse(input)
    return this.scopes.get(scopeId)?.state() ?? null
  }

  select(input: unknown): DesktopBrowserState | null {
    const scopeId = desktopBrowserScopeIdSchema.nullable().parse(input)
    if (scopeId === this.selectedScopeId) return scopeId ? this.scopes.get(scopeId)?.state() ?? null : null
    const previous = this.selectedScopeId ? this.scopes.get(this.selectedScopeId) : null
    const next = scopeId ? this.scopes.get(scopeId) : null
    this.selectedScopeId = scopeId
    previous?.setSelected(false)
    next?.setSelected(true)
    this.syncCover()
    return next?.state() ?? null
  }

  handle(input: unknown): void | Promise<void> {
    const request = desktopBrowserRequestSchema.parse(input)
    if (request.command.type === 'bounds' || request.command.type === 'occlude') {
      if (request.scopeId !== this.selectedScopeId) return
      return this.scopes.get(request.scopeId)?.handle(request.command)
    }
    return this.ensure(request.scopeId).handle(request.command)
  }

  handleAnnotationCommand(input: unknown): void {
    const request = desktopBrowserAnnotationRequestSchema.parse(input)
    this.scopes.get(request.scopeId)?.handleAnnotationCommand(request.command)
  }

  automation(taskId: string): InAppBrowserAutomationHost {
    return this.ensure(localDesktopBrowserScope(taskId)).automation()
  }

  open(value: string): boolean {
    return this.ensure(this.selectedScopeId ?? globalDesktopBrowserScope).open(value)
  }

  show(): void {
    this.ensure(this.selectedScopeId ?? globalDesktopBrowserScope).show()
  }

  hide(): void {
    if (this.selectedScopeId) this.scopes.get(this.selectedScopeId)?.hide()
  }

  shortcut(input: Input): boolean {
    return this.selectedScopeId
      ? this.scopes.get(this.selectedScopeId)?.shortcut(input) ?? false
      : false
  }

  accepts(contents: Electron.WebContents): boolean {
    for (const scope of this.scopes.values()) {
      if (scope.accepts(contents)) return true
    }
    return false
  }

  async receiveAnnotationEvent(contents: Electron.WebContents, input: unknown): Promise<void> {
    for (const scope of this.scopes.values()) {
      if (!scope.accepts(contents)) continue
      await scope.receiveAnnotationEvent(contents, input)
      return
    }
  }

  reset(): void {
    for (const scope of this.scopes.values()) scope.reset()
    this.syncCover()
  }

  async forget(scopeId: string): Promise<void> {
    const scope = this.scopes.get(scopeId)
    if (!scope) return
    this.scopes.delete(scopeId)
    if (this.selectedScopeId === scopeId) this.selectedScopeId = null
    scope.setSelected(false)
    await scope.dispose()
    this.syncCover()
  }

  private ensure(scopeId: string): InAppBrowserScope {
    let scope = this.scopes.get(scopeId)
    if (!scope) {
      scope = new InAppBrowserScope(this.parent, scopeId, () => this.syncCover(), this.rendererUrl)
      this.scopes.set(scopeId, scope)
      scope.setSelected(scopeId === this.selectedScopeId)
    }
    return scope
  }

  private syncCover(): void {
    const covered = Boolean(
      this.selectedScopeId && this.scopes.get(this.selectedScopeId)?.isVisible,
    )
    if (covered === this.covered) return
    this.covered = covered
    this.coverEditor(covered)
  }
}
