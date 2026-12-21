import { useDeferredValue, useId, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { ArtifactPanel } from './ArtifactPanel'
import { ExternalLinkIcon, FolderOpenIcon, GlobeIcon, XIcon } from 'lucide-react'
import { ProjectFilePanel } from './ProjectFilePanel'
import { PreviewFileIcon, PreviewTabs } from './PreviewTabs'
import { PreviewRevisionActions } from './PreviewRevisionActions'
import type { ChangeWorkbenchTab, LocalWorkbenchTab, WorkbenchTab } from './workbenchTabs'
import { cloudFileSize } from './cloudAttachments'
import { ChangeReviewContent } from './ChangeReview'
import { SideChatPanel } from './SideChatPanel'
import { BrowserPanel } from './BrowserWorkspace'
import type { AvailableCommand, Message } from '../../shared/protocol'
import type { DesktopCommand } from './commandPresentation'
import { sessionReview } from './sessionReviewData'

interface Props {
  onHide?: () => void
  tabs: LocalWorkbenchTab[]
  active: LocalWorkbenchTab
  messages: Message[]
  projectPath?: string | null
  onOpenChangedFile?: (path: string) => void
  onSelect: (key: string) => void
  onClose: (key: string) => void
  onOpen: (tab: WorkbenchTab) => void
  onReveal: (tab: WorkbenchTab) => void
  onOpenPublished: (tab: WorkbenchTab) => void
  onRequestRevision?: (request: string) => void
  onBringToMain?: (text: string) => void
  onSendToMain?: (text: string) => Promise<boolean>
  commands?: AvailableCommand[]
  onCommand?: (command: DesktopCommand, argument: string) => boolean
}

function ChangesTab({ tab, messages, projectPath, onOpenChangedFile, onRequestRevision }: Pick<Props,
  'messages' | 'projectPath' | 'onOpenChangedFile' | 'onRequestRevision'> & { tab: ChangeWorkbenchTab }) {
  const { t } = useTranslation()
  const current = useDeferredValue(messages)
  const { changes, openable } = useMemo(() => {
    const rows = tab.messageId ? current.filter(row => row.id === tab.messageId) : current
    const review = sessionReview(rows, tab.taskId, 'local')
    return { changes: review.changes, openable: new Set(review.files.flatMap(file => file.kind === 'file' ? [file.path] : [])) }
  }, [current, tab.messageId, tab.taskId])
  return changes.length ? <ChangeReviewContent files={changes} openable={openable} project={projectPath}
    initialPath={tab.path} key={tab.revision} reviewScope={`local:${tab.taskId}`}
    onOpenFile={onOpenChangedFile} onAddReview={onRequestRevision} />
    : <p className="preview-empty">{t('changeReview.unavailable')}</p>
}

export function WorkbenchPanel({
  tabs,
  active,
  messages,
  projectPath,
  onOpenChangedFile,
  onSelect,
  onClose,
  onOpen,
  onReveal,
  onOpenPublished,
  onRequestRevision,
  onBringToMain,
  onSendToMain,
  commands,
  onCommand,
  onHide,
}: Props) {
  const { t } = useTranslation()
  const id = useId()
  const document = active.kind === 'artifact' || active.kind === 'project-file' ? active : null
  const size = document ? cloudFileSize(document.preview.size) : null
  const metadata = active.kind === 'artifact' && active.preview.version ? `${size} · v${active.preview.version}` : size

  return (
    <aside className={`workbench-panel preview-pane${active.kind === 'changes' ? ' change-workbench' : ''}`}
      aria-label={t('workbench.panelLabel.file')} onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented && onHide) {
          event.preventDefault()
          onHide()
        }
      }}>
      <header className="workbench-header preview-topbar">
        <PreviewTabs
          id={id}
          label={t('workbench.tabsAria')}
          tabs={tabs.map(tab => ({
            key: tab.key,
            label: tab.label,
            ...(tab.kind === 'changes' || tab.kind === 'side-chat' || tab.kind === 'browser'
              ? { kind: tab.kind } : { title: tab.preview.path }),
          }))}
          activeKey={active.key}
          onSelect={onSelect}
          onClose={onClose}
        />
        {onHide && <button type="button" className="icon-btn small" aria-label={t('workbench.hidePanel')} title={t('workbench.hidePanel')} onClick={onHide}><XIcon size={16} /></button>}
      </header>
      {document && <div className="preview-document-toolbar">
        <div className="preview-document-name" title={document.preview.path}>
          <PreviewFileIcon name={document.preview.name} size={17} />
          <strong>{document.preview.name}</strong>
          <span>{metadata}</span>
        </div>
        <div className="preview-document-actions">
          {active.kind === 'artifact' && active.preview.sourceUrl && (
            <button type="button" className="workbench-open" title={t('workbench.published')} aria-label={t('workbench.published')} onClick={() => onOpenPublished(active)}>
              <GlobeIcon size={15} />
              <span>{t('workbench.published')}</span>
            </button>
          )}
          <button type="button" className="icon-btn small" onClick={() => onReveal(document)} aria-label={t('workbench.revealInFolder')} title={t('workbench.revealInFolder')}>
            <FolderOpenIcon size={16} />
          </button>
          <button type="button" className="workbench-open" title={t('workbench.open')} aria-label={t('workbench.open')} onClick={() => onOpen(document)}>
            <ExternalLinkIcon size={15} />
            <span>{t('workbench.open')}</span>
          </button>
        </div>
      </div>}
      <div className="workbench-tabpanels">
        {active.kind !== 'side-chat' && <section
          className={`workbench-tabpanel${active.kind === 'browser' ? ' browser-tabpanel' : ''}`}
          role="tabpanel"
          id={`${id}-panel`}
          aria-labelledby={`${id}-tab-${tabs.findIndex(tab => tab.key === active.key)}`}
          key={active.key}
          tabIndex={active.kind === 'browser' ? undefined : 0}
        >
          {active.kind === 'browser' ? (
            <BrowserPanel />
          ) : active.kind === 'changes' ? (
            <ChangesTab tab={active} messages={messages} projectPath={projectPath}
              onOpenChangedFile={onOpenChangedFile} onRequestRevision={onRequestRevision} />
          ) : active.kind === 'artifact' ? (
            <ArtifactPanel artifact={active.preview} onOpen={() => onOpen(active)} />
          ) : (
            <ProjectFilePanel file={active.preview} onOpen={() => onOpen(active)} />
          )}
          {active.kind !== 'changes' && active.kind !== 'browser' && <PreviewRevisionActions
            name={active.kind === 'project-file' ? active.preview.relativePath : active.preview.name}
            localFile={active}
            previous={active.previous}
            onRequestRevision={onRequestRevision}
          />}
        </section>}
        {tabs.map((tab, index) => tab.kind === 'side-chat' && (
          <section key={tab.key} className="workbench-tabpanel" role="tabpanel" hidden={tab.key !== active.key}
            id={tab.key === active.key ? `${id}-panel` : undefined} aria-labelledby={`${id}-tab-${index}`}>
            <SideChatPanel tab target={tab.target} onBringToMain={onBringToMain} onSendToMain={onSendToMain}
              commands={commands} onCommand={onCommand} onClose={() => onClose(tab.key)} />
          </section>
        ))}
      </div>
    </aside>
  )
}
