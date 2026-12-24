import { useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ChevronLeft, ChevronRight, ExternalLink, FileCode2, List, Square, SquareTerminal, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AgentEvent, Message } from '../../shared/protocol'
import { devServerStatusKey, type DevServerPartData } from '../../shared/dev-server'
import { devServerText, useDevServerStop, type StopDevServer } from './devServerPresentation'
import type { ExecutionLocation } from './taskStart'
import { sessionReview, type ReviewFile } from './sessionReviewData'
import { ChangeCounts, ChangedFileButton, ChangeReviewDialog } from './ChangeReview'
import type { ChangedFile } from './fileChanges'
import { ProjectDirectory } from './ProjectDirectory'
import { sessionUsage, type SessionCloudTurns, type SessionTokenTotals } from './sessionUsage'
import { formatWorkDuration } from './messagePresentation'
import { Button, IconButton } from '@/components/ui/button'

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
  onStopDevServer?: StopDevServer
  onOpenUrl?: (url: string) => Promise<void> | void
  reviewScope?: string
  tokenUsage?: SessionTokenTotals
  cloudTurns?: SessionCloudTurns
}

const emptyBackgroundEvents: readonly AgentEvent[] = []

type DiffSelection = { files: ChangedFile[]; path?: string; openable: ReadonlySet<string> }
const sections = ['environment', 'usage', 'outputs', 'changes', 'devServers'] as const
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
        <Button bare type="button" className="session-review-heading" aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle}>
          <span>{label}</span>
          {summary != null && <span className="session-review-summary">{summary}</span>}
          <ChevronRight size={13} aria-hidden="true" />
        </Button>
      </h3>
      {open && <div id={id}>{children}</div>}
    </section>
  )
}

