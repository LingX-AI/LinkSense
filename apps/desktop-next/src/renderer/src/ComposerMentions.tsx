import { Popover, PopoverContent, POPOVER_SURFACE_CLASS } from '@/components/ui/popover'
import { isolateHistory } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import { ArrowLeft, ChevronRight, File, Folder } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { cloudMentionIndex, cloudMentionResultsFromIndex } from './cloudFilePresentation'
import { sideChatMentionLimit } from '../../shared/project-mentions'
import type { Message, ProjectFileSearchResult } from '../../shared/protocol'
import type { MentionSpan } from './taskDrafts'
import { COMPOSER_HEADING_BASE, COMPOSER_LIST_SCROLL } from './composerClasses'
import { composerShortcut } from './useComposer'
import { cn } from '@/lib/utils'
import {
  completeMention, findMentionTrigger, mapSpans, mentionSpans, setMentionSpans, type MentionTrigger,
} from './ComposerMentionPresentation'
import { Button, IconButton } from '@/components/ui/button'


const MENTION_PANEL_CLASS = cn(POPOVER_SURFACE_CLASS, 'composer-mention-panel flex flex-col min-w-0 w-[min(560px,var(--anchor-width,95vw),var(--available-width,95vw))] max-w-[var(--available-width,95vw)] overflow-hidden')
const MENTION_UP_CLASS = `composer-command-heading composer-mention-up ${COMPOSER_HEADING_BASE} hover:bg-hover [&>svg]:flex-none [&_span]:overflow-hidden [&_span]:text-ellipsis [&_span]:whitespace-nowrap`
const MENTION_LIST_CLASS = `composer-mention-list ${COMPOSER_LIST_SCROLL}`
const MENTION_ROW_CLASS = 'composer-mention-row flex rounded-[7px]'
const MENTION_BROWSE_CLASS = 'composer-mention-browse grid place-items-center flex-[0_0_32px] rounded-md hover:bg-[color-mix(in_srgb,currentColor_16%,transparent)]'
const MENTION_CLASS = 'composer-mention flex min-w-0 items-center gap-2 w-full min-h-7 px-[9px] py-[3px] rounded-[7px] text-left text-[14px] [&>svg]:flex-none [&_span]:overflow-hidden [&_span]:text-ellipsis [&_span]:whitespace-nowrap [&_small]:overflow-hidden [&_small]:text-ellipsis [&_small]:whitespace-nowrap [&_small]:flex-none [&_small]:max-w-[45%] [&_small]:text-muted [&_small]:text-xs'
const MENTION_STATUS_CLASS = 'composer-mention-status px-[9px] py-2 text-muted text-xs'

export type MentionWorkspace =
  | { location: 'local'; taskId: string }
  | { location: 'cloud'; taskId: string; messages: readonly Message[] }

export interface ComposerMentionProps {
  workspace: MentionWorkspace | null
  mentions?: MentionSpan[]
  onMentionsChange: (spans: MentionSpan[] | undefined) => void
}

