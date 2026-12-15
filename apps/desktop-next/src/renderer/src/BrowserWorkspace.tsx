import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowRight, ArrowUpRight, Globe, Plus, RotateCw, Square, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  browserAddress, desktopBrowserTabLimit, desktopBrowserUrlLimit,
  type DesktopBrowserCommand, type DesktopBrowserState, type DesktopBrowserTab,
} from '../../shared/in-app-browser'
import { measureViewBounds } from './measureViewBounds'
import './browserWorkspace.css'

const mac = navigator.platform.startsWith('Mac')

export function BrowserWorkspace() {
  const [state, setState] = useState<DesktopBrowserState | null>(null)
  useEffect(() => {
    let subscribed = true
    let receivedState = false
    const unsubscribe = window.linksense.onInAppBrowserState(next => {
      receivedState = true
      setState(next)
    })
    void window.linksense.inAppBrowserState().then(next => {
      if (subscribed && !receivedState) setState(next)
    }, () => undefined)
    return () => { subscribed = false; unsubscribe() }
  }, [])
  if (!state?.visible) return null
  const active = state.tabs.find(tab => tab.id === state.activeId)
  if (!active) return null
  return createPortal(<BrowserPanel state={state} active={active} />, document.body)
}

function BrowserPanel({ state, active }: { state: DesktopBrowserState; active: DesktopBrowserTab }) {
  const { t } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const tabs = useRef<HTMLDivElement>(null)
  const page = useId()
  const [commandFailed, setCommandFailed] = useState(false)

  function send(command: DesktopBrowserCommand) {
    setCommandFailed(false)
    void window.linksense.inAppBrowser(command).catch(() => setCommandFailed(true))
  }

  useLayoutEffect(() => {
    const element = dialog.current
    const surface = viewport.current
    if (!element || !surface) return
    element.showModal()
    const layout = () => {
      void window.linksense.inAppBrowser({ type: 'bounds', bounds: measureViewBounds(surface) })
        .catch(() => setCommandFailed(true))
    }
    layout()
    const observer = new ResizeObserver(layout)
    observer.observe(surface)
    return () => {
      observer.disconnect()
      element.close()
    }
  }, [])

  useLayoutEffect(() => {
    tabs.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active.id])

  const canAddTab = state.tabs.length < desktopBrowserTabLimit
  return (
    <dialog ref={dialog} className="browser-workspace" aria-label={t('inAppBrowser.title')}
      onCancel={event => { event.preventDefault(); send({ type: 'hide' }) }}>
      <header className={`titlebar main-titlebar browser-titlebar${mac ? ' with-traffic-lights' : ''}`}>
        <button className="icon-btn browser-return" type="button" title={t('nav.backToApp')}
          aria-label={t('nav.backToApp')} onClick={() => send({ type: 'hide' })}>
          <ArrowLeft size={16} aria-hidden="true" />
          <span>{t('nav.backToApp')}</span>
        </button>
        <div className="browser-tabs no-drag" ref={tabs} role="tablist" aria-label={t('inAppBrowser.tabs')}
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
    </dialog>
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
