import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Check, ChevronLeft, ChevronRight, FileDiff, FileMinus2, FilePlus2, FileSymlink, List, MessageSquare, Plus, WrapText, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { artifactName } from './artifactPresentation'
import { changeStats, visibleReviewDiffHunks, type ChangedFile, type RecordedEdit } from './fileChanges'
import { diffLineLabel, diffReviewRequest, feedbackLimit, type DiffComment } from './previewRevision'
import { adjacentPath, nextUnreviewedPath, readReviewedFiles, reviewFileId, setFileReviewed } from './reviewProgress'
import { composerShortcut } from './useComposer'
import './changeReview.css'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { Button, IconButton } from '@/components/ui/button'
import { CodeBlock, CodeBlockCopyButton } from '@/components/ui/code-block'

const operations = { add: FilePlus2, delete: FileMinus2, rename: FileSymlink, update: FileDiff, write: FileDiff }
const FILE_PAGE = 32
const LINE_PAGE = 400
type CommentTarget = Omit<DiffComment, 'feedback'> & { key: string }

function displayPath(path: string, root?: string | null) {
  const value = path.replaceAll('\\', '/')
  const prefix = root?.replaceAll('\\', '/').replace(/\/$/, '')
  return prefix && value.startsWith(prefix + '/') ? value.slice(prefix.length + 1) : value
}

function diffRange(start: number, lines: number) {
  return lines === 0 ? `${Math.max(0, start - 1)},0` : `${start},${lines}`
}

function reviewDiffText(edit: RecordedEdit) {
  const hunks = edit.diff?.hunks ?? []
  return hunks.map(hunk => [
    `@@ -${diffRange(hunk.oldStart, hunk.oldLines)} +${diffRange(hunk.newStart, hunk.newLines)} @@`,
    ...hunk.lines,
  ].join('\n')).join('\n')
}

export function ChangeCounts({ files, showPartial = false }: { files: readonly ChangedFile[]; showPartial?: boolean }) {
  const { t, i18n } = useTranslation()
  const stats = changeStats(files)
  if (!stats.known) return null
  const added = stats.added.toLocaleString(i18n.resolvedLanguage)
  const removed = stats.removed.toLocaleString(i18n.resolvedLanguage)
  const label = t(stats.partial ? 'changeReview.knownLineCounts' : 'changeReview.lineCounts', { added, removed })
  return (
    <span className="change-counts">
      <span className="change-sr-only">{label}</span>
      {stats.partial && showPartial && <span className="change-counts-partial" aria-hidden="true">{t('changeReview.known')}</span>}
      <span className="change-count-add" aria-hidden="true">+{added}</span>
      <span className="change-count-delete" aria-hidden="true">−{removed}</span>
    </span>
  )
}

export function ChangedFileButton({ file, project, selected, reviewed = false, comments = 0, onClick }: {
  file: ChangedFile
  project?: string | null
  selected?: boolean
  reviewed?: boolean
  comments?: number
  onClick: (trigger: HTMLButtonElement) => void
}) {
  const { t } = useTranslation()
  const { operation } = file.latest
  const Icon = operations[operation]
  const name = artifactName({ path: file.path })
  const path = displayPath(file.path, project)
  return (
    <Button bare type="button" className="change-file-row" aria-current={selected || undefined}
      data-reviewed={reviewed || undefined} onClick={event => onClick(event.currentTarget)}>
      <Icon size={15} className={`change-operation-${operation}`} aria-hidden="true" />
      <span className="change-file-label">
        <bdi>{name}</bdi>
        {path !== name && <bdi className="change-file-folder">{path.slice(0, path.lastIndexOf('/')) || '/'}</bdi>}
      </span>
      <span className="change-sr-only">{t(`changeReview.operation.${operation}`)}</span>
      {comments > 0 && <span className="change-file-comments">
        <MessageSquare size={12} aria-hidden="true" />
        <span aria-hidden="true">{comments}</span>
        <span className="change-sr-only">{t('changeReview.comments', { count: comments })}</span>
      </span>}
      {reviewed && <>
        <Check size={14} className="change-file-reviewed" aria-hidden="true" />
        <span className="change-sr-only">{t('changeReview.reviewedFile')}</span>
      </>}
      <ChangeCounts files={[file]} />
    </Button>
  )
}

