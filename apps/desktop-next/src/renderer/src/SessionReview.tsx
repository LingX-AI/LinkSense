import { useDeferredValue, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Popover } from '@base-ui/react/popover'
import { Check, CircleAlert, CircleDashed, CirclePause, FileCode2, Files, Folder, ListChecks, PanelRight, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Message } from '../../shared/protocol'
import type { ExecutionLocation } from './taskStart'
import { useWorkspaceMode } from './WorkspaceMode'
import { sessionReview, type ReviewFile } from './sessionReviewData'
import { FileChange } from './PermissionCard'
import { ProjectDirectory } from './ProjectDirectory'

interface Props {
  host: HTMLDivElement | null
  draft?: boolean
  source: ExecutionLocation
  taskId: string
  projectPath?: string | null
  messages: Message[]
  onOpen: (file: ReviewFile) => void
  onReview?: (prompt: string) => void
}

const statusIcons = { completed: Check, failed: CircleAlert, running: CircleDashed, interrupted: CirclePause }

function ReviewBody({ messages, source, taskId, onOpen, onReview }: Props) {
  const { t } = useTranslation()
  const code = useWorkspaceMode() === 'code'
  const current = useDeferredValue(messages)
  const { files, tools } = useMemo(() => sessionReview(current, taskId, source), [current, taskId, source])
  const [fileLimit, setFileLimit] = useState(24)
  const [toolLimit, setToolLimit] = useState(12)
  return (
    <>
      <div className="session-review-scroll">
        {code && <h3>{t('workspace.files')} <span>{files.length}</span></h3>}
        {!files.length && <p>{t('workspace.noFiles')}</p>}
        {files.slice(0, fileLimit).map(file => (
          <section key={file.key} className="session-result">
            <button type="button" className="session-entry" onClick={() => onOpen(file)}
              title={file.kind === 'file' ? file.path : file.name}>
              <FileCode2 size={15} /><bdi>{file.name}</bdi>
              {file.kind === 'file' && file.name !== file.path && <small dir="auto">{file.path}</small>}
            </button>
            {code && file.change && <FileChange file={file.change} />}
          </section>
        ))}
        {fileLimit < files.length && <button type="button" className="session-more" onClick={() => setFileLimit(n => n + 24)}>{t('workspace.more')}</button>}
        {code && <>
          <h3>{t('workspace.activity')} <span>{tools.length}</span></h3>
          {!tools.length && <p>{t('workspace.noActions')}</p>}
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
        </>}
      </div>
      {code && onReview && <footer>
        <button type="button" className="btn" onClick={() => onReview(t('workspace.followUp'))}>
          <ListChecks size={15} />{t('workspace.askReview')}
        </button>
      </footer>}
    </>
  )
}

export function SessionReview(props: Props) {
  const { t } = useTranslation()
  const { host, taskId, source, projectPath, draft } = props
  const code = useWorkspaceMode() === 'code'
  const project = source === 'local' && code ? projectPath : null
  const [browse, setBrowse] = useState(false)
  const [directory, setDirectory] = useState('')
  const [open, setOpen] = useState(false)
  const [wide, setWide] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const composing = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const label = t(draft ? 'workspace.projectFiles' : code ? 'workspace.reviewTitle' : 'workspace.files')
  const Icon = code ? PanelRight : Files
  const dock = code && host && wide
  // The available space depends on the resizable sidebar, not just the window.
  useLayoutEffect(() => {
    if (!code || !host) return
    const measure = () => {
      const docked = host.clientWidth >= 800
      setWide(docked)
      if (docked) setOpen(false)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    return () => observer.disconnect()
  }, [code, host])

  function close() {
    if (dock) {
      setCollapsed(true)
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
        {project && !draft ? (
          <div className="inspector-tabs" role="group" aria-label={label}>
            <button type="button" aria-pressed={!browse} onClick={() => setBrowse(false)}>{t('workspace.reviewTab')}</button>
            <button type="button" aria-pressed={browse} onClick={() => setBrowse(true)}>{t('workspace.projectFiles')}</button>
          </div>
        ) : <h2>{label}</h2>}
        <button type="button" className="icon-btn small" onClick={close} aria-label={t('workbench.hidePanel')}><X size={15} /></button>
      </header>
      {project && (browse || draft) ? (
        <ProjectDirectory taskId={taskId} root={project} directory={directory} onNavigate={setDirectory}
          onOpen={(path, name) => onOpen({ kind: 'file', key: 'file:' + path, name, path })} />
      ) : <>
        {project && <div className="session-path" title={project}>
          <Folder size={14} /><bdi>{project}</bdi>
        </div>}
        <ReviewBody {...props} onOpen={onOpen}
          onReview={props.onReview && (prompt => {
            if (!dock) {
              composing.current = true
              setOpen(false)
            }
            props.onReview?.(prompt)
          })} />
      </>}
    </>
  }

  if (dock && host) return (
    <>
      <button ref={trigger} type="button" className="icon-btn session-review-toggle"
        aria-label={label} title={label} aria-pressed={!collapsed} aria-controls={collapsed ? undefined : panelId}
        aria-keyshortcuts="Meta+Shift+D Control+Shift+D" onClick={() => setCollapsed(value => !value)}>
        <Icon size={17} aria-hidden="true" />
      </button>
      {!collapsed && createPortal(
        <aside id={panelId} className="session-review code-inspector" aria-label={label}
          onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented) close() }}>
          {body()}
        </aside>, host)}
    </>
  )
  return (
    <Popover.Root open={open} onOpenChange={next => {
      if (next) composing.current = false
      setOpen(next)
    }}>
      <Popover.Trigger className="icon-btn session-review-toggle" title={label} aria-label={label}
        aria-keyshortcuts="Meta+Shift+D Control+Shift+D">
        <Icon size={17} aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="menu-position" side="bottom" align="end" sideOffset={6} collisionPadding={12}>
          <Popover.Popup className="popover session-review" aria-label={label} finalFocus={() => !composing.current}>
            {open && body()}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
