import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { ArrowLeft, ArrowRight, ArrowUpRight, Globe, MousePointer2, Plus, RotateCw, Square, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  browserAddress, desktopBrowserTabLimit, desktopBrowserUrlLimit,
  type DesktopBrowserAnnotationCommand, type DesktopBrowserCommand, type DesktopBrowserState, type DesktopBrowserTab,
} from '../../shared/in-app-browser'
import {
  emitBrowserAnnotationEvent, focusBrowserAnnotationComposer, subscribeBrowserAnnotationCommands,
} from './browserAnnotationBridge'
import { shouldOccludeBrowser, type BrowserOcclusionOverlay, type BrowserOcclusionRect } from './browserOcclusion'
import { measureViewBounds } from './measureViewBounds'
import './browserWorkspace.css'

interface InAppBrowserController {
  state: DesktopBrowserState | null
  scopeId: string | null
  visible: boolean
  tabActive: boolean
  selectScope: (scopeId: string | null) => void
  send: (command: DesktopBrowserCommand) => Promise<void>
  sendAnnotation: (command: DesktopBrowserAnnotationCommand) => Promise<void>
  open: (url: string) => Promise<void>
  activate: () => void
  deactivate: () => void
  hide: () => Promise<void>
  toggle: () => Promise<void>
}

const InAppBrowserContext = createContext<InAppBrowserController | null>(null)

export function useInAppBrowser(): InAppBrowserController {
  const value = useContext(InAppBrowserContext)
  if (!value) throw new Error('useInAppBrowser must be used inside BrowserWorkspaceProvider')
  return value
}