export function MessageChanges({ files, project, openable, onOpenFile, onAddReview, onOpenChanges, reviewScope }: {
  files: ChangedFile[]
  project?: string | null
  openable: ReadonlySet<string>
  onOpenFile?: (path: string) => void
  onAddReview?: (request: string) => void
  onOpenChanges?: (path: string | undefined, trigger: HTMLButtonElement) => void
  reviewScope?: string
}) {
  const { t } = useTranslation()
  const [reviewFiles, setReviewFiles] = useState<ChangedFile[] | null>(null)
  if (!files.length) return null
  return (
    <div className="message-change-review">
      <IconButton bare type="button" className="change-summary"
        aria-haspopup={onOpenChanges ? undefined : 'dialog'} onClick={event => {
          if (onOpenChanges) onOpenChanges(undefined, event.currentTarget)
          else setReviewFiles(files)
        }}>
        <span className="change-summary-icon"><FileDiff size={16} aria-hidden="true" /></span>
        <span className="change-summary-title">{t('changeReview.files', { count: files.length })}</span>
        <ChangeCounts files={files} showPartial />
        <ChevronRight size={15} className="change-summary-arrow" aria-hidden="true" />
      </IconButton>
      {onOpenChanges && <div className="message-change-files">
        {files.slice(0, 5).map(file => <ChangedFileButton key={file.path} file={file} project={project}
          onClick={trigger => onOpenChanges(file.path, trigger)} />)}
      </div>}
      {reviewFiles && <ChangeReviewDialog files={reviewFiles} project={project} openable={openable}
        onOpenFile={onOpenFile} onAddReview={onAddReview} reviewScope={reviewScope}
        onClose={() => setReviewFiles(null)} />}
    </div>
  )
}

interface ReviewProps {
  files: ChangedFile[]
  initialPath?: string
  project?: string | null
  openable: ReadonlySet<string>
  onOpenFile?: (path: string) => void
  onAddReview?: (request: string) => void
  /** Stable key for remembering reviewed files across dialog opens. */
  reviewScope?: string
}

export function ChangeReviewDialog({ onClose, ...props }: ReviewProps & {
  onClose: (returnFocus: boolean) => void
}) {
  const titleId = useId()
  const transferred = useRef(false)
  const returnFocus = useRef<HTMLElement | null>(null)
  // Keep the window dimensions steady while moving between files.
  const [compact] = useState(() => props.files.length <= 5 && props.files.every(file => file.edits.every(item =>
    (item.diff?.hunks.reduce((lines, hunk) => lines + hunk.lines.length + 1, 0) ?? 0) <= 16)))
  useLayoutEffect(() => {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
  }, [])
  const finish = (restore: boolean) => {
    const target = returnFocus.current
    returnFocus.current = null
    onClose(restore)
    if (restore && target?.isConnected) target.focus({ preventScroll: true })
  }
  return (
    <Dialog open onOpenChange={next => { if (!next) finish(!transferred.current) }}>
      <DialogContent
        bare
        showCloseButton={false}
        aria-labelledby={titleId}
        overlayClassName="bg-[rgb(12_26_55_/_25%)] dark:bg-[rgb(0_0_0_/_58%)]"
        className="change-dialog z-50 fixed inset-0"
        data-compact={compact || undefined}
      >
        <ChangeReviewContent {...props} titleId={titleId} onClose={() => finish(!transferred.current)}
          onOpenFile={props.onOpenFile && (path => { finish(!transferred.current); props.onOpenFile?.(path) })}
          onAddReview={props.onAddReview && (request => {
            transferred.current = true
            finish(false)
            props.onAddReview?.(request)
          })} />
      </DialogContent>
    </Dialog>
  )
}

