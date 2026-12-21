import { useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Popover } from '@base-ui/react/popover'
import { Check, ChevronRight, CircleAlert, CircleDashed, CirclePause, Download, FileCode2, List, SquareTerminal, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AgentEvent, Message } from '../../shared/protocol'
import { devServerStatusKey, type DevServerPartData } from '../../shared/dev-server'
import { devServerText } from './devServerPresentation'
import type { ExecutionLocation } from './taskStart'
import { sessionReview, type ReviewFile } from './sessionReviewData'
import { ChangeCounts, ChangedFileButton, ChangeReviewDialog } from './ChangeReview'
import type { ChangedFile } from './fileChanges'
import { ProjectDirectory } from './ProjectDirectory'
import { sessionMarkdown, sessionMarkdownFileName } from './sessionMarkdown'
import { sessionUsage, type SessionTokenTotals } from './sessionUsage'
import { formatWorkDuration } from './messagePresentation'

interface Props {
  host: HTMLDivElement | null
  previewOpen?: boolean
  source: ExecutionLocation
  taskId: string
  title?: string | null
  projectPath?: string | null
  projectName?: string | null
  agentName?: string | null
  modelName?: string | null
  messages: Message[]
  backgroundEvents?: readonly AgentEvent[]
  onOpen: (file: ReviewFile) => void
  onOpenChanges?: (path?: string, trigger?: HTMLButtonElement) => void
  onAddReview?: (request: string) => void
  onStopDevServer?: (id: string) => void
  reviewScope?: string
  tokenUsage?: SessionTokenTotals
}

const statusIcons = { completed: Check, failed: CircleAlert, running: CircleDashed, interrupted: CirclePause, stopped: CirclePause }
const emptyBackgroundEvents: readonly AgentEvent[] = []

type DiffSelection = { files: ChangedFile[]; path?: string; openable: ReadonlySet<string> }
const sections = ['environment', 'usage', 'outputs', 'changes', 'devServers', 'activity'] as const
type ReviewSectionId = typeof sections[number]
type ReviewLayout = { dockOpen: boolean; folded: ReviewSectionId[] }

function readReviewLayout(key: string): ReviewLayout {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (value && typeof value === 'object' && 'folded' in value && Array.isArray(value.folded)) {
      const folded: unknown[] = value.folded
      return { dockOpen: 'dockOpen' in value && value.dockOpen === true, folded: sections.filter(id => folded.includes(id)) }
    }
  } catch { /* The panel can be used with storage disabled. */ }
  return { dockOpen: false, folded: [] }
}

function ReviewSection({ label, open, onToggle, summary, children }: {
  label: string
  open: boolean
  onToggle: () => void
  summary?: ReactNode
  children: ReactNode
}) {
  const id = useId()
  return (
    <section className="session-review-section">
      <h3>
        <button type="button" className="session-review-heading" aria-expanded={open}
          aria-controls={open ? id : undefined} onClick={onToggle}>
          <ChevronRight size={13} aria-hidden="true" />
          <span>{label}</span>
          {summary != null && <span className="session-review-summary">{summary}</span>}
        </button>
      </h3>
      {open && <div id={id}>{children}</div>}
    </section>
  )
}

function SessionEnvironment({ source, projectPath, projectName, agentName, modelName }: Props) {
  const { t } = useTranslation()
  const rows = [
    { label: t('mode.label'), value: t(`mode.${source}`) },
    { label: t('sessionDetails.project'), value: projectName ?? projectPath, title: projectPath },
    { label: t('sessionDetails.agent'), value: agentName },
    { label: t('chat.model.label'), value: modelName },
  ]
  return (
    <dl className="session-environment">
      {rows.map(({ label, value, title }) => value && (
        <div key={label}>
          <dt>{label}</dt>
          <dd><bdi title={title ?? value}>{value}</bdi></dd>
        </div>
      ))}
    </dl>
  )
}