export function BrowserWorkspaceProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<DesktopBrowserState | null>(null)
  const [scopeId, setScopeId] = useState<string | null>(null)
  const [tabActive, setTabActive] = useState(false)
  const scope = useRef<string | null>(null)
  const scopeSequence = useRef(0)
  const previousVisible = useRef(false)
  const previousStateVisible = useRef(false)
  const previousActivation = useRef<number | null>(null)
  const viewport = useRef<BrowserOcclusionRect | null>(null)
  const occluded = useRef<boolean | null>(null)
  const occlusionFrame = useRef<number | null>(null)

  useEffect(() => {
    return window.linksense.onInAppBrowserState(event => {
      if (event.scopeId === scope.current) setState(event.state)
    })
  }, [])

  const selectScope = useCallback((nextScope: string | null) => {
    const normalized = nextScope || null
    if (scope.current === normalized) return
    scope.current = normalized
    setScopeId(normalized)
    const sequence = ++scopeSequence.current
    setState(null)
    setTabActive(false)
    previousVisible.current = false
    previousStateVisible.current = false
    previousActivation.current = null
    viewport.current = null
    occluded.current = null
    void window.linksense.inAppBrowserSelect(normalized).then(next => {
      if (sequence !== scopeSequence.current || scope.current !== normalized) return
      setState(next)
      setTabActive(Boolean(next?.visible))
      previousStateVisible.current = Boolean(next?.visible)
      previousActivation.current = next?.activation ?? null
    }, () => undefined)
  }, [])

  useEffect(() => {
    if (!state) return
    if (!state.visible) setTabActive(false)
    else if (!previousStateVisible.current || previousActivation.current === null ||
      state.activation !== previousActivation.current) setTabActive(true)
    previousStateVisible.current = state.visible
    previousActivation.current = state.activation
  }, [state])

  useEffect(() => {
    if (previousVisible.current && !state?.visible) {
      requestAnimationFrame(() => requestAnimationFrame(() => focusBrowserAnnotationComposer()))
    }
    previousVisible.current = !!state?.visible
  }, [state?.visible])

  const flushOcclusion = useCallback(() => {
    const overlays: BrowserOcclusionOverlay[] = []
    for (const element of document.querySelectorAll<HTMLElement>(
      'dialog[open], [aria-modal="true"], [data-browser-occluder]',
    )) {
      const style = getComputedStyle(element)
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') continue
      const rect = element.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) continue
      overlays.push({
        modal: element.matches('dialog[open], [aria-modal="true"]'),
        bounds: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
      })
    }
    const next = shouldOccludeBrowser(viewport.current, overlays)
    const scopeId = scope.current
    if (!scopeId) return
    if (occluded.current === next) return
    occluded.current = next
    void window.linksense.inAppBrowser({
      scopeId,
      command: { type: 'occlude', occluded: next },
    }).catch(() => undefined)
  }, [])
  const scheduleOcclusion = useCallback(() => {
    if (occlusionFrame.current !== null) return
    occlusionFrame.current = requestAnimationFrame(() => {
      occlusionFrame.current = null
      flushOcclusion()
    })
  }, [flushOcclusion])
  const send = useCallback((command: DesktopBrowserCommand) => {
    const scopeId = scope.current
    if (!scopeId) return Promise.reject(new Error('No active browser scope'))
    if (command.type === 'bounds') {
      viewport.current = command.bounds
      flushOcclusion()
    }
    return window.linksense.inAppBrowser({ scopeId, command })
  }, [flushOcclusion])

  useEffect(() => {
    const observer = new MutationObserver(flushOcclusion)
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        'open', 'aria-modal', 'data-browser-occluder', 'data-open', 'data-closed', 'data-popup-open',
        'aria-hidden', 'hidden', 'style',
      ],
    })
    window.addEventListener('resize', scheduleOcclusion)
    document.addEventListener('scroll', scheduleOcclusion, true)
    flushOcclusion()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', scheduleOcclusion)
      document.removeEventListener('scroll', scheduleOcclusion, true)
      if (occlusionFrame.current !== null) {
        cancelAnimationFrame(occlusionFrame.current)
        occlusionFrame.current = null
      }
    }
  }, [flushOcclusion, scheduleOcclusion])

  const sendAnnotation = useCallback((command: DesktopBrowserAnnotationCommand) => {
    const scopeId = scope.current
    if (!scopeId) return Promise.reject(new Error('No active browser scope'))
    return window.linksense.inAppBrowserAnnotation({ scopeId, command })
  }, [])
  const open = useCallback((url: string) => send({ type: 'open', url }), [send])
  const activate = useCallback(() => setTabActive(true), [])
  const deactivate = useCallback(() => setTabActive(false), [])
  const hide = useCallback(() => send({ type: 'hide' }), [send])
  const visible = Boolean(state?.visible)
  const toggle = useCallback(async () => {
    if (!scope.current) return
    if (!visible) {
      setTabActive(true)
      await send({ type: 'show' })
    } else if (!tabActive) {
      setTabActive(true)
    } else {
      await send({ type: 'hide' })
    }
  }, [send, tabActive, visible])

  useEffect(() => subscribeBrowserAnnotationCommands(command => {
    const scopeId = scope.current
    if (!scopeId) return
    void window.linksense.inAppBrowserAnnotation({ scopeId, command }).catch(() => undefined)
  }), [])

  const onAnnotationEvent = useEffectEvent((
    input: Parameters<Parameters<typeof window.linksense.onInAppBrowserAnnotation>[0]>[0],
  ) => {
    if (input.scopeId !== scope.current) return
    const event = input.event
    if (event.type === 'commit') {
      void hide().catch(() => undefined)
      return
    }
    emitBrowserAnnotationEvent(event)
  })

  useEffect(() => window.linksense.onInAppBrowserAnnotation(onAnnotationEvent), [])

  const value = useMemo<InAppBrowserController>(() => ({
    state, scopeId, visible, tabActive, selectScope, send, sendAnnotation, open, activate, deactivate, hide, toggle,
  }), [
    state, scopeId, visible, tabActive, selectScope, send, sendAnnotation, open,
    activate, deactivate, hide, toggle,
  ])

  return <InAppBrowserContext.Provider value={value}>{children}</InAppBrowserContext.Provider>
}

export function BrowserPanel({ onHide, className = '', unsentAnnotations = 0 }: {
  onHide?: () => void
  className?: string
  unsentAnnotations?: number
} = {}) {
  const browser = useInAppBrowser()
  const { state } = browser
  const active = state?.tabs.find(tab => tab.id === state.activeId)
  if (!state?.visible || !active) return null
  return <BrowserPanelContent state={state} active={active} browser={browser} onHide={onHide}
    className={className} unsentAnnotations={unsentAnnotations} />
}