export function ChangeReviewContent({ files, initialPath, project, openable, onOpenFile, onAddReview, reviewScope, titleId, onClose }: ReviewProps & {
  titleId?: string
  onClose?: () => void
}) {
  const { t } = useTranslation()
  const contentRef = useRef<HTMLDivElement>(null)
  const [selection, setSelection] = useState(() => initialPath ??
    files.find(file => file.latest.operation !== 'delete' && file.latest.diff?.hunks.length)?.path ?? files[0]?.path)
  const [fileLimit, setFileLimit] = useState(() => Math.max(FILE_PAGE, files.findIndex(file => file.path === initialPath) + 1))
  const [editOffset, setEditOffset] = useState(0)
  const [wrap, setWrap] = useState(false)
  const [comments, setComments] = useState(() => new Map<string, DiffComment>())
  const [editing, setEditing] = useState<{ target: CommentTarget; button: HTMLButtonElement } | null>(null)
  const [showFiles, setShowFiles] = useState(true)
  const storage = useMemo(() => {
    try { return reviewScope ? sessionStorage : null } catch { return null }
  }, [reviewScope])
  const [reviewed, setReviewed] = useState(() =>
    storage && reviewScope ? readReviewedFiles(storage, reviewScope) : new Set<string>())
  const fileIds = useMemo(() => new Map(files.map(file => [file.path, reviewFileId(file)])), [files])
  const commentCounts = useMemo(() => {
    const counts = new Map<string, number>()
    if (!comments.size) return counts
    const owners = new Map<string, string>()
    for (const file of files) {
      for (const edit of file.edits) {
        owners.set(displayPath(edit.path, project), file.path)
        if (edit.previousPath) owners.set(displayPath(edit.previousPath, project), file.path)
      }
    }
    for (const comment of comments.values()) {
      const owner = owners.get(comment.file)
      if (owner) counts.set(owner, (counts.get(owner) ?? 0) + 1)
    }
    return counts
  }, [comments, files, project])
  const reviewedCount = files.reduce((count, file) =>
    count + (reviewed.has(fileIds.get(file.path) ?? '') ? 1 : 0), 0)
  const selected = files.find(file => file.path === selection) ?? files[0]
  const editIndex = selected ? Math.max(0, selected.edits.length - editOffset - 1) : 0
  const edit = selected?.edits[editIndex]
  const selectedReviewed = selected ? reviewed.has(fileIds.get(selected.path) ?? '') : false
  const docked = !onClose
  useLayoutEffect(() => {
    if (docked && !document.activeElement?.closest('.workbench-header')) {
      contentRef.current?.focus({ preventScroll: true })
    }
  }, [docked])

  if (!selected || !edit) return null
  const fileTitle = displayPath(edit.path, project)
  const sourceAvailable = selected.latest.operation !== 'delete' && openable.has(selected.path) && onOpenFile
  const editKey = JSON.stringify([selected.path, editIndex])
  function closeEditor() {
    editing?.button.focus({ preventScroll: true })
    setEditing(null)
  }
  function saveComment(target: CommentTarget, feedback: string | null) {
    setComments(current => {
      const updated = new Map(current)
      if (feedback === null) updated.delete(target.key)
      else updated.set(target.key, { ...target, feedback })
      return updated
    })
    closeEditor()
  }
  function addToDraft() {
    if (!onAddReview) return
    const request = diffReviewRequest(comments.values(), t)
    if (!request) return
    onAddReview(request)
  }
  function selectFile(path: string) {
    if (editing) setEditing(null)
    setSelection(path)
    setEditOffset(0)
  }
  function toggleReviewed() {
    if (!selected) return
    const id = fileIds.get(selected.path)
    if (!id) return
    const marking = !reviewed.has(id)
    const updated = setFileReviewed(storage, reviewScope, id, marking, reviewed)
    setReviewed(updated)
    if (marking) {
      const next = nextUnreviewedPath(files, fileIds, selected.path, updated)
      if (next) selectFile(next)
    }
  }

  return (
    <div className="change-review-content" ref={contentRef} tabIndex={onClose ? undefined : -1}
      onKeyDown={event => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'Escape' && editing) {
          event.preventDefault()
          closeEditor()
        }
        if (!editing && event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey &&
            (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
          event.preventDefault()
          const target = adjacentPath(files, selected.path, event.key === 'ArrowUp' ? -1 : 1)
          if (target) selectFile(target)
          return
        }
        if (event.key === 'Enter' && !editing && comments.size && onAddReview &&
            !event.repeat && !event.altKey && !event.shiftKey && event.metaKey !== event.ctrlKey) {
          event.preventDefault()
          addToDraft()
        }
      }}>
      <header className="change-dialog-header">
        <FileDiff size={17} aria-hidden="true" />
        <h2 id={titleId}>{t('changeReview.title')}</h2>
        <span className="change-dialog-file-count">{t('changeReview.files', { count: files.length })}</span>
        {reviewedCount > 0 && <span className="change-review-progress" role="status">
          {t('changeReview.reviewProgress', { reviewed: reviewedCount, total: files.length })}
        </span>}
        <ChangeCounts files={files} showPartial />
        {!onClose && <IconButton size="small" type="button" className="change-toggle-files"
          aria-label={t('changeReview.fileList')} aria-pressed={showFiles}
          onClick={() => setShowFiles(value => !value)}><List size={16} aria-hidden="true" /></IconButton>}
        {onClose && <IconButton type="button" aria-label={t('changeReview.close')} onClick={onClose}>
          <X size={17} aria-hidden="true" />
        </IconButton>}
      </header>
      <div className="change-dialog-body" data-hide-files={!showFiles || undefined}>
        {showFiles && <nav className="change-dialog-files" aria-label={t('changeReview.fileList')}>
          {files.slice(0, fileLimit).map(file => (
            <ChangedFileButton key={file.path} file={file} project={project} selected={file.path === selected.path}
              reviewed={reviewed.has(fileIds.get(file.path) ?? '')}
              comments={commentCounts.get(file.path)}
              onClick={() => selectFile(file.path)} />
          ))}
          {fileLimit < files.length && <Button bare type="button" className="session-more" onClick={() => setFileLimit(n => n + FILE_PAGE)}>{t('workspace.more')}</Button>}
        </nav>}
        <section className="change-detail" aria-label={fileTitle}>
          <div className="change-detail-bar">
            <div className="change-detail-heading">
              <bdi>
                {edit.previousPath && <><bdi>{displayPath(edit.previousPath, project)}</bdi> → </>}{fileTitle}
              </bdi>
              <span>{t(`changeReview.operation.${edit.operation}`)}</span>
            </div>
            {selected.edits.length > 1 && (
              <div className="change-history-control" role="group" aria-label={t('changeReview.editHistory')}>
                <IconButton size="small" type="button" aria-label={t('changeReview.previousEdit')}
                  disabled={editIndex === 0} onClick={() => setEditOffset(offset => offset + 1)}><ChevronLeft size={15} aria-hidden="true" /></IconButton>
                <span aria-live="polite">{t('changeReview.editPosition', { position: editIndex + 1, total: selected.edits.length })}</span>
                <IconButton size="small" type="button" aria-label={t('changeReview.nextEdit')}
                  disabled={editIndex === selected.edits.length - 1} onClick={() => setEditOffset(offset => offset - 1)}><ChevronRight size={15} aria-hidden="true" /></IconButton>
              </div>
            )}
            {edit.diff && edit.diff.hunks.length > 0 && <CodeBlockCopyButton
              value={reviewDiffText(edit)}
              copyLabel={t('changeReview.copyDiff')}
              copiedLabel={t('markdown.copied')}
              className="rounded-[var(--r-sm)]"
            />}
            {edit.diff && edit.diff.hunks.length > 0 && <IconButton size="small" type="button" aria-pressed={wrap}
              aria-label={t('changeReview.wrap')} onClick={() => setWrap(!wrap)}>
              <WrapText size={16} aria-hidden="true" />
            </IconButton>}
            {sourceAvailable && <IconButton size="small" type="button"
              aria-label={t('changeReview.openFile')} onClick={() =>
                sourceAvailable(selected.path)}><ArrowUpRight size={16} aria-hidden="true" /></IconButton>}
            <IconButton size="small" type="button" className="change-review-toggle" aria-pressed={selectedReviewed}
              aria-label={t('changeReview.markReviewed')}
              onClick={toggleReviewed}><Check size={16} aria-hidden="true" /></IconButton>
          </div>
          <DiffContent key={editKey} editKey={editKey} edit={edit} wrap={wrap} project={project}
            comments={comments} activeComment={editing?.target.key}
            onComment={onAddReview && ((target, button) => { if (!editing) setEditing({ target, button }) })} />
          {editing ? (
            <DiffCommentEditor key={editing.target.key} target={editing.target}
              saved={comments.get(editing.target.key)?.feedback} onCancel={closeEditor}
              onSave={feedback => saveComment(editing.target, feedback)} />
          ) : onAddReview && comments.size > 0 && (
            <footer className="change-comment-footer">
              <span role="status">{t('changeReview.comments', { count: comments.size })}</span>
              <Button bare type="button" className="settings-action settings-primary" aria-keyshortcuts="Meta+Enter Control+Enter"
                onClick={addToDraft}>{t('previewRevision.add')}</Button>
            </footer>
          )}
        </section>
      </div>
    </div>
  )
}

