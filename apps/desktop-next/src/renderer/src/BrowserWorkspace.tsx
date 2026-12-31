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
import { Input } from '@/components/ui/input'
import { ArrowLeft, ArrowRight, ArrowUpRight, Globe, MousePointer2, Plus, RotateCw, Square, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  browserAddress, desktopBrowserTabLimit, desktopBrowserUrlLimit,
  type DesktopBrowserAnnotationCommand, type DesktopBrowserCommand, type DesktopBrowserState, type DesktopBrowserTab,
} from '../../shared/in-app-browser'
import {
  emitBrowserAnnotationEvent, focusBrowserAnnotationComposer, subscribeBrowserAnnotationCommands,
} from './browserAnnotationBridge'
import { useBrowserViewport } from './browserViewport'
import './browserWorkspace.css'
import { Button, IconButton } from '@/components/ui/button'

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
  // A file or side chat can cover an open browser until that scope explicitly reveals it again.
  const [backgroundTabs, setBackgroundTabs] = useState(() => new Map<string, number>())
  const visible = Boolean(state?.visible)
  const activation = state?.visible ? state.activation : null
  const tabActive = scopeId !== null && activation !== null && backgroundTabs.get(scopeId) !== activation
  const scope = useRef<string | null>(null)
  const scopeSequence = useRef(0)
  const previousVisible = useRef(false)

  const clearBackgroundTab = useCallback((id: string) => {
    setBackgroundTabs(current => {
      if (!current.has(id)) return current
      const next = new Map(current)
      next.delete(id)
      return next
    })
  }, [])

  useEffect(() => {
    return window.linksense.onInAppBrowserState(event => {
      if (!event.state.visible) clearBackgroundTab(event.scopeId)
      if (event.scopeId === scope.current) setState(event.state)
    })
  }, [clearBackgroundTab])

  const selectScope = useCallback((nextScope: string | null) => {
    const normalized = nextScope || null
    if (scope.current === normalized) return
    scope.current = normalized
    setScopeId(normalized)
    const sequence = ++scopeSequence.current
    setState(null)
    previousVisible.current = false
    void window.linksense.inAppBrowserSelect(normalized).then(next => {
      if (sequence !== scopeSequence.current || scope.current !== normalized) return
      setState(next)
    }, () => undefined)
  }, [])

  useLayoutEffect(() => {
    const closed = previousVisible.current && !visible
    previousVisible.current = visible
    if (!closed) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(focusBrowserAnnotationComposer)
    })
    return () => cancelAnimationFrame(frame)
  }, [scopeId, visible])

  const send = useCallback((command: DesktopBrowserCommand) => {
    const scopeId = scope.current
    if (!scopeId) return Promise.reject(new Error('No active browser scope'))
    return window.linksense.inAppBrowser({ scopeId, command })
  }, [])

  const sendAnnotation = useCallback((command: DesktopBrowserAnnotationCommand) => {
    const scopeId = scope.current
    if (!scopeId) return Promise.reject(new Error('No active browser scope'))
    return window.linksense.inAppBrowserAnnotation({ scopeId, command })
  }, [])
  const open = useCallback((url: string) => send({ type: 'open', url }), [send])
  const activate = useCallback(() => {
    if (scopeId) clearBackgroundTab(scopeId)
  }, [clearBackgroundTab, scopeId])
  const deactivate = useCallback(() => {
    if (!scopeId || activation === null) return
    setBackgroundTabs(current => current.get(scopeId) === activation ? current : new Map(current).set(scopeId, activation))
  }, [scopeId, activation])
  const hide = useCallback(() => send({ type: 'hide' }), [send])
  const toggle = useCallback(async () => {
    if (!scope.current) return
    if (visible && !tabActive) activate()
    else await send({ type: visible ? 'hide' : 'show' })
  }, [activate, send, tabActive, visible])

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
  const tabs = useRef<HTMLDivElement>(null)
  const page = useId()
  const confirmTitle = useId()
  const [confirmHide, setConfirmHide] = useState(false)
  const [commandFailed, setCommandFailed] = useState(false)
  const viewport = useBrowserViewport(browser.scopeId, state.activation, () => setCommandFailed(true))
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
                <Button bare type="button" id={`${page}-${tab.id}`} role="tab" aria-controls={selected ? page : undefined}
                  className="browser-tab-label" aria-selected={selected} tabIndex={selected ? 0 : -1} onClick={() => send({ type: 'select', id: tab.id })}>
                  {tab.loading ? <span className="cloud-spinner inline-block w-[13px] h-[13px] border-2 border-[color-mix(in_srgb,currentColor_24%,transparent)] border-t-current rounded-full" aria-hidden="true" /> : <Globe size={14} aria-hidden="true" />}
                  <bdi>{label}</bdi>
                </Button>
                <IconButton type="button" className="browser-tab-close" tabIndex={selected ? 0 : -1} aria-label={t('inAppBrowser.closeTab', { title: label })}
                  onClick={() => send({ type: 'close', id: tab.id })}>
                  <X size={13} aria-hidden="true" />
                </IconButton>
              </div>
            )
          })}
        </div>
        <IconButton className="browser-new-tab" type="button" disabled={!canAddTab} aria-label={t('inAppBrowser.newTab')}
          onClick={() => send({ type: 'new-tab' })}>
          <Plus size={17} aria-hidden="true" />
        </IconButton>
        {onHide && (
          <IconButton className="browser-panel-close" type="button"
            aria-label={t('inAppBrowser.close')} onClick={requestHide}>
            <X size={15} aria-hidden="true" />
          </IconButton>
        )}
      </header>
      <div className="browser-toolbar" role="group" aria-label={t('inAppBrowser.navigation')}>
        <IconButton type="button" disabled={!active.canGoBack}
          aria-label={t('inAppBrowser.back')} onClick={() => send({ type: 'back' })}>
          <ArrowLeft size={17} aria-hidden="true" />
        </IconButton>
        <IconButton type="button" disabled={!active.canGoForward}
          aria-label={t('inAppBrowser.forward')} onClick={() => send({ type: 'forward' })}>
          <ArrowRight size={17} aria-hidden="true" />
        </IconButton>
        <IconButton type="button" disabled={!active.url}
          aria-label={t(active.loading ? 'inAppBrowser.stop' : 'inAppBrowser.reload')}
          onClick={() => send({ type: active.loading ? 'stop' : 'reload' })}>
          {active.loading ? <Square size={13} aria-hidden="true" /> : <RotateCw size={16} aria-hidden="true" />}
        </IconButton>
        <BrowserAddress active={active} focus={state.addressFocus} onNavigate={url => {
          send({ type: 'navigate', id: active.id, url })
        }} />
        <IconButton className="browser-annotate-toggle" type="button"
          aria-pressed={state.annotation.active}
          disabled={!active.url || !!active.error || active.loading}
          aria-label={t(state.annotation.active ? 'inAppBrowser.exitAnnotate' : 'inAppBrowser.annotate')}
          onClick={() => sendAnnotation({ type: 'set-mode', active: !state.annotation.active })}>
          <MousePointer2 size={16} aria-hidden="true" />
        </IconButton>
        <IconButton type="button" disabled={!active.url}
          aria-label={t('inAppBrowser.openExternal')} onClick={() => send({ type: 'external' })}>
          <ArrowUpRight size={17} aria-hidden="true" />
        </IconButton>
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
            <Button bare className="settings-action" type="button" onClick={() => send({ type: 'reload' })}>
              {t('cloud.list.retry')}
            </Button>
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
              <Button bare type="button" className="settings-action" autoFocus onClick={() => setConfirmHide(false)}>
                {t('inAppBrowser.keepEditing')}
              </Button>
              <Button bare type="button" className="settings-action" onClick={() => {
                setConfirmHide(false)
                onHide?.()
              }}>
                {t('inAppBrowser.closeAndKeep')}
              </Button>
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
      <Input bare ref={input} type="text" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} dir="ltr"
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