function ReviewBody({ onDiff, folded, onToggle, ...props }: Props & {
  onDiff: (selection: DiffSelection, trigger?: HTMLButtonElement) => void
  folded: ReviewSectionId[]
  onToggle: (section: ReviewSectionId) => void
}) {
  const { messages, source, taskId, projectPath, onOpen, backgroundEvents, onStopDevServer, tokenUsage } = props
  const { t, i18n } = useTranslation()
  const current = useDeferredValue(messages)
  const currentBackgroundEvents = useDeferredValue(backgroundEvents ?? emptyBackgroundEvents)
  const usage = useMemo(() => sessionUsage(current, tokenUsage), [current, tokenUsage])
  const { files, tools, changes, devServers, openable } = useMemo(() => {
  const formats = useMemo(() => ({
    compact: new Intl.NumberFormat(i18n.language, { notation: 'compact', maximumFractionDigits: 1 }),
    exact: new Intl.NumberFormat(i18n.language),
    decimal: new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 }),
    percent: new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 }),
    rate: new Intl.NumberFormat(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
  }), [i18n.language])
  const totalTokens = usage.inputTokens === null && usage.outputTokens === null
    ? null
    : (usage.inputTokens ?? 0n) + (usage.outputTokens ?? 0n)
  const outputSpeed = usage.durationMs && usage.durationMs > 0 && usage.outputTokens && usage.outputTokens > 0n
    ? Number(usage.outputTokens) * 1000 / usage.durationMs
    : null
  const cacheHitRate = usage.cachedInputTokens !== null && usage.inputTokens !== null && usage.inputTokens > 0n
    ? Number(usage.cachedInputTokens) * 100 / Number(usage.inputTokens)
    : null
  const hasUsage = usage.durationMs !== null || totalTokens !== null || usage.requests > 0
    const result = sessionReview(current, taskId, source, currentBackgroundEvents)
    return {
      ...result,
      openable: new Set(result.files.flatMap(file => file.kind === 'file' ? [file.path] : [])),
    }
  }, [current, taskId, source, currentBackgroundEvents])
  const [fileLimit, setFileLimit] = useState(24)
  const [changeLimit, setChangeLimit] = useState(24)
  const [toolLimit, setToolLimit] = useState(12)
  const section = (id: ReviewSectionId) => ({ open: !folded.includes(id), onToggle: () => onToggle(id) })
  return (
    <div className="session-review-scroll">
      <ReviewSection label={t('sessionDetails.environment')} {...section('environment')}>
        <SessionEnvironment {...props} />
      </ReviewSection>
      {hasUsage && (
        <ReviewSection label={t('sessionDetails.usage')} {...section('usage')}>
          <dl className="session-environment">
            {totalTokens !== null && (
              <div className="session-usage-item">
                <dt>{t('sessionDetails.tokens')}</dt>
                <dd title={formats.exact.format(totalTokens)}>{formats.compact.format(totalTokens)}</dd>
                {usage.inputTokens !== null && (
                  <dd className="session-usage-detail">
                    {usage.cachedInputTokens !== null
                      ? t('sessionDetails.tokensInOutCache', {
                          input: formats.compact.format(usage.uncachedInputTokens ?? 0n),
                          output: formats.compact.format(usage.outputTokens ?? 0n),
                          cache: formats.compact.format(usage.cachedInputTokens + (usage.cacheWriteTokens ?? 0n)),
                        })
                      : t('sessionDetails.tokensInOut', {
                          input: formats.compact.format(usage.inputTokens),
                          output: formats.compact.format(usage.outputTokens ?? 0n),
                        })}
                  </dd>
                )}
              </div>
            )}
            {usage.requests > 0 && (
              <div className="session-usage-item">
                <dt>{t('sessionDetails.requests')}</dt>
                <dd title={formats.exact.format(usage.requests)}>{formats.compact.format(usage.requests)}</dd>
                <dd className="session-usage-detail">
                  {[
                    usage.failed > 0 ? t('sessionDetails.requestsFailed', { count: usage.failed }) : null,
                    t('sessionDetails.requestsSucceeded', { rate: formats.rate.format(usage.succeeded * 100 / usage.requests) }),
                    usage.cancelled > 0 ? t('sessionDetails.requestsCancelled', { count: usage.cancelled }) : null,
                  ].filter(Boolean).join(' · ')}
                </dd>
              </div>
            )}
            {cacheHitRate !== null && (
              <div>
                <dt>{t('sessionDetails.cacheHitRate')}</dt>
                <dd>{formats.percent.format(cacheHitRate)}%</dd>
              </div>
            )}
            {outputSpeed !== null && (
              <div className="session-usage-item">
                <dt>{t('sessionDetails.outputSpeed')}</dt>
                <dd>{t('sessionDetails.outputSpeedValue', { value: formats.decimal.format(outputSpeed) })}</dd>
                <dd className="session-usage-detail">{t('sessionDetails.timedReplies', { count: usage.timedReplies })}</dd>
              </div>
            )}
            {usage.durationMs !== null && (
              <div>
                <dt>{t('sessionDetails.responseTime')}</dt>
                <dd>{formatWorkDuration(usage.durationMs, t)}</dd>
              </div>
            )}
          </dl>
        </ReviewSection>
      )}
      {files.length > 0 && <ReviewSection label={t('sessionDetails.outputs')} summary={files.length} {...section('outputs')}>
        {files.slice(0, fileLimit).map(file => (
          <button key={file.key} type="button" className="session-entry" onClick={() => onOpen(file)}
            title={file.kind === 'file' ? file.path : file.name}>
            <FileCode2 size={15} /><bdi>{file.name}</bdi>
            {file.kind === 'file' && file.name !== file.path && <small dir="auto">{file.path}</small>}
          </button>
        ))}
        {fileLimit < files.length && <button type="button" className="session-more" onClick={() => setFileLimit(n => n + 24)}>{t('workspace.more')}</button>}
      </ReviewSection>}
      {changes.length > 0 && <ReviewSection label={t('sessionDetails.changes')} summary={changes.length} {...section('changes')}>
        <button type="button" className="session-entry session-change-summary" title={t('changeReview.openReview')}
          onClick={event => onDiff({ files: changes, openable }, event.currentTarget)}>
          <bdi>{t('changeReview.title')}</bdi>
          <ChangeCounts files={changes} showPartial />
        </button>
        <div className="session-change-list">
          {changes.slice(0, changeLimit).map(file => (
            <ChangedFileButton key={file.path} file={file} project={projectPath}
              onClick={trigger => onDiff({ files: changes, path: file.path, openable }, trigger)} />
          ))}
        </div>
        {changeLimit < changes.length && <button type="button" className="session-more" onClick={() => setChangeLimit(n => n + 24)}>{t('workspace.more')}</button>}
      </ReviewSection>}
      {devServers.length > 0 && <ReviewSection label={t('sessionDetails.devServers')} summary={devServers.length} {...section('devServers')}>
        {devServers.map(server => <DevelopmentServerEntry key={server.id} server={server} onStop={onStopDevServer} />)}
      </ReviewSection>}
      {tools.length > 0 && <ReviewSection label={t('workspace.activity')} summary={tools.length} {...section('activity')}>
        {tools.slice(0, toolLimit).map(tool => {
          const Icon = statusIcons[tool.status]
          return (
            <div key={tool.key} className={`session-entry state-${tool.status}`}>
              <Icon size={14} aria-label={t(`workspace.${tool.status}`)} role="img" />
              <bdi title={tool.title}>{tool.title || t('workspace.activity')}</bdi>
            </div>
          )
        })}
        {toolLimit < tools.length && <button type="button" className="session-more" onClick={() => setToolLimit(n => n + 24)}>{t('workspace.more')}</button>}
      </ReviewSection>}
    </div>
  )
}