function DiffCommentEditor({ target, saved, onCancel, onSave }: {
  target: CommentTarget
  saved?: string
  onCancel: () => void
  onSave: (feedback: string | null) => void
}) {
  const { t } = useTranslation()
  const input = useRef<HTMLTextAreaElement>(null)
  const id = useId()
  const [feedback, setFeedback] = useState(saved ?? '')
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }) }, [])
  return (
    <form className="change-comment-editor" onSubmit={event => {
      event.preventDefault()
      if (feedback.trim()) onSave(feedback.trim())
    }}>
      <div className="change-comment-heading">
        <label htmlFor={id}>{t('changeReview.commentLine', { line: diffLineLabel(target, t) })}</label>
        <bdi>{target.file}</bdi>
      </div>
      <Textarea id={id} ref={input} rows={2} required maxLength={feedbackLimit} value={feedback}
        onChange={event => setFeedback(event.currentTarget.value)}
        onKeyDown={event => {
          if (composerShortcut(event.nativeEvent) !== 'Enter') return
          event.preventDefault()
          event.currentTarget.form?.requestSubmit()
        }} />
      <div className="change-comment-actions">
        {saved && <Button type="button" className="change-comment-remove" onClick={() => onSave(null)}>
          {t('changeReview.removeComment')}
        </Button>}
        <Button bare type="button" className="settings-action" onClick={onCancel}>{t('common.cancel')}</Button>
        <Button bare type="submit" className="settings-action settings-primary" disabled={!feedback.trim()}>
          {t(saved ? 'nav.save' : 'changeReview.addComment')}
        </Button>
      </div>
    </form>
  )
}