function SessionEnvironment({ source, projectPath, projectName, agentName, modelName }: Props) {
  const { t } = useTranslation()
  const rows = [
    { label: t('mode.label'), value: t(`mode.${source}`) },
    { label: t('sessionDetails.project'), value: projectName ?? projectPath },
    { label: t('sessionDetails.agent'), value: agentName },
    { label: t('chat.model.label'), value: modelName },
  ]
  return (
    <dl className="session-environment">
      {rows.map(({ label, value }) => value && (
        <div key={label}>
          <dt>{label}</dt>
          <dd><bdi>{value}</bdi></dd>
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
  const { messages, source, taskId, projectPath, onOpen, backgroundEvents, onStopDevServer, onOpenUrl, tokenUsage, cloudTurns } = props
  const { t, i18n } = useTranslation()
  const current = useDeferredValue(messages)
  const currentBackgroundEvents = useDeferredValue(backgroundEvents ?? emptyBackgroundEvents)
  const usage = useMemo(() => sessionUsage(current, tokenUsage, cloudTurns), [current, tokenUsage, cloudTurns])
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
  const cacheHitRate = usage.cachedInputTokens !== null && usage.inputTokens !== null && usage.inputTokens > 0n
    ? Number(usage.cachedInputTokens) * 100 / Number(usage.inputTokens)
    : null
  const hasUsage = usage.durationMs !== null || totalTokens !== null || usage.requests > 0
  const { files, changes, devServers, openable } = useMemo(() => {
    const result = sessionReview(current, taskId, source, currentBackgroundEvents)
    return {
      ...result,
      openable: new Set(result.files.flatMap(file => file.kind === 'file' ? [file.path] : [])),
    }
  }, [current, taskId, source, currentBackgroundEvents])
  const [fileLimit, setFileLimit] = useState(24)
  const [changeLimit, setChangeLimit] = useState(24)
  const [serverDetailId, setServerDetailId] = useState<string | null>(null)
  const runningServers = devServers.filter(server => server.status === 'running')
  const detailServer = serverDetailId ? devServers.find(server => server.id === serverDetailId) ?? null : null
  const section = (id: ReviewSectionId) => ({ open: !folded.includes(id), onToggle: () => onToggle(id) })
  return (
    <div className="session-review-scroll scroll-fade-y">
      {detailServer ? (
        <DevelopmentServerDetail server={detailServer} onBack={() => setServerDetailId(null)}
          onStop={onStopDevServer} onOpenUrl={onOpenUrl} />
      ) : <>
      <ReviewSection label={t('sessionDetails.environment')} {...section('environment')}>
        <SessionEnvironment {...props} />
      </ReviewSection>
      {hasUsage && (
        <ReviewSection label={t('sessionDetails.usage')} {...section('usage')}>
          <dl className="session-environment">
            {totalTokens !== null && (
              <div className="session-usage-item">
                <dt>{t('sessionDetails.tokens')}</dt>
                <dd>{formats.compact.format(totalTokens)}</dd>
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
                <dd>{formats.compact.format(usage.requests)}</dd>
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
            {usage.outputSpeed !== null && (
              <div className="session-usage-item">
                <dt>{t('sessionDetails.outputSpeed')}</dt>
                <dd>{t('sessionDetails.outputSpeedValue', { value: formats.decimal.format(usage.outputSpeed) })}</dd>
                <dd className="session-usage-detail">
                  {t(source === 'cloud' ? 'sessionDetails.timedTurns' : 'sessionDetails.timedReplies', { count: usage.timedReplies })}
                </dd>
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
          <Button bare key={file.key} type="button" className="session-entry" onClick={() => onOpen(file)}>
            <FileCode2 size={15} /><bdi>{file.name}</bdi>
            {file.kind === 'file' && file.name !== file.path && <small dir="auto">{file.path}</small>}
          </Button>
        ))}
        {fileLimit < files.length && <Button bare type="button" className="session-more" onClick={() => setFileLimit(n => n + 24)}>{t('workspace.more')}</Button>}
      </ReviewSection>}
      {changes.length > 0 && <ReviewSection label={t('sessionDetails.changes')} summary={changes.length} {...section('changes')}>
        <IconButton bare type="button" className="session-entry session-change-summary"
          onClick={event => onDiff({ files: changes, openable }, event.currentTarget)}>
          <bdi>{t('changeReview.title')}</bdi>
          <ChangeCounts files={changes} showPartial />
        </IconButton>
        <div className="session-change-list">
          {changes.slice(0, changeLimit).map(file => (
            <ChangedFileButton key={file.path} file={file} project={projectPath}
              onClick={trigger => onDiff({ files: changes, path: file.path, openable }, trigger)} />
          ))}
        </div>
        {changeLimit < changes.length && <Button bare type="button" className="session-more" onClick={() => setChangeLimit(n => n + 24)}>{t('workspace.more')}</Button>}
      </ReviewSection>}
      {runningServers.length > 0 && <ReviewSection label={t('sessionDetails.devServers')} summary={runningServers.length} {...section('devServers')}>
        {runningServers.map(server => <DevelopmentServerEntry key={server.id} server={server} onStop={onStopDevServer}
          onOpen={() => setServerDetailId(server.id)} />)}
      </ReviewSection>}
      </>
      }
    </div>
  )
}

function serverStatusLabel(server: DevServerPartData, t: ReturnType<typeof useTranslation>['t']): string {
  return devServerText(t, devServerStatusKey(server.status), server.status === 'running' ? 'Running' : server.status === 'failed' ? 'Failed' : 'Stopped')
}

function DevelopmentServerEntry({ server, onOpen, onStop }: {
  server: DevServerPartData
  onOpen: () => void
  onStop?: StopDevServer
}) {
  const { t } = useTranslation()
  const { stopping, stop } = useDevServerStop(server.id, onStop)
  const title = server.title || devServerText(t, 'aria', 'Development server')
  const statusLabel = serverStatusLabel(server, t)
  return <div className={`session-entry state-${server.status} session-dev-server-entry`}>
    <IconButton bare type="button" className="session-dev-server-open" onClick={onOpen} aria-label={`${title} · ${statusLabel}`}>
      <SquareTerminal size={15} aria-hidden="true" />
      <bdi>{title}</bdi>
      <small>{statusLabel}</small>
      <ChevronRight size={14} aria-hidden="true" />
    </IconButton>
    {server.status === 'running' && onStop && <Button bare type="button" className="session-dev-server-stop"
      disabled={stopping} aria-busy={stopping || undefined} aria-label={devServerText(t, 'stop', 'Stop server')}
      onClick={() => void stop()}>
      {stopping ? <span className="nav-working-spinner" aria-hidden="true" /> : <Square size={12} fill="currentColor" aria-hidden="true" />}
    </Button>}
  </div>
}

function DevelopmentServerDetail({ server, onBack, onStop, onOpenUrl }: {
  server: DevServerPartData
  onBack: () => void
  onStop?: StopDevServer
  onOpenUrl?: (url: string) => Promise<void> | void
}) {
  const { t } = useTranslation()
  const { stopping, stop } = useDevServerStop(server.id, onStop)
  const logs = useRef<HTMLPreElement>(null)
  const running = server.status === 'running'
  const url = server.url
  const title = server.title || devServerText(t, 'aria', 'Development server')
  useEffect(() => {
    const element = logs.current
    if (element) element.scrollTop = element.scrollHeight
  }, [server.logs])
  return (
    <section className="session-dev-server-detail" aria-label={devServerText(t, 'aria', 'Development server')}>
      <div className="session-dev-server-detail-head">
        <IconButton size="small" type="button" className="session-dev-server-back" aria-label={t('nav.back')} onClick={onBack}>
          <ChevronLeft size={16} aria-hidden="true" />
        </IconButton>
        <strong>{title}</strong>
        {running && onStop && (
          <Button bare type="button" className="session-dev-server-stop" disabled={stopping} aria-busy={stopping || undefined}
            aria-label={devServerText(t, 'stop', 'Stop server')}
            onClick={() => void stop()}>
            {stopping ? <span className="nav-working-spinner" aria-hidden="true" /> : <Square size={12} fill="currentColor" aria-hidden="true" />}
          </Button>
        )}
      </div>
      <div className={`session-dev-server-status state-${server.status}`}>
        <span className="session-dev-server-state">
          {running && <span className="session-dev-server-dot" aria-hidden="true" />}
          {serverStatusLabel(server, t)}
        </span>
      </div>
      {url && (
        <div className="session-dev-server-url-row">
          <code className="session-dev-server-url">{url}</code>
          {onOpenUrl && (
            <Button bare type="button" className="session-dev-server-open-url" onClick={() => void onOpenUrl(url)}>
              <ExternalLink size={12} aria-hidden="true" />{devServerText(t, 'open', 'Open')}
            </Button>
          )}
        </div>
      )}
      <div className="session-dev-server-command">
        <span className="session-dev-server-label">{devServerText(t, 'command', 'Command')}</span>
        <pre><code>{server.command}</code></pre>
      </div>
      <div className="session-dev-server-logs-block">
        <span className="session-dev-server-label">{devServerText(t, 'logs', 'Logs')}</span>
        {server.logs
          ? <pre ref={logs} className="session-dev-server-logs">{server.logs}</pre>
          : <p className="session-dev-server-no-output">{devServerText(t, 'noOutput', 'No output yet')}</p>}
      </div>
    </section>
  )
}

export function SessionReview(props: Props) {
  const { t } = useTranslation()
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
  const composing = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const label = t('workspace.reviewTitle')
  const dock = host && wide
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
            <Button bare type="button" aria-pressed={!browse} onClick={() => setBrowse(false)}>{t('workspace.reviewTab')}</Button>
            <Button bare type="button" aria-pressed={browse} onClick={() => setBrowse(true)}>{t('workspace.projectFiles')}</Button>
          </div>
        ) : <h2>{label}</h2>}
        <div className="session-review-actions">
          <IconButton size="small" type="button" onClick={close} aria-label={t('workbench.hidePanel')}><X size={15} /></IconButton>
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
          <IconButton ref={trigger} type="button" className="session-review-toggle"
            aria-label={label} aria-expanded={dockOpen} aria-controls={dockOpen ? panelId : undefined}
            aria-keyshortcuts="Meta+Shift+D Control+Shift+D" onClick={() => updateLayout({ ...layout, dockOpen: !dockOpen })}>
            <List size={17} aria-hidden="true" />
          </IconButton>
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
        <Popover open={open} onOpenChange={next => {
          if (next) composing.current = false
          setOpen(next)
        }}>
          <PopoverTrigger render={<IconButton ref={trigger} className="session-review-toggle" />} aria-label={label}
            aria-keyshortcuts="Meta+Shift+D Control+Shift+D">
            <List size={17} aria-hidden="true" />
          </PopoverTrigger>
          <PopoverContent side="bottom" align="end" sideOffset={6} collisionPadding={12}
            className="session-review flex flex-col overflow-hidden w-[min(420px,var(--available-width,95vw))] max-w-none p-0" aria-label={label} finalFocus={() => !composing.current}>
            {open && body()}
          </PopoverContent>
        </Popover>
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