function DevelopmentServerEntry({ server, onStop }: { server: DevServerPartData; onStop?: (id: string) => void }) {
  const { t } = useTranslation()
  const [stopping, setStopping] = useState(false)
  const Icon = statusIcons[server.status]
  return <div className={`session-entry state-${server.status} session-dev-server-entry`}>
    <SquareTerminal size={14} aria-hidden="true" />
    <bdi title={server.command}>{server.title}</bdi>
    <small>{devServerText(t, devServerStatusKey(server.status), server.status === 'running' ? 'Running' : server.status === 'failed' ? 'Failed' : 'Stopped')}</small>
    {server.status === 'running' && onStop && <button type="button" className="session-dev-server-stop"
      disabled={stopping} onClick={() => { if (stopping) return; setStopping(true); onStop(server.id) }}>
      {devServerText(t, 'stop', 'Stop server')}
    </button>}
    <Icon size={13} aria-hidden="true" />
  </div>
}

export function SessionReview(props: Props) {
  const { t, i18n } = useTranslation()
  const { host, taskId, source, projectPath, previewOpen, onOpenChanges } = props
  const project = source === 'local' ? projectPath : null
  const [browse, setBrowse] = useState(false)
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set())
  const [open, setOpen] = useState(false)
  const [wide, setWide] = useState(false)
  const layoutKey = `linksense:session-details:${source}:${taskId}`
  const [layout, setLayout] = useState(() => readReviewLayout(layoutKey))
  const { dockOpen, folded } = layout
  const [diff, setDiff] = useState<DiffSelection | null>(null)
  const [exportState, setExportState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const exportTimer = useRef<number | null>(null)
  const composing = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const label = t('workspace.reviewTitle')
  const dock = host && wide
  useEffect(() => () => {
    if (exportTimer.current !== null) window.clearTimeout(exportTimer.current)
  }, [])
  const resetExportLater = () => {
    if (exportTimer.current !== null) window.clearTimeout(exportTimer.current)
    exportTimer.current = window.setTimeout(() => setExportState('idle'), 1800)
  }
  const exportMarkdown = async () => {
    if (exportState === 'saving') return
    setExportState('saving')
    try {
      const markdown = sessionMarkdown(
        props.messages,
        {
          title: props.title,
          source,
          taskId,
          project: props.projectName ?? props.projectPath,
          agent: props.agentName,
          model: props.modelName,
          exportedAt: new Date().toISOString(),
        },
        t,
        i18n.language,
      )
      const saved = await window.linksense.saveMarkdown(
        markdown,
        sessionMarkdownFileName(props.title?.trim() || t('sessionExport.untitled')),
      )
      setExportState(saved ? 'saved' : 'idle')
      if (saved) resetExportLater()
    } catch {
      setExportState('error')
      resetExportLater()
    }
  }
  const exportLabel = exportState === 'saved'
    ? t('sessionExport.saved')
    : exportState === 'error'
      ? t('sessionExport.saveError')
      : exportState === 'saving'
        ? t('sessionExport.exporting')
        : t('sessionExport.exportMarkdown')
  // The available space depends on the resizable sidebar, not just the window.
  useLayoutEffect(() => {
    if (!host) return
    const measure = () => {
      const docked = host.clientWidth >= (previewOpen ? 1180 : 800)
      setWide(docked)
      if (docked) setOpen(false)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    return () => observer.disconnect()
  }, [host, previewOpen])

  function updateLayout(next: ReviewLayout) {
    setLayout(next)
    try { sessionStorage.setItem(layoutKey, JSON.stringify(next)) } catch { /* Keep the layout in memory. */ }
  }

  function close() {
    if (dock) {
      updateLayout({ ...layout, dockOpen: false })
      trigger.current?.focus({ preventScroll: true })
    } else setOpen(false)
  }

  function body() {
    const onOpen = (file: ReviewFile) => {
      if (!dock) setOpen(false)
      props.onOpen(file)
    }
    return <>
      <header>
        {project ? (
          <div className="inspector-tabs" role="group" aria-label={label}>
            <button type="button" aria-pressed={!browse} onClick={() => setBrowse(false)}>{t('workspace.reviewTab')}</button>
            <button type="button" aria-pressed={browse} onClick={() => setBrowse(true)}>{t('workspace.projectFiles')}</button>
          </div>
        ) : <h2>{label}</h2>}
        <div className="session-review-actions">
          <button type="button" className="icon-btn small session-review-export"
            disabled={exportState === 'saving'} aria-busy={exportState === 'saving' || undefined}
            aria-label={exportLabel} title={exportLabel} onClick={() => void exportMarkdown()}>
            {exportState === 'saved'
              ? <Check size={15} aria-hidden="true" />
              : exportState === 'error'
                ? <CircleAlert size={15} aria-hidden="true" />
                : <Download size={15} aria-hidden="true" />}
          </button>
          <span className="sr-only" role="status" aria-live="polite">
            {exportState === 'saved' ? t('sessionExport.saved') : exportState === 'error' ? t('sessionExport.saveError') : ''}
          </span>
          <button type="button" className="icon-btn small" onClick={close} aria-label={t('workbench.hidePanel')}><X size={15} /></button>
        </div>
      </header>
      {project && browse ? (
        <ProjectDirectory taskId={taskId} root={project} expanded={expandedFolders}
          onToggle={(path, open) => setExpandedFolders(current => {
            const next = new Set(current)
            if (open) next.add(path)
            else next.delete(path)
            return next
          })}
          onOpen={(path, name) => onOpen({ kind: 'file', key: 'file:' + path, name, path })} />
      ) : (
        <ReviewBody {...props} onOpen={onOpen} folded={folded} onToggle={id => updateLayout({
          ...layout, folded: folded.includes(id) ? folded.filter(value => value !== id) : [...folded, id],
        })} onDiff={(selection, trigger) => {
          if (!dock) {
            composing.current = true
            setOpen(false)
          }
          if (onOpenChanges) onOpenChanges(selection.path, trigger)
          else setDiff(selection)
        }} />
      )}
    </>
  }

  return (
    <>
      {dock && host ? (
        <>
          <button ref={trigger} type="button" className="icon-btn session-review-toggle"
            aria-label={label} title={label} aria-expanded={dockOpen} aria-controls={dockOpen ? panelId : undefined}
            aria-keyshortcuts="Meta+Shift+D Control+Shift+D" onClick={() => updateLayout({ ...layout, dockOpen: !dockOpen })}>
            <List size={17} aria-hidden="true" />
          </button>
          {dockOpen && createPortal(
            <aside id={panelId} className="session-review docked-review" aria-label={label}
              onKeyDown={event => {
                if (event.key !== 'Escape' || event.defaultPrevented) return
                event.preventDefault()
                close()
              }}>
              {body()}
            </aside>, host)}
        </>
      ) : (
        <Popover.Root open={open} onOpenChange={next => {
          if (next) composing.current = false
          setOpen(next)
        }}>
          <Popover.Trigger ref={trigger} className="icon-btn session-review-toggle" title={label} aria-label={label}
            aria-keyshortcuts="Meta+Shift+D Control+Shift+D">
            <List size={17} aria-hidden="true" />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner className="menu-position" side="bottom" align="end" sideOffset={6} collisionPadding={12}>
              <Popover.Popup className="popover session-review" data-browser-occluder=""
                aria-label={label} finalFocus={() => !composing.current}>
                {open && body()}
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      )}
      {diff && <ChangeReviewDialog files={diff.files} initialPath={diff.path} openable={diff.openable} project={project}
        reviewScope={props.reviewScope ?? `${source}:${taskId}`}
        onOpenFile={path => props.onOpen({ kind: 'file', key: 'file:' + path, name: path, path })}
        onAddReview={props.onAddReview}
        onClose={returnFocus => {
          setDiff(null)
          if (returnFocus && !dock) trigger.current?.focus({ preventScroll: true })
        }} />}
    </>
  )
}
