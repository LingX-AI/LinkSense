import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { ArtifactPanel } from './ArtifactPanel'
import { ExternalLinkIcon, FolderOpenIcon, GlobeIcon, PlusIcon, XIcon } from 'lucide-react'
import { BrowserPanel } from './BrowserPanel'
import type { BrowserState } from '../../shared/browser'
import { ProjectFilePanel } from './ProjectFilePanel'
import { PreviewFileIcon, PreviewTabs } from './PreviewTabs'
import { PreviewRevisionActions } from './PreviewRevisionActions'
import type { WorkbenchTab } from './workbenchTabs'
import { cloudFileSize } from './cloudAttachments'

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
  onRequestRevision?: (request: string) => void
}

export function WorkbenchPanel({
  tabs,
  active,
  onSelect,
  onClose,
  onOpen,
  onReveal,
  onOpenPublished,
  onRequestRevision,
  browserState,
  onNewBrowser,
  onHide,
}: Props) {
  const { t } = useTranslation()
  const id = useId()
  const isBrowser = active.kind === 'browser'
  const size = isBrowser ? '' : cloudFileSize(active.preview.size)
  const metadata = active.kind === 'artifact' && active.preview.version ? `${size} · v${active.preview.version}` : size

  return (
    <aside className="workbench-panel preview-pane" aria-label={t(isBrowser ? 'workbench.panelLabel.browser' : 'workbench.panelLabel.file')}>
      <header className="workbench-header preview-topbar">
        <PreviewTabs
          id={id}
          label={t('workbench.tabsAria')}
          tabs={tabs.map(tab => ({
            key: tab.key,
            label: tab.label,
            title: tab.kind === 'browser' ? tab.url : tab.preview.path,
            browser: tab.kind === 'browser',
            closeDisabled: tab.kind === 'browser' && browserState?.control !== 'user'
              ? t('workbench.takeControlBeforeClose') : undefined,
          }))}
          activeKey={active.key}
          onSelect={onSelect}
          onClose={onClose}
        />
        {onNewBrowser && isBrowser && (
          <button type="button" className="icon-btn small" aria-label={t('workbench.newBrowserTab')} title={t('workbench.newBrowserTab')} onClick={onNewBrowser}>
            <PlusIcon size={16} />
          </button>
        )}
        {onHide && <button type="button" className="icon-btn small" aria-label={t('workbench.hidePanel')} title={t('workbench.hidePanel')} onClick={onHide}><XIcon size={16} /></button>}
      </header>
      {!isBrowser && (
        <div className="preview-document-toolbar">
          <div className="preview-document-name" title={active.preview.path}>
            <PreviewFileIcon name={active.preview.name} size={17} />
            <strong>{active.preview.name}</strong>
            <span>{metadata}</span>
          </div>
          <div className="preview-document-actions">
            {active.kind === 'artifact' && active.preview.sourceUrl && (
              <button type="button" className="workbench-open" title={t('workbench.published')} aria-label={t('workbench.published')} onClick={() => onOpenPublished(active)}>
                <GlobeIcon size={15} />
                <span>{t('workbench.published')}</span>
              </button>
            )}
            <button type="button" className="icon-btn small" onClick={() => onReveal(active)} aria-label={t('workbench.revealInFolder')} title={t('workbench.revealInFolder')}>
              <FolderOpenIcon size={16} />
            </button>
            <button type="button" className="workbench-open" title={t('workbench.open')} aria-label={t('workbench.open')} onClick={() => onOpen(active)}>
              <ExternalLinkIcon size={15} />
              <span>{t('workbench.open')}</span>
            </button>
          </div>
        </div>
      )}
      <div className="workbench-tabpanels">
        <section
          className="workbench-tabpanel"
          role="tabpanel"
          id={`${id}-panel`}
          aria-labelledby={`${id}-tab-${tabs.findIndex(tab => tab.key === active.key)}`}
          key={active.key}
          tabIndex={isBrowser ? undefined : 0}
        >
          {active.kind === 'browser' ? <BrowserPanel taskId={active.taskId} pageId={active.pageId} state={browserState} /> : active.kind === 'artifact' ? (
            <ArtifactPanel artifact={active.preview} onOpen={() => onOpen(active)} />
          ) : (
            <ProjectFilePanel file={active.preview} onOpen={() => onOpen(active)} />
          )}
          {active.kind !== 'browser' && (
            <PreviewRevisionActions
              name={active.kind === 'project-file' ? active.preview.relativePath : active.preview.name}
              localFile={active}
              previous={active.previous}
              onRequestRevision={onRequestRevision}
            />
          )}
        </section>
      </div>
    </aside>
  )
}
