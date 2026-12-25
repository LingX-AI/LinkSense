import { useDeferredValue, useId, useMemo } from 'react'
import { PREVIEW_PANE_CLASS, PREVIEW_TOPBAR_CLASS, WORKBENCH_DOC_ACTIONS_CLASS, WORKBENCH_DOC_NAME_CLASS, WORKBENCH_DOC_TOOLBAR_CLASS, WORKBENCH_OPEN_CLASS, WORKBENCH_PANELS_CLASS, WORKBENCH_PANEL_CLASS } from './workbenchClasses'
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
import { ErrorBoundary } from './ErrorBoundary'
import { Button, IconButton } from '@/components/ui/button'
import { motion } from 'motion/react'
import { motionTransition } from '@/lib/motion'

interface Props {
  hidden?: boolean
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
  hidden = false,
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

  const tabCrash = (reset: () => void) => (
    <div className="workbench-crash flex flex-col items-start gap-2.5 p-6 text-muted [&_strong]:text-ink" role="alert">
      <strong>{t('renderError.panelTitle')}</strong>
      <p>{t('renderError.panelDescription')}</p>
      <Button type="button" onClick={reset}>{t('renderError.closePanel')}</Button>
    </div>
  )

  return (
    <aside className={`workbench-panel ${PREVIEW_PANE_CLASS}${active.kind === 'changes' ? ' change-workbench' : ''}`}
      hidden={hidden}
      aria-label={t('workbench.panelLabel.file')} onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented && onHide) {
          event.preventDefault()
          onHide()
        }
      }}>
      <header className={`workbench-header ${PREVIEW_TOPBAR_CLASS}`}>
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
        {onHide && <IconButton size="small" type="button" aria-label={t('workbench.hidePanel')} onClick={onHide}><XIcon size={16} /></IconButton>}
      </header>
      {document && <motion.div className={WORKBENCH_DOC_TOOLBAR_CLASS} initial={{ opacity: 0, y: -2 }} animate={{ opacity: 1, y: 0 }} transition={motionTransition.fast}>
        <div className={WORKBENCH_DOC_NAME_CLASS}>
          <PreviewFileIcon name={document.preview.name} size={17} />
          <strong className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-ink text-[13px] font-medium">{document.preview.name}</strong>
          <span className="flex-none max-w-[42%] min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-muted text-xs tabular-nums">{metadata}</span>
        </div>
        <div className={WORKBENCH_DOC_ACTIONS_CLASS}>
          {active.kind === 'artifact' && active.preview.sourceUrl && (
            <IconButton bare type="button" className={WORKBENCH_OPEN_CLASS} aria-label={t('workbench.published')} onClick={() => onOpenPublished(active)}>
              <GlobeIcon size={15} />
              <span>{t('workbench.published')}</span>
            </IconButton>
          )}
          <IconButton size="small" type="button" onClick={() => onReveal(document)} aria-label={t('workbench.revealInFolder')}>
            <FolderOpenIcon size={16} />
          </IconButton>
          <IconButton bare type="button" className={WORKBENCH_OPEN_CLASS} aria-label={t('workbench.open')} onClick={() => onOpen(document)}>
            <ExternalLinkIcon size={15} />
            <span>{t('workbench.open')}</span>
          </IconButton>
        </div>
      </motion.div>}
      <div className={WORKBENCH_PANELS_CLASS}>
        {tabs.map((tab, index) => {
          const selected = tab.key === active.key
          // The browser is a single global guest view: only keep it mounted
          // while its tab is selected. Other tabs stay mounted when hidden so
          // scroll position, review drafts and side-chat turns survive switches.
          if (tab.kind === 'browser') {
            if (!selected) return null
            return (
              <motion.section
                key={tab.key}
                className={`${WORKBENCH_PANEL_CLASS} browser-tabpanel`}
                role="tabpanel"
                id={`${id}-panel`}
                aria-labelledby={`${id}-tab-${index}`}
                initial={false}
                animate={{ opacity: 1 }}
                transition={motionTransition.fast}
              >
                <ErrorBoundary
                  resetKeys={[tab]}
                  onReset={() => onClose(tab.key)}
                  fallback={(_error, reset) => tabCrash(reset)}
                >
                  <BrowserPanel />
                </ErrorBoundary>
              </motion.section>
            )
          }
          return (
            <motion.section
              key={tab.key}
              className={WORKBENCH_PANEL_CLASS}
              role="tabpanel"
              hidden={!selected}
              id={selected ? `${id}-panel` : undefined}
              aria-labelledby={`${id}-tab-${index}`}
              tabIndex={selected && tab.kind !== 'side-chat' ? 0 : undefined}
              initial={false}
              animate={{ opacity: selected ? 1 : 0 }}
              transition={motionTransition.fast}
            >
              <ErrorBoundary
                resetKeys={[tab]}
                onReset={() => onClose(tab.key)}
                fallback={(_error, reset) => tabCrash(reset)}
              >
                {tab.kind === 'side-chat' ? (
                  <SideChatPanel tab target={tab.target} hidden={!selected}
                    onBringToMain={onBringToMain} onSendToMain={onSendToMain}
                    commands={commands} onCommand={onCommand} onClose={() => onClose(tab.key)} />
                ) : tab.kind === 'changes' ? (
                  <ChangesTab tab={tab} messages={messages} projectPath={projectPath}
                    onOpenChangedFile={onOpenChangedFile} onRequestRevision={onRequestRevision} />
                ) : tab.kind === 'artifact' ? (
                  <>
                    <ArtifactPanel artifact={tab.preview} onOpen={() => onOpen(tab)} />
                    <PreviewRevisionActions
                      name={tab.preview.name}
                      localFile={tab}
                      previous={tab.previous}
                      onRequestRevision={onRequestRevision}
                    />
                  </>
                ) : (
                  <>
                    <ProjectFilePanel file={tab.preview} onOpen={() => onOpen(tab)} />
                    <PreviewRevisionActions
                      name={tab.preview.relativePath}
                      localFile={tab}
                      previous={tab.previous}
                      onRequestRevision={onRequestRevision}
                    />
                  </>
                )}
              </ErrorBoundary>
            </motion.section>
          )
        })}
      </div>
    </aside>
  )
}
