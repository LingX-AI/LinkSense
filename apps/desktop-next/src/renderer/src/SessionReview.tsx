import { useDeferredValue, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Popover } from '@base-ui/react/popover'
import { Check, CircleAlert, CircleDashed, CirclePause, FileCode2, Files, Folder, ListChecks, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Message } from '../../shared/protocol'
import type { ExecutionLocation } from './taskStart'
import { sessionReview, type ReviewFile } from './sessionReviewData'
import { ChangeCounts, ChangedFileButton, ChangeReviewDialog } from './ChangeReview'
import type { ChangedFile } from './fileChanges'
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
  onAddReview?: (request: string) => void
}

const statusIcons = { completed: Check, failed: CircleAlert, running: CircleDashed, interrupted: CirclePause }

type DiffSelection = { files: ChangedFile[]; path: string; openable: ReadonlySet<string> }

function ReviewBody({ messages, source, taskId, projectPath, onOpen, onReview, onDiff }: Props & {
  onDiff: (selection: DiffSelection) => void
}) {
  const { t } = useTranslation()
  const current = useDeferredValue(messages)
  const { files, tools, changes, openable } = useMemo(() => {
    const result = sessionReview(current, taskId, source)
    const paths = new Set(result.changes.flatMap(file => file.edits.map(edit => edit.path)))
    return {
      ...result,
      openable: new Set(result.files.flatMap(file => file.kind === 'file' ? [file.path] : [])),
      files: result.files.filter(file => file.kind !== 'file' || !paths.has(file.path)),
    }
  }, [current, taskId, source])
  const [fileLimit, setFileLimit] = useState(24)
  const [changeLimit, setChangeLimit] = useState(24)
  const [toolLimit, setToolLimit] = useState(12)
  return (
    <>
      <div className="session-review-scroll">
        {changes.length > 0 && <>
          <div className="session-change-heading">
            <h3>{t('changeReview.files', { count: changes.length })}</h3>
            <ChangeCounts files={changes} showPartial />
          </div>
          <div className="session-change-list">
            {changes.slice(0, changeLimit).map(file => (
              <ChangedFileButton key={file.path} file={file} project={projectPath}
                onClick={() => onDiff({ files: changes, path: file.path, openable })} />
            ))}
          </div>
          {changeLimit < changes.length && <button type="button" className="session-more" onClick={() => setChangeLimit(n => n + 24)}>{t('workspace.more')}</button>}
        </>}
        {(files.length > 0 || changes.length === 0) && <h3>{t('workspace.files')} <span>{files.length}</span></h3>}
        {!files.length && !changes.length && <p>{t('workspace.noFiles')}</p>}
        {files.slice(0, fileLimit).map(file => (
          <section key={file.key} className="session-result">
            <button type="button" className="session-entry" onClick={() => onOpen(file)}
              title={file.kind === 'file' ? file.path : file.name}>
              <FileCode2 size={15} /><bdi>{file.name}</bdi>
              {file.kind === 'file' && file.name !== file.path && <small dir="auto">{file.path}</small>}
            </button>
          </section>
        ))}
        {fileLimit < files.length && <button type="button" className="session-more" onClick={() => setFileLimit(n => n + 24)}>{t('workspace.more')}</button>}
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
      </div>
      {onReview && <footer>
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
  const project = source === 'local' ? projectPath : null
  const [browse, setBrowse] = useState(false)
  const [directory, setDirectory] = useState('')
  const [open, setOpen] = useState(false)
  const [wide, setWide] = useState(false)
  const [dockOpen, setDockOpen] = useState(false)
  const [diff, setDiff] = useState<DiffSelection | null>(null)
  const composing = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const label = t(draft ? 'workspace.projectFiles' : 'workspace.reviewTitle')
  const dock = host && wide
  // The available space depends on the resizable sidebar, not just the window.
  useLayoutEffect(() => {
    if (!host) return
    const measure = () => {
      const docked = host.clientWidth >= 800
      setWide(docked)
      if (docked) setOpen(false)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    return () => observer.disconnect()
  }, [host])

  function close() {
    if (dock) {
      setDockOpen(false)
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
        <ReviewBody {...props} onOpen={onOpen} onDiff={selection => {
          if (!dock) {
            composing.current = true
            setOpen(false)
          }
          setDiff(selection)
        }}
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

  return (
    <>
      {dock && host ? (
        <>
          <button ref={trigger} type="button" className="icon-btn session-review-toggle"
            aria-label={label} title={label} aria-expanded={dockOpen} aria-controls={dockOpen ? panelId : undefined}
            aria-keyshortcuts="Meta+Shift+D Control+Shift+D" onClick={() => setDockOpen(value => !value)}>
            <Files size={17} aria-hidden="true" />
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
            <Files size={17} aria-hidden="true" />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner className="menu-position" side="bottom" align="end" sideOffset={6} collisionPadding={12}>
              <Popover.Popup className="popover session-review" aria-label={label} finalFocus={() => !composing.current}>
                {open && body()}
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      )}
      {diff && <ChangeReviewDialog files={diff.files} initialPath={diff.path} openable={diff.openable} project={project}
        onOpenFile={path => props.onOpen({ kind: 'file', key: 'file:' + path, name: path, path })}
        onAddReview={props.onAddReview}
        onClose={returnFocus => {
          setDiff(null)
          if (returnFocus && !dock) trigger.current?.focus({ preventScroll: true })
        }} />}
    </>
  )
}
