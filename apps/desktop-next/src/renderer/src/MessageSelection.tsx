import { useEffect, useEffectEvent, useState, type RefObject } from 'react'
import { Popover } from '@base-ui/react/popover'
import { MessageSquarePlus, Quote, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { quoteLimit, quoteNoteLimit, type DraftQuote } from './promptQuotes'
import './messageSelection.css'

export type SideChatSource = { messageId: string; text: string }
type SelectionAnchor = SideChatSource & { rect: DOMRect; element: HTMLElement }

function QuoteForm({ text, initialNote = '', save, onAdd }: {
  text: string
  initialNote?: string
  save?: boolean
  onAdd: (note: string) => void
}) {
  const { t } = useTranslation()
  const [note, setNote] = useState(initialNote)
  return (
    <form className="quote-form" onSubmit={event => {
      event.preventDefault()
      event.stopPropagation()
      onAdd(note.trim())
    }}>
      <blockquote dir="auto">{text}</blockquote>
      <textarea autoFocus rows={2} placeholder={t('conversationActions.note')} aria-label={t('conversationActions.note')}
        value={note} maxLength={quoteNoteLimit} onChange={event => setNote(event.currentTarget.value)} />
      <button type="submit" className="settings-action settings-primary">
        {t(save ? 'conversationActions.save' : 'conversationActions.add')}
      </button>
    </form>
  )
}

export function MessageSelection({ scroller, onQuote, onSideChat }: {
  scroller: RefObject<HTMLDivElement | null>
  onQuote?: (quote: DraftQuote) => void
  onSideChat?: (source: SideChatSource) => void
}) {
  const { t } = useTranslation()
  const [anchor, setAnchor] = useState<SelectionAnchor | null>(null)
  const [editing, setEditing] = useState(false)
  const readSelection = useEffectEvent((event: Event) => {
    if (editing || event.target instanceof Element && event.target.closest('.message-selection-popup')) return
    const selection = document.getSelection()
    const root = scroller.current
    const from = selection?.anchorNode?.parentElement?.closest<HTMLElement>('.md, .bubble')
    const to = selection?.focusNode?.parentElement
    const messageId = from?.closest<HTMLElement>('[data-message-id]')?.dataset.messageId
    if (!root || !selection || selection.isCollapsed || !from || !to || !root.contains(from) || !messageId ||
        to.closest('[data-message-id]') !== from.closest('[data-message-id]')) {
      setAnchor(null)
      return
    }
    const text = selection.toString().trim().slice(0, quoteLimit)
    if (!text) {
      setAnchor(null)
      return
    }
    const rect = selection.getRangeAt(0).getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) setAnchor({ messageId, text, rect, element: from })
  })
  useEffect(() => {
    const root = scroller.current
    if (!root) return
    const update = (event: Event) => readSelection(event)
    const onScroll = () => { setAnchor(null); setEditing(false) }
    document.addEventListener('pointerup', update)
    root.addEventListener('keyup', update)
    root.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      document.removeEventListener('pointerup', update)
      root.removeEventListener('keyup', update)
      root.removeEventListener('scroll', onScroll)
    }
  }, [scroller])
  const close = () => {
    setAnchor(null)
    setEditing(false)
    if (anchor?.element.contains(document.getSelection()?.anchorNode ?? null))
      document.getSelection()?.removeAllRanges()
  }
  if (!anchor) return null
  const { element, rect, messageId, text } = anchor
  return (
    <Popover.Root open onOpenChange={open => { if (!open) close() }}>
      <Popover.Portal>
        <Popover.Positioner className="menu-position" anchor={{ contextElement: element, getBoundingClientRect: () => rect }}
          side="top" sideOffset={8} collisionPadding={12}>
          <Popover.Popup className="popover message-selection-popup" initialFocus={false} finalFocus={false}>
            {editing ? <QuoteForm text={text} onAdd={note => {
              onQuote?.({ id: crypto.randomUUID(), text, note })
              close()
            }} /> : <div className="selection-actions" onMouseDown={event => event.preventDefault()}>
              {onSideChat && !messageId.includes('optimistic-') && !messageId.startsWith('cloud-local-') &&
                <button type="button" onClick={() => { onSideChat({ messageId, text }); close() }}>
                  <MessageSquarePlus size={14} aria-hidden="true" />{t('conversationActions.askSide')}
                </button>}
              {onQuote && <button type="button" onClick={() => setEditing(true)}>
                <Quote size={14} aria-hidden="true" />{t('conversationActions.quote')}
              </button>}
            </div>}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}

function QuoteDraftRow({ quote, onChange, onRemove }: {
  quote: DraftQuote
  onChange: (next: DraftQuote) => void
  onRemove: () => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <div className="quote-draft-row">
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger className="quote-draft-trigger" aria-label={t('conversationActions.note')}>
          <Quote size={14} aria-hidden="true" /><bdi>{quote.text}</bdi>
          {quote.note && <span className="quote-draft-note">{quote.note}</span>}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner className="menu-position" side="top" align="start" sideOffset={6} collisionPadding={12}>
            <Popover.Popup className="popover message-selection-popup">
              <QuoteForm text={quote.text} initialNote={quote.note} save onAdd={note => {
                onChange({ ...quote, note })
                setOpen(false)
              }} />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      <button className="icon-btn small" type="button" aria-label={t('conversationActions.remove')}
        onClick={onRemove}><X size={13} aria-hidden="true" /></button>
    </div>
  )
}

export function QuoteDrafts({ quotes, onChange }: {
  quotes: DraftQuote[]
  onChange: (value: DraftQuote[]) => void
}) {
  if (!quotes.length) return null
  return <div className="quote-drafts">{quotes.map(quote => (
    <QuoteDraftRow key={quote.id} quote={quote}
      onChange={next => onChange(quotes.map(item => item.id === next.id ? next : item))}
      onRemove={() => onChange(quotes.filter(item => item.id !== quote.id))} />
  ))}</div>
}
