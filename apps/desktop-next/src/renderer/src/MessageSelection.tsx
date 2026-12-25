import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ChevronDown, MessageSquarePlus, Quote, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  quoteContentElement, quoteMessageElement, quoteSourceFromRange, useDraftQuoteHighlights,
} from './draftQuoteHighlights'
import { quoteLimit, quoteNoteLimit, type DraftQuote } from './promptQuotes'
import './messageSelection.css'
import { Button, IconButton } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

export type SideChatSource = { messageId: string; text: string }
type SelectionAnchor = SideChatSource & {
  rect: DOMRect
  element: HTMLElement
  range: Range
  source?: DraftQuote['source']
}
const quoteHighlightName = 'linksense-quote-selection'

export function SentQuote({ text }: { text: string }) {
  const { t } = useTranslation()
  return <details className="sent-quote">
    <summary>
      <Quote size={13} aria-hidden="true" />
      <span className="sent-quote-preview">{text}</span>
      <span className="sent-quote-label">{t('conversationActions.quote')}</span>
      <ChevronDown size={13} className="sent-quote-chevron" aria-hidden="true" />
    </summary>
    <blockquote dir="auto">{text}</blockquote>
  </details>
}

function QuoteForm({ text, initialNote = '', onAdd }: {
  text: string
  initialNote?: string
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
      <Input bare autoFocus type="text" placeholder={t('conversationActions.note')} aria-label={t('conversationActions.note')}
        value={note} maxLength={quoteNoteLimit} onChange={event => setNote(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
          event.preventDefault()
          event.currentTarget.form?.requestSubmit()
        }} />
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
  const pendingOpen = useRef<number | undefined>(undefined)
  const readSelection = useEffectEvent((event: Event) => {
    if (editing || event.target instanceof Element && event.target.closest('.message-selection-popup')) return
    const selection = document.getSelection()
    const root = scroller.current
    const range = selection && !selection.isCollapsed ? selection.getRangeAt(0) : null
    const message = quoteMessageElement(range?.startContainer ?? null)
    const endMessage = quoteMessageElement(range?.endContainer ?? null)
    const startContent = quoteContentElement(range?.startContainer ?? null)
    const endContent = quoteContentElement(range?.endContainer ?? null)
    const element = startContent ?? endContent
    const messageId = message?.dataset.messageId
    if (!root || !selection || !range || !message || endMessage !== message || !messageId || !element ||
        !root.contains(message)) {
      setAnchor(null)
      return
    }
    const text = selection.toString().trim().slice(0, quoteLimit)
    if (!text) {
      setAnchor(null)
      return
    }
    const contentRange = range.cloneRange()
    if (!startContent) contentRange.setStart(element, 0)
    else if (!endContent) contentRange.setEnd(element, element.childNodes.length)
    const rect = contentRange.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      setAnchor({
        messageId,
        text,
        rect,
        element,
        range: contentRange,
        source: quoteSourceFromRange(contentRange, messageId),
      })
    }
  })
  useEffect(() => {
    const root = scroller.current
    if (!root) return
    let scrollFrame: number | undefined
    const cancelPendingOpen = () => window.clearTimeout(pendingOpen.current)
    const update = (event: Event) => {
      cancelPendingOpen()
      if (event.type === 'pointerup') {
        // The click ending this gesture would otherwise dismiss the newly mounted popover.
        pendingOpen.current = window.setTimeout(() => readSelection(event), 0)
        return
      }
      readSelection(event)
    }
    const onScroll = () => {
      cancelPendingOpen()
      if (scrollFrame !== undefined) return
      scrollFrame = window.requestAnimationFrame(() => {
        scrollFrame = undefined
        setAnchor(current => {
          if (!current) return current
          if (!current.range.startContainer.isConnected) return null
          const rect = current.range.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0 ? { ...current, rect } : current
        })
      })
    }
    document.addEventListener('pointerup', update)
    root.addEventListener('keyup', update)
    root.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      cancelPendingOpen()
      if (scrollFrame !== undefined) window.cancelAnimationFrame(scrollFrame)
      document.removeEventListener('pointerup', update)
      root.removeEventListener('keyup', update)
      root.removeEventListener('scroll', onScroll)
    }
  }, [scroller])
  useEffect(() => {
    if (!anchor || !anchor.range.startContainer.isConnected ||
        !('highlights' in CSS) || typeof Highlight === 'undefined') return
    const highlight = new Highlight(anchor.range)
    CSS.highlights.set(quoteHighlightName, highlight)
    return () => {
      if (CSS.highlights.get(quoteHighlightName) === highlight) CSS.highlights.delete(quoteHighlightName)
    }
  }, [anchor])
  const close = (preserveSelection = false) => {
    setAnchor(null)
    setEditing(false)
    if (!preserveSelection && anchor?.element.contains(document.getSelection()?.anchorNode ?? null))
      document.getSelection()?.removeAllRanges()
  }
  if (!anchor) return null
  const { element, rect, messageId, text, source } = anchor
  return (
    <Popover open onOpenChange={(open, details) => {
      if (open) return
      const target = details.event.target
      const preserveSelection = details.reason === 'outside-press' && target instanceof Element &&
        Boolean(target.closest('.md, .bubble')) &&
        !target.closest('button, a, input, textarea, select, summary')
      close(preserveSelection)
    }}>
      <PopoverContent anchor={{ contextElement: element, getBoundingClientRect: () => rect }}
        side="top" align="start" sideOffset={8} collisionPadding={12}
        collisionBoundary={scroller.current ?? undefined}
        collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}
        className="message-selection-popup min-w-0 max-w-[min(320px,var(--available-width,95vw))] p-1 rounded-[10px] has-[.selection-actions]:w-max has-[.quote-form]:w-[min(320px,var(--available-width,95vw))]"
        initialFocus={false} finalFocus={false}>
            {editing ? <QuoteForm text={text} onAdd={note => {
              onQuote?.({ id: crypto.randomUUID(), text, note, ...(source ? { source } : {}) })
              close()
            }} /> : <div className="selection-actions" onMouseDown={event => event.preventDefault()}>
              {onSideChat && !messageId.includes('optimistic-') && !messageId.startsWith('cloud-local-') &&
                <Button bare type="button" onClick={() => { onSideChat({ messageId, text }); close() }}>
                  <MessageSquarePlus size={14} aria-hidden="true" />{t('conversationActions.askSide')}
                </Button>}
              {onQuote && <Button bare type="button" onClick={() => setEditing(true)}>
                <Quote size={14} aria-hidden="true" />{t('conversationActions.quote')}
              </Button>}
            </div>}
      </PopoverContent>
    </Popover>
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
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger className="quote-draft-trigger" aria-label={t('conversationActions.note')}>
          <Quote size={14} aria-hidden="true" /><bdi>{quote.text}</bdi>
          {quote.note && <span className="quote-draft-note">{quote.note}</span>}
        </PopoverTrigger>
        <PopoverContent side="top" align="start" sideOffset={6} collisionPadding={12}
          collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}
          className="message-selection-popup min-w-0 max-w-[min(320px,var(--available-width,95vw))] p-1 rounded-[10px] has-[.selection-actions]:w-max has-[.quote-form]:w-[min(320px,var(--available-width,95vw))]">
              <QuoteForm text={quote.text} initialNote={quote.note} onAdd={note => {
                onChange({ ...quote, note })
                setOpen(false)
              }} />
        </PopoverContent>
      </Popover>
      <IconButton size="small" type="button" aria-label={t('conversationActions.remove')}
        onClick={onRemove}><X size={13} aria-hidden="true" /></IconButton>
    </div>
  )
}

export function QuoteDrafts({ quotes, onChange, highlightName = 'linksense-draft-quotes' }: {
  quotes: DraftQuote[]
  onChange: (value: DraftQuote[]) => void
  highlightName?: string
}) {
  useDraftQuoteHighlights(quotes, highlightName)
  if (!quotes.length) return null
  return <div className="quote-drafts">{quotes.map(quote => (
    <QuoteDraftRow key={quote.id} quote={quote}
      onChange={next => onChange(quotes.map(item => item.id === next.id ? next : item))}
      onRemove={() => onChange(quotes.filter(item => item.id !== quote.id))} />
  ))}</div>
}