export function useComposerMentions({ text, input, workspace, mentions, onMentionsChange, sideChat }: ComposerMentionProps & {
  text: string
  input: RefObject<HTMLElement | null>
  sideChat?: boolean
}) {
  const taskId = workspace?.taskId
  const messages = workspace?.location === 'cloud' ? workspace.messages : undefined
  const { t } = useTranslation()
  const listId = useId()
  const selectedRow = useRef<HTMLButtonElement>(null)
  const requestId = useRef(0)
  const cache = useRef(new Map<string, ProjectFileSearchResult[]>())
  const [draft, setDraft] = useState<{ text: string; taskId: string; trigger: MentionTrigger } | null>(null)
  const [matches, setMatches] = useState<{ trigger: MentionTrigger; items: ProjectFileSearchResult[] }>()
  const [pending, setPending] = useState(false)
  const [searchError, setSearchError] = useState(false)
  const [index, setActive] = useState(0)
  const trigger = draft?.text === text && draft.taskId === taskId ? draft.trigger : null
  const cloudIndex = useMemo(() => messages && taskId && trigger ? cloudMentionIndex(taskId, messages) : null, [messages, taskId, trigger])
  const cloudItems = useMemo(() => cloudIndex && trigger
    ? cloudMentionResultsFromIndex(cloudIndex, trigger.query) : null, [cloudIndex, trigger])
  const items = cloudItems ?? (trigger && matches?.trigger === trigger ? matches.items : [])
  const active = index < items.length ? index : 0
  const localSearchVisible = !messages && !!trigger && (pending || searchError || matches?.trigger === trigger)
  const open = items.length > 0 || localSearchVisible
  const folder = trigger?.query.slice(0, trigger.query.lastIndexOf('/') + 1) ?? ''
  const parent = folder.slice(0, folder.lastIndexOf('/', folder.length - 2) + 1)

  useEffect(() => {
    if (!trigger || !taskId || messages) {
      setPending(false)
      setSearchError(false)
      return
    }
    let cancelled = false
    const currentRequest = ++requestId.current
    const cacheKey = taskId + '\0' + trigger.query
    const cached = cache.current.get(cacheKey)
    if (cached) {
      setMatches({ trigger, items: cached })
      setPending(false)
      setSearchError(false)
      return
    }
    setPending(true)
    setSearchError(false)
    const timer = window.setTimeout(() => {
      void window.linksense.searchProjectFiles(taskId, trigger.query).then(result => {
        if (cancelled || currentRequest !== requestId.current) return
        cache.current.set(cacheKey, result)
        setMatches({ trigger, items: result })
        setPending(false)
      }).catch(() => {
        if (cancelled || currentRequest !== requestId.current) return
        setMatches({ trigger, items: [] })
        setPending(false)
        setSearchError(true)
      })
    }, trigger.query && !trigger.query.endsWith('/') ? 90 : 0)
    return () => {
      cancelled = true
      requestId.current += 1
      window.clearTimeout(timer)
    }
  }, [taskId, trigger, messages])

  useEffect(() => {
    selectedRow.current?.scrollIntoView({ block: 'nearest' })
  }, [active, matches, cloudItems])

  function close() {
    setDraft(null)
  }

  function update(value: string, from: number, to: number, spans: MentionSpan[]) {
    if (!taskId || (sideChat && spans.length >= sideChatMentionLimit)) return close()
    const next = findMentionTrigger(value, from, to)
    if (!next || spans.some(span => span.from < next.end && span.to > next.start)) return close()
    if (trigger && text === value && trigger.start === next.start && trigger.end === next.end &&
      trigger.query === next.query) return
    setActive(0)
    setDraft({ text: value, taskId, trigger: next })
  }

  function browse(prefix: string) {
    const view = input.current && EditorView.findFromDOM(input.current)
    if (!trigger || !view || view.state.doc.toString() !== text) return
    // Keep the path editable. Only choose() creates an attachment.
    const from = trigger.start + 1
    view.dispatch({
      changes: { from, to: trigger.end, insert: prefix },
      selection: { anchor: from + prefix.length }, scrollIntoView: true,
      annotations: isolateHistory.of('full'),
    })
    view.focus()
  }

  function choose(item: ProjectFileSearchResult) {
    const view = input.current && EditorView.findFromDOM(input.current)
    if (!trigger || !view || view.state.doc.toString() !== text) return
    const edit = completeMention(text, trigger, item)
    const from = trigger.start
    const to = edit.caret - 1
    const insert = edit.text.slice(from, edit.text.length - (text.length - trigger.end))
    const changes = view.state.changes({ from, to: trigger.end, insert })
    const spans = mapSpans(view.state.field(mentionSpans), changes)
    spans.push({ from, to })
    view.dispatch({
      changes, selection: { anchor: edit.caret }, scrollIntoView: true,
      effects: setMentionSpans.of(spans.sort((a, b) => a.from - b.from)),
      annotations: isolateHistory.of('full'),
    })
    close()
    view.focus()
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>): boolean {
    if (!trigger) return false
    const key = composerShortcut(event.nativeEvent)
    const atEnd = trigger.start + 1 + trigger.query.length === trigger.end
    if (key === 'Escape') close()
    else if (key === 'ArrowLeft' && atEnd && folder && trigger.query === folder) browse(parent)
    else if (!items.length) {
      const unresolved = !messages && !searchError && (pending || matches?.trigger !== trigger)
      if (unresolved && (key === 'Enter' || key === 'Tab')) {
        event.preventDefault()
        event.stopPropagation()
        return true
      }
      return false
    }
    else if (!open) {
      // Don't send an unfinished path while its candidates are still loading.
      if (messages || key !== 'Enter' || matches?.trigger === trigger) return false
    } else if (key === 'ArrowDown' || key === 'ArrowUp') {
      const step = key === 'ArrowDown' ? 1 : -1
      setActive((active + step + items.length) % items.length)
    } else if (key === 'ArrowRight' && atEnd && items[active].directory) browse(items[active].path + '/')
    else if ((key === 'Enter' || key === 'Tab') && items[active]) choose(items[active])
    else return false
    event.preventDefault()
    event.stopPropagation()
    return true
  }

  const panel = trigger && open && (
    <Popover open onOpenChange={(next, details) => {
      if (!next && !(details.event.target instanceof Node && input.current?.contains(details.event.target))) close()
    }}>
      <PopoverContent bare anchor={() => {
        const field = input.current
        if (!field) return null
        return { contextElement: field, getBoundingClientRect() {
          const point = EditorView.findFromDOM(field)?.coordsAtPos(trigger.start, 1)
          const bounds = field.getBoundingClientRect()
          return point ? new DOMRect(point.left, point.top, bounds.width, point.bottom - point.top) : bounds
        } }
      }} side="top" align="start" sideOffset={9} collisionPadding={10}
        collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}
        className={MENTION_PANEL_CLASS}
        initialFocus={false} finalFocus={false}>
            {folder && <IconButton bare type="button" tabIndex={-1} className={MENTION_UP_CLASS}
              aria-label={t('workspace.up')} aria-keyshortcuts="ArrowLeft"
              onMouseDown={event => event.preventDefault()} onClick={() => browse(parent)}>
              <ArrowLeft size={14} aria-hidden="true" /><span>{folder}</span>
            </IconButton>}
            <div id={listId} className={MENTION_LIST_CLASS} role="listbox" aria-label={t('chat.composer.mentionsAria')} aria-busy={pending}>
              {items.map((item, index) => {
                const selected = index === active
                const Icon = item.directory ? Folder : File
                const hint = !folder && item.path.slice(0, Math.max(0, item.path.lastIndexOf('/')))
                return <div key={item.path} className={MENTION_ROW_CLASS} role="presentation"
                  onMouseDown={event => event.preventDefault()} onMouseMove={() => setActive(index)}>
                  <Button bare id={`${listId}-${index}`} ref={selected ? selectedRow : undefined}
                    type="button" role="option" tabIndex={-1} aria-selected={selected} className={MENTION_CLASS}
                    onClick={() => choose(item)}>
                    <Icon size={15} aria-hidden="true" />
                    <span>{item.name}</span>
                    {hint && <small>{hint}</small>}
                  </Button>
                  {item.directory && <IconButton bare type="button" className={MENTION_BROWSE_CLASS} tabIndex={-1}
                    aria-label={t('chat.composer.browseFolder', { name: item.name })} aria-keyshortcuts="ArrowRight"
                    onClick={() => browse(item.path + '/')}>
                    <ChevronRight size={15} aria-hidden="true" />
                  </IconButton>}
                </div>
              })}
            </div>
            {pending && <div className={MENTION_STATUS_CLASS} role="status">{t('chat.composer.loadingMentions')}</div>}
            {!pending && searchError && <div className={MENTION_STATUS_CLASS} role="alert">{t('chat.composer.mentionsError')}</div>}
            {!pending && !searchError && !items.length && <div className={MENTION_STATUS_CLASS} role="status">{t('chat.composer.noMentions')}</div>}
      </PopoverContent>
    </Popover>
  )

  return {
    panel, close, update, handleKeyDown, mentions, onMentionsChange,
    controls: open ? listId : undefined,
    activeDescendant: open ? `${listId}-${active}` : undefined,
  }
}

export type ComposerMentionController = ReturnType<typeof useComposerMentions>