function BrowserPanelContent({ state, active, browser, onHide, className, unsentAnnotations }: {
  state: DesktopBrowserState
  active: DesktopBrowserTab
  browser: InAppBrowserController
  onHide?: () => void
  className: string
  unsentAnnotations: number
}) {
  const { t, i18n } = useTranslation()
  const viewport = useRef<HTMLDivElement>(null)
  const tabs = useRef<HTMLDivElement>(null)
  const page = useId()
  const confirmTitle = useId()
  const [confirmHide, setConfirmHide] = useState(false)
  const [commandFailed, setCommandFailed] = useState(false)
  const [theme, setTheme] = useState<'light' | 'dark'>(
    () => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  )

  function send(command: DesktopBrowserCommand) {
    setCommandFailed(false)
    void browser.send(command).catch(() => setCommandFailed(true))
  }
  function sendAnnotation(command: DesktopBrowserAnnotationCommand) {
    setCommandFailed(false)
    void browser.sendAnnotation(command).catch(() => setCommandFailed(true))
  }

  useLayoutEffect(() => {
    const surface = viewport.current
    if (!surface) return
    const layout = () => {
      void browser.send({ type: 'bounds', bounds: measureViewBounds(surface) })
        .catch(() => setCommandFailed(true))
    }
    layout()
    const observer = new ResizeObserver(layout)
    observer.observe(surface)
    return () => {
      observer.disconnect()
      void browser.send({ type: 'bounds', bounds: { x: 0, y: 0, width: 0, height: 0 } }).catch(() => undefined)
    }
  }, [browser.send])

  useLayoutEffect(() => {
    tabs.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active.id])

  useEffect(() => {
    if (!confirmHide) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setConfirmHide(false) }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [confirmHide])

  const requestHide = () => {
    if (unsentAnnotations > 0) setConfirmHide(true)
    else onHide?.()
  }

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    sendAnnotation({
      type: 'configure',
      locale: i18n.language,
      theme,
      labels: {
        selectElement: t('inAppBrowser.annotation.selectElement'),
        pen: t('inAppBrowser.annotation.pen'),
        shapes: t('inAppBrowser.annotation.shapes'),
        text: t('inAppBrowser.annotation.text'),
        hideTools: t('inAppBrowser.annotation.hideTools'),
        clearAll: t('inAppBrowser.annotation.clearAll'),
        send: t('inAppBrowser.annotation.send'),
        close: t('inAppBrowser.annotation.close'),
        notePlaceholder: t('inAppBrowser.annotation.notePlaceholder'),
        addToChat: t('inAppBrowser.annotation.addToChat'),
        inkColor: t('inAppBrowser.annotation.inkColor'),
        lineWidth: t('inAppBrowser.annotation.lineWidth'),
        thin: t('inAppBrowser.annotation.thin'),
        medium: t('inAppBrowser.annotation.medium'),
        thick: t('inAppBrowser.annotation.thick'),
        extraThick: t('inAppBrowser.annotation.extraThick'),
        clay: t('inAppBrowser.annotation.clay'),
        red: t('inAppBrowser.annotation.red'),
        blue: t('inAppBrowser.annotation.blue'),
        green: t('inAppBrowser.annotation.green'),
        black: t('inAppBrowser.annotation.black'),
        white: t('inAppBrowser.annotation.white'),
        line: t('inAppBrowser.annotation.line'),
        arrow: t('inAppBrowser.annotation.arrow'),
        rectangle: t('inAppBrowser.annotation.rectangle'),
        ellipse: t('inAppBrowser.annotation.ellipse'),
        drawing: t('inAppBrowser.annotation.drawing'),
        selectedElement: t('inAppBrowser.annotation.selectedElement'),
        selectedElements: t('inAppBrowser.annotation.selectedElements'),
        limit: t('inAppBrowser.annotation.limit'),
        toolbar: t('inAppBrowser.annotation.toolbar'),
      },
    })
  }, [i18n.language, theme, t])

  const canAddTab = state.tabs.length < desktopBrowserTabLimit
  return (
    <section className={`browser-panel${className ? ` ${className}` : ''}`} aria-label={t('inAppBrowser.title')}>
      <header className="browser-panel-header">
        <div className="browser-tabs" ref={tabs} role="tablist" aria-label={t('inAppBrowser.tabs')}
          onKeyDown={event => {
            if (!(event.target instanceof HTMLButtonElement) || event.target.role !== 'tab' ||
                event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
            const current = state.tabs.indexOf(active)
            const count = state.tabs.length
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1
              : event.key === 'ArrowLeft' ? (current + count - 1) % count
                : event.key === 'ArrowRight' ? (current + 1) % count : -1
            const target = state.tabs[next]
            if (!target) return
            event.preventDefault()
            tabs.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus()
            send({ type: 'select', id: target.id })
          }}>
          {state.tabs.map(tab => {
            const label = tab.title || (tab.url ? new URL(tab.url).hostname : t('inAppBrowser.newTab'))
            const selected = active === tab
            return (
              <div className="browser-tab" key={tab.id} data-selected={selected || undefined}>
                <button type="button" id={`${page}-${tab.id}`} role="tab" aria-controls={selected ? page : undefined}
                  className="browser-tab-label" aria-selected={selected} tabIndex={selected ? 0 : -1}
                  title={label} onClick={() => send({ type: 'select', id: tab.id })}>
                  {tab.loading ? <span className="cloud-spinner" aria-hidden="true" /> : <Globe size={14} aria-hidden="true" />}
                  <bdi>{label}</bdi>
                </button>
                <button type="button" className="icon-btn browser-tab-close" tabIndex={selected ? 0 : -1}
                  title={t('inAppBrowser.closeTab', { title: label })} aria-label={t('inAppBrowser.closeTab', { title: label })}
                  onClick={() => send({ type: 'close', id: tab.id })}>
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
            )
          })}
        </div>
        <button className="icon-btn browser-new-tab" type="button" disabled={!canAddTab}
          title={t(canAddTab ? 'inAppBrowser.newTab' : 'inAppBrowser.tabLimit')} aria-label={t('inAppBrowser.newTab')}
          onClick={() => send({ type: 'new-tab' })}>
          <Plus size={17} aria-hidden="true" />
        </button>
        {onHide && (
          <button className="icon-btn browser-panel-close" type="button" title={t('inAppBrowser.close')}
            aria-label={t('inAppBrowser.close')} onClick={requestHide}>
            <X size={15} aria-hidden="true" />
          </button>
        )}
      </header>
      <div className="browser-toolbar" role="group" aria-label={t('inAppBrowser.navigation')}>
        <button className="icon-btn" type="button" disabled={!active.canGoBack} title={t('inAppBrowser.back')}
          aria-label={t('inAppBrowser.back')} onClick={() => send({ type: 'back' })}>
          <ArrowLeft size={17} aria-hidden="true" />
        </button>
        <button className="icon-btn" type="button" disabled={!active.canGoForward} title={t('inAppBrowser.forward')}
          aria-label={t('inAppBrowser.forward')} onClick={() => send({ type: 'forward' })}>
          <ArrowRight size={17} aria-hidden="true" />
        </button>
        <button className="icon-btn" type="button" disabled={!active.url}
          title={t(active.loading ? 'inAppBrowser.stop' : 'inAppBrowser.reload')}
          aria-label={t(active.loading ? 'inAppBrowser.stop' : 'inAppBrowser.reload')}
          onClick={() => send({ type: active.loading ? 'stop' : 'reload' })}>
          {active.loading ? <Square size={13} aria-hidden="true" /> : <RotateCw size={16} aria-hidden="true" />}
        </button>
        <BrowserAddress active={active} focus={state.addressFocus} onNavigate={url => {
          send({ type: 'navigate', id: active.id, url })
        }} />
        <button className="icon-btn browser-annotate-toggle" type="button"
          aria-pressed={state.annotation.active}
          disabled={!active.url || !!active.error || active.loading}
          title={t(state.annotation.active ? 'inAppBrowser.exitAnnotate' : 'inAppBrowser.annotate')}
          aria-label={t(state.annotation.active ? 'inAppBrowser.exitAnnotate' : 'inAppBrowser.annotate')}
          onClick={() => sendAnnotation({ type: 'set-mode', active: !state.annotation.active })}>
          <MousePointer2 size={16} aria-hidden="true" />
        </button>
        <button className="icon-btn" type="button" disabled={!active.url} title={t('inAppBrowser.openExternal')}
          aria-label={t('inAppBrowser.openExternal')} onClick={() => send({ type: 'external' })}>
          <ArrowUpRight size={17} aria-hidden="true" />
        </button>
      </div>
      {(state.atTabLimit || commandFailed) && <p className="browser-notice" role="status">
        {t(state.atTabLimit ? 'inAppBrowser.tabLimit' : 'inAppBrowser.commandFailed')}
      </p>}
      <div className="browser-viewport" ref={viewport} role="tabpanel" id={page}
        aria-labelledby={`${page}-${active.id}`} tabIndex={active.url && !active.error ? 0 : -1}
        onFocus={event => {
          if (event.currentTarget === event.target && active.url && !active.error) send({ type: 'focus-page' })
        }}>
        {active.error && (
          <div className="browser-empty">
            <Globe size={24} aria-hidden="true" />
            <p role="alert">{t(`inAppBrowser.error.${active.error}`)}</p>
            <button className="settings-action" type="button" onClick={() => send({ type: 'reload' })}>
              {t('cloud.list.retry')}
            </button>
          </div>
        )}
        {!active.url && <div className="browser-empty">
          <Globe size={24} aria-hidden="true" />
          <p>{t('inAppBrowser.empty')}</p>
        </div>}
      </div>
      {confirmHide && (
        <div
          className="browser-close-confirm-backdrop"
          onMouseDown={event => { if (event.target === event.currentTarget) setConfirmHide(false) }}
        >
          <div className="browser-close-confirm" role="dialog" aria-modal="true" aria-labelledby={confirmTitle}>
            <h2 id={confirmTitle}>{t('inAppBrowser.unsentConfirmTitle')}</h2>
            <p>{t('inAppBrowser.unsentConfirmBody', { count: unsentAnnotations })}</p>
            <div className="browser-close-confirm-actions">
              <button type="button" className="settings-action" autoFocus onClick={() => setConfirmHide(false)}>
                {t('inAppBrowser.keepEditing')}
              </button>
              <button type="button" className="settings-action" onClick={() => {
                setConfirmHide(false)
                onHide?.()
              }}>
                {t('inAppBrowser.closeAndKeep')}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

function BrowserAddress({ active, focus, onNavigate }: {
  active: DesktopBrowserTab
  focus: number
  onNavigate: (url: string) => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState<{ id: string; value: string; invalid?: boolean } | null>(null)
  const current = draft?.id === active.id ? draft : null
  const value = current?.value ?? active.url ?? ''
  const invalid = current?.invalid
  useLayoutEffect(() => {
    if (focus === 0) return
    const frame = requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.select()
    })
    return () => cancelAnimationFrame(frame)
  }, [focus])
  return (
    <form className="browser-address" onSubmit={event => {
      event.preventDefault()
      const url = browserAddress(value)
      if (!url) { setDraft({ id: active.id, value, invalid: true }); return }
      setDraft(null)
      onNavigate(url)
    }}>
      <Globe size={14} aria-hidden="true" />
      <input ref={input} type="text" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} dir="ltr"
        maxLength={desktopBrowserUrlLimit} aria-label={t('inAppBrowser.address')} aria-invalid={invalid || undefined}
        aria-describedby={invalid ? id : undefined} placeholder="example.com" value={value}
        onChange={event => setDraft({ id: active.id, value: event.currentTarget.value })}
        onKeyDown={event => {
          if (event.key !== 'Escape' || !current || event.nativeEvent.isComposing) return
          event.preventDefault()
          setDraft(null)
        }} />
      {invalid && <span className="browser-invalid" role="alert" id={id}>{t('inAppBrowser.invalidAddress')}</span>}
    </form>
  )
}
