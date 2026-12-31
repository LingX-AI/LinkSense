import { useEffect, useId, useRef, useState } from 'react'
import { WORKBENCH_OPEN_CLASS } from './workbenchClasses'
import { useTranslation } from 'react-i18next'
import { HistoryIcon, MessageSquarePlusIcon, XIcon } from 'lucide-react'
import { spreadsheetReference } from './filePreviewPresentation'
import { feedbackLimit, previewExcerpt, revisionRequest } from './previewRevision'
import type { PreviewSnapshot, WorkbenchTab } from './workbenchTabs'
import { lastReview, retainReviewedFile, reviewSnapshot } from './revisionHistory'
import { SpreadsheetPreview } from './SpreadsheetPreview'
import './previewRevision.css'
import { Button, IconButton } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'

interface Props {
  name: string
  localFile?: WorkbenchTab
  previous?: PreviewSnapshot
  onRequestRevision?: (request: string) => void
}

function spreadsheetCell(node: Node): HTMLElement | null {
  const parent = node instanceof Element ? node : node.parentElement
  return parent?.closest<HTMLElement>('td[data-cell]') ?? null
}

function selectedPassage(button: HTMLButtonElement): string {
  const container = button.closest('[role="tabpanel"]')?.querySelector('.workbench-content')
  const selection = button.ownerDocument.getSelection()
  if (!container || !selection || selection.isCollapsed ||
      !container.contains(selection.anchorNode) || !container.contains(selection.focusNode)) return ''
  const text = selection.toString()
  if (!selection.rangeCount || !text.trim()) return previewExcerpt(text)
  const range = selection.getRangeAt(0)
  const start = spreadsheetCell(range.startContainer)
  const end = spreadsheetCell(range.endContainer)
  const table = start?.closest<HTMLTableElement>('table[data-sheet]')
  if (!table || !start?.dataset.cell || !end?.dataset.cell || !table.contains(end)) return previewExcerpt(text)
  const reference = spreadsheetReference(table.dataset.sheet ?? '', start.dataset.cell, end.dataset.cell)
  return previewExcerpt(reference + '\n' + text)
}

export function PreviewRevisionActions({ name, localFile, previous: livePrevious, onRequestRevision }: Props) {
  const { t } = useTranslation()
  const id = useId()
  const input = useRef<HTMLTextAreaElement>(null)
  const [mode, setMode] = useState<'feedback' | 'previous' | null>(null)
  const openRef = useRef(false)
  openRef.current = mode !== null
  const [saving, setSaving] = useState(false)
  const [storageError, setStorageError] = useState(false)
  const [retained, setRetained] = useState<PreviewSnapshot>()
  const previous = livePrevious ?? retained
  const taskId = localFile?.taskId
  const filePath = localFile?.preview.path
  useEffect(() => {
    if (!taskId || !filePath || livePrevious) return
    let active = true
    void lastReview(taskId, filePath).then(
      result => { if (active) setRetained(result) },
      () => { if (active) setStorageError(true) },
    )
    return () => { active = false }
  }, [taskId, filePath, livePrevious])
  const [quote, setQuote] = useState('')
  const [feedback, setFeedback] = useState('')

  useEffect(() => {
    if (mode === 'feedback') input.current?.focus()
  }, [mode])

  if (!onRequestRevision && !previous) return null
  const close = () => setMode(null)
  const submit = async () => {
    if (!onRequestRevision || saving) return
    const request = revisionRequest(name, quote, feedback, t)
    if (!request) return
    const snapshot = localFile && reviewSnapshot(localFile.preview)
    if (localFile && snapshot && !storageError) {
      setSaving(true)
      try {
        await retainReviewedFile(localFile, snapshot)
      } catch {
        setStorageError(true)
        return
      } finally {
        setSaving(false)
      }
      if (!openRef.current) return
    }
    close()
    onRequestRevision(request)
  }
  return (
    <div className="preview-revision">
      {previous && (
        <Button bare className={WORKBENCH_OPEN_CLASS} type="button" aria-haspopup="dialog" onClick={() => setMode('previous')}>
          <HistoryIcon size={15} />
          {t('previewRevision.previous')}
        </Button>
      )}
      {onRequestRevision && (
        <Button bare
          type="button"
          className={`${WORKBENCH_OPEN_CLASS} preview-revision-action`}
          aria-haspopup="dialog"
          onMouseDown={event => event.preventDefault()}
          onClick={event => {
            setQuote(selectedPassage(event.currentTarget))
            setFeedback('')
            setMode('feedback')
          }}
        >
          <MessageSquarePlusIcon size={15} /> {t('previewRevision.action')}
        </Button>
      )}
      {mode && (
        <Dialog open onOpenChange={next => { if (!next) close() }}>
          <DialogContent
            bare
            showCloseButton={false}
            aria-labelledby={id}
            aria-describedby={id + '-filename'}
            overlayClassName="bg-[rgb(12_26_55_/_28%)]"
            className="preview-revision-dialog z-50 fixed inset-0"
            data-mode={mode}
          >
          <header>
            <h2 id={id}>{t(mode === 'feedback' ? 'previewRevision.action' : 'previewRevision.previous')}</h2>
            <IconButton type="button" aria-label={t('filePreview.closeTitle')} onClick={close}>
              <XIcon size={16} />
            </IconButton>
          </header>
          <p id={id + '-filename'}>{name}</p>
          {mode === 'previous' && previous && (
            'workbook' in previous
              ? <SpreadsheetPreview name={name} extension="xlsx" content={null} truncated={false} workbook={previous.workbook} />
              : 'renderedHtml' in previous
              ? <iframe aria-label={name} sandbox="" srcDoc={previous.renderedHtml} />
              : <>
                  <pre>{previous.text}</pre>
                  {previous.truncated && <p>{t('filePreview.truncated')}</p>}
                </>
          )}
          {mode === 'feedback' && onRequestRevision && (
            <form onSubmit={event => {
              event.preventDefault()
              void submit()
            }}>
              {quote && (
                <div className="preview-revision-quote">
                  <blockquote>{quote}</blockquote>
                  <IconButton type="button" disabled={saving} aria-label={t('previewRevision.removeQuote')} onClick={() => { setQuote(''); input.current?.focus() }}>
                    <XIcon size={14} />
                  </IconButton>
                </div>
              )}
              <label htmlFor={`${id}-input`}>
                {t(quote ? 'previewRevision.selectionFeedback' : 'previewRevision.fileFeedback')}
              </label>
              <Textarea
                ref={input}
                id={`${id}-input`}
                rows={4}
                value={feedback}
                required
                readOnly={saving}
                maxLength={feedbackLimit}
                onChange={event => setFeedback(event.currentTarget.value)}
              />
              {storageError && <p role="alert">{t('previewRevision.storageError')}</p>}
              <div className="confirm-actions">
                <Button bare type="button" className="settings-action" onClick={close}>{t('common.cancel')}</Button>
                <Button bare type="submit" className="settings-action settings-primary" aria-busy={saving} disabled={saving || !feedback.trim()}>
                  {t('previewRevision.add')}
                </Button>
              </div>
            </form>
          )}
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
