import { useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { ArtifactPanel } from './ArtifactPanel'
import { IconClose, IconFile, IconFolder, IconDesktop, IconPlus } from './icons'
import { BrowserPanel } from './BrowserPanel'
import type { BrowserState } from '../../shared/browser'
import { ProjectFilePanel } from './ProjectFilePanel'
import type { WorkbenchTab } from './workbenchTabs'

interface Props {
  onHide?: () => void
  browserState?: BrowserState
  onNewBrowser?: () => void
  tabs: WorkbenchTab[]
  active: WorkbenchTab
  onSelect: (key: string) => void
  onClose: (key: string) => void
  onOpen: (tab: WorkbenchTab) => void
  onReveal: (tab: WorkbenchTab) => void
  onOpenPublished: (tab: WorkbenchTab) => void
}

export function WorkbenchPanel({
  tabs,
  active,
  onSelect,
  onClose,
  onOpen,
  onReveal,
  onOpenPublished,
  browserState,
  onNewBrowser,
  onHide,
}: Props) {
  const { t } = useTranslation()
  const activeElement = useRef<HTMLDivElement>(null)
  const tabbar = useRef<HTMLDivElement>(null)
  const focusSelection = useRef(false)
  const id = useId()
  const bytes = active.kind === 'browser' ? 0 : active.preview.size
  const size = bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024
    ? `${Math.round(bytes / 1024)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  const metadata = active.kind === 'artifact' && active.preview.version
    ? `${size} · v${active.preview.version}` : size

  useEffect(() => {
    activeElement.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    if (focusSelection.current) {
      activeElement.current?.querySelector<HTMLButtonElement>('[role="tab"]')?.focus()
      focusSelection.current = false
    }
  }, [active.key, tabs.length])

  useEffect(() => {
    const element = tabbar.current
    if (!element) return
    const observer = new ResizeObserver(() => {
      activeElement.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const moveSelection = (direction: -1 | 1) => {
    const index = tabs.findIndex((tab) => tab.key === active.key)
    const next = tabs[(index + direction + tabs.length) % tabs.length]
    if (next) {
      focusSelection.current = next.key !== active.key
      if (!focusSelection.current) activeElement.current?.querySelector<HTMLButtonElement>('[role="tab"]')?.focus()
      onSelect(next.key)
    }
  }

  return (
    <aside className="workbench-panel" aria-label={`${active.kind === 'browser' ? t('workbench.panelLabel.browser') : t('workbench.panelLabel.file')}: ${active.label}`}>
      <header className="workbench-header titlebar">
      <div
        className="workbench-tabbar"
        ref={tabbar}
        role="tablist"
        aria-label={t('workbench.tabsAria')}
        onKeyDown={(event) => {
          if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault()
            const next = tabs[event.key === 'Home' ? 0 : tabs.length - 1]
            focusSelection.current = next.key !== active.key
            if (!focusSelection.current) activeElement.current?.querySelector<HTMLButtonElement>('[role="tab"]')?.focus()
            onSelect(next.key)
            return
          }
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          moveSelection(event.key === 'ArrowLeft' ? -1 : 1)
        }}
      >
        {tabs.map((tab, index) => {
          const selected = tab.key === active.key
          const tabId = `${id}-tab-${index}`
          return (
            <div
              className={`workbench-tab${selected ? ' is-active' : ''}`}
              key={tab.key}
              ref={selected ? activeElement : undefined}
              title={tab.kind === 'browser' ? tab.url : tab.preview.path}
            >
              <button
                type="button"
                className="workbench-tab-select"
                role="tab"
                id={tabId}
                aria-controls={`${id}-panel`}
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => onSelect(tab.key)}
              >
                {tab.kind === 'browser' ? <IconDesktop size={14} /> : <IconFile size={14} />}
                <span>{tab.label}</span>
              </button>
              <button
                type="button"
                className="workbench-tab-close"
                disabled={tab.kind === 'browser' && browserState?.control !== 'user'}
                title={tab.kind === 'browser' && browserState?.control !== 'user' ? t('workbench.takeControlBeforeClose') : undefined}
                onClick={() => { focusSelection.current = true; onClose(tab.key) }}
                aria-label={t('workbench.closeTab', { name: tab.label })}
              >
                <IconClose size={12} />
              </button>
            </div>
          )
        })}
        {onNewBrowser && <button type="button" className="icon-btn no-drag" aria-label={t('workbench.newBrowserTab')} onClick={onNewBrowser}><IconPlus size={16} /></button>}
      </div>
      {active.kind !== 'browser' && (
      <div className="workbench-actions">
        <span className="workbench-file-meta" title={`${active.preview.path} · ${metadata}`}>{metadata}</span>
        {active.kind === 'artifact' && active.preview.sourceUrl && (
          <button type="button" className="workbench-open" onClick={() => onOpenPublished(active)}>{t('workbench.published')}</button>
        )}
        <button type="button" className="icon-btn small" onClick={() => onReveal(active)} aria-label={t('workbench.revealInFinder')} title={active.preview.path}>
          <IconFolder size={15} />
        </button>
        <button type="button" className="workbench-open" onClick={() => onOpen(active)}>{t('workbench.open')}</button>
      </div>
      )}
      {onHide && <button type="button" className="icon-btn no-drag" aria-label={t('workbench.hidePanel')} onClick={onHide}><IconClose size={16} /></button>}
      </header>
      <div className="workbench-tabpanels">
        <section
          className="workbench-tabpanel"
          role="tabpanel"
          id={`${id}-panel`}
          aria-labelledby={`${id}-tab-${tabs.findIndex((tab) => tab.key === active.key)}`}
          key={active.key}
        >
          {active.kind === 'browser' ? <BrowserPanel taskId={active.taskId} pageId={active.pageId} state={browserState} /> : active.kind === 'artifact' ? (
            <ArtifactPanel
              artifact={active.preview}
              onOpen={() => onOpen(active)}
            />
          ) : (
            <ProjectFilePanel
              file={active.preview}
              onOpen={() => onOpen(active)}
            />
          )}
        </section>
      </div>
    </aside>
  )
}
