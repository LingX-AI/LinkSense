import { useDeferredValue, useMemo, useRef, useState } from 'react'
import { Popover } from '@base-ui/react/popover'
import { Check, CircleAlert, CircleDashed, CirclePause, FileCode2, Files, Folder, ListChecks, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Message } from '../../shared/protocol'
import type { ExecutionLocation } from './taskStart'
import { useWorkspaceMode } from './WorkspaceMode'
import { sessionReview, type ReviewFile } from './sessionReviewData'
import { FileChange } from './PermissionCard'

interface Props {
  source: ExecutionLocation
  taskId: string
  projectPath?: string | null
  messages: Message[]
  onOpen: (file: ReviewFile) => void
  onReview?: (prompt: string) => void
}

const statusIcons = { completed: Check, failed: CircleAlert, running: CircleDashed, interrupted: CirclePause }

function ReviewBody({ messages, source, taskId, projectPath, onOpen, onReview }: Props) {
  const { t } = useTranslation()
  const code = useWorkspaceMode() === 'code'
  const current = useDeferredValue(messages)
  const { files, tools } = useMemo(() => sessionReview(current, taskId, source), [current, taskId, source])
  const [fileLimit, setFileLimit] = useState(24)
  const [toolLimit, setToolLimit] = useState(12)
  return (
    <>
      <header>
        <Popover.Title>{t(code ? 'workspace.reviewTitle' : 'workspace.files')}</Popover.Title>
        <Popover.Close className="icon-btn small" aria-label={t('workbench.hidePanel')}><X size={15} /></Popover.Close>
      </header>
      {code && projectPath && <div className="session-path" title={projectPath}>
        <Folder size={14} /><bdi>{projectPath}</bdi>
      </div>}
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
  const [open, setOpen] = useState(false)
  const composing = useRef(false)
  const code = useWorkspaceMode() === 'code'
  const label = t(code ? 'workspace.reviewTitle' : 'workspace.files')
  const Icon = code ? ListChecks : Files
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
          <Popover.Popup className="popover session-review" finalFocus={() => !composing.current}>
            {open && <ReviewBody {...props}
              onOpen={file => { setOpen(false); props.onOpen(file) }}
              onReview={props.onReview && (prompt => {
                composing.current = true
                setOpen(false)
                props.onReview?.(prompt)
              })} />}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