function DiffContent({ editKey, edit, wrap, project, comments, activeComment, onComment }: {
  editKey: string
  edit: RecordedEdit
  wrap: boolean
  project?: string | null
  comments: ReadonlyMap<string, DiffComment>
  activeComment?: string
  onComment?: (target: CommentTarget, button: HTMLButtonElement) => void
}) {
  const { t } = useTranslation()
  const [limit, setLimit] = useState(LINE_PAGE)
  const [focusedLine, setFocusedLine] = useState(0)
  if (!edit.diff?.hunks.length) return (
    <div className="change-diff-empty">
      <span className="change-summary-icon"><FileDiff size={18} aria-hidden="true" /></span>
      <p>{t(edit.diff ? 'changeReview.noLineChanges' : 'changeReview.unavailable')}</p>
    </div>
  )
  const visible = visibleReviewDiffHunks(edit.diff.hunks, limit)
  const total = edit.diff.hunks.reduce((count, hunk) => count + hunk.lines.length, 0)
  let lineIndex = 0
  return (
    <CodeBlock className="change-diff-code-block flex-1 min-h-0 min-w-0 rounded-none bg-transparent ring-0">
      <div className="change-diff-scroll scroll-fade-y scrollbar-thin" tabIndex={0} role="region" aria-label={t('changeReview.diff')}
        data-wrap={wrap ? 'on' : undefined}>
      <table className="change-diff-table" dir="ltr" onKeyDown={event => {
        if (!onComment || event.defaultPrevented || !(event.target instanceof HTMLButtonElement) ||
            event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
            !event.target.classList.contains('change-comment-pick')) return
        const direction = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
        if (!direction) return
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.change-comment-pick'))
        event.preventDefault()
        buttons[buttons.indexOf(event.target) + direction]?.focus()
      }}>
        <colgroup><col className="change-line-col" /><col className="change-line-col" /><col className="change-sign-col" /><col /></colgroup>
        <thead className="change-sr-only"><tr>
          <th scope="col">{t('changeReview.oldLine')}</th>
          <th scope="col">{t('changeReview.newLine')}</th>
          <th scope="col">{t('changeReview.change')}</th>
          <th scope="col">{t('changeReview.code')}</th>
        </tr></thead>
        {visible.map(({ hunk, rows }) => (
          <tbody key={`${hunk.oldStart}:${hunk.newStart}`}>
            <tr className="change-diff-hunk"><td colSpan={4}>@@ -{diffRange(hunk.oldStart, hunk.oldLines)} +{diffRange(hunk.newStart, hunk.newLines)} @@</td></tr>
            {rows.map((row, index) => {
              const key = `${row.before}:${row.after}`
              const line = row.after ?? row.before
              const rowIndex = line === null ? -1 : lineIndex++
              const sign = row.kind === 'add' ? '+' : row.kind === 'delete' ? '−' : row.kind === 'note' ? '\\' : ''
              const target: CommentTarget | null = line === null || !onComment ? null : {
                key: `${editKey}:${hunk.oldStart}:${hunk.newStart}:${key}`,
                file: displayPath(row.after === null ? edit.previousPath ?? edit.path : edit.path, project),
                line,
                side: row.after === null ? 'old' : 'new',
                text: row.text,
              }
              const saved = target ? comments.has(target.key) : false
              const label = target && t(saved ? 'changeReview.editComment' : 'changeReview.commentLine',
                { line: diffLineLabel(target, t) })
              return (
                <tr key={row.kind === 'note' ? `note:${index}` : key} data-kind={row.kind}>
                  <td className="change-line-number">{row.before}</td>
                  <td className="change-line-number">{row.after}</td>
                  <td className="change-line-sign">
                    {sign}
                    {target && onComment && label && (
                      <Button bare type="button" className="change-comment-pick"
                        aria-label={label} tabIndex={rowIndex === focusedLine ? 0 : -1}
                        aria-disabled={activeComment ? target.key !== activeComment : undefined}
                        data-marked={saved || target.key === activeComment || undefined}
                        onFocus={() => setFocusedLine(rowIndex)}
                        onClick={event => onComment(target, event.currentTarget)}>
                        {saved ? <MessageSquare size={12} aria-hidden="true" /> : <Plus size={13} aria-hidden="true" />}
                      </Button>
                    )}
                  </td>
                  <td className="change-line-text"><code>{row.kind === 'note' ? t('changeReview.noFinalNewline') : row.text}</code></td>
                </tr>
              )
            })}
          </tbody>
        ))}
      </table>
      {limit < total && <div className="change-diff-more">
        <Button type="button" onClick={() => setLimit(n => n + LINE_PAGE)}>{t('changeReview.moreLines')}</Button>
      </div>}
      </div>
    </CodeBlock>
  )
}
