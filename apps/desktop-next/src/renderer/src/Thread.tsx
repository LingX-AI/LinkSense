import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { TFunction } from 'i18next'
import { localRuntimeError } from './modelPresentation'
import { useTranslation } from 'react-i18next'
import type {
  Agent,
  ArtifactReference,
  Attachment,
  ElicitationResponse,
  Message,
  ProjectFileReference,
} from '../../shared/protocol'
import type { LinkSenseCloudFile } from '../../shared/linksense'
import type { PendingElicitation, PendingPermission } from './App'
import { ElicitationCard } from './ElicitationCard'
import { PermissionCard } from './PermissionCard'
import { MessageItem } from './Message'
import { RuntimeActivity } from './RuntimeActivity'
import { MessageSelection, type SideChatSource } from './MessageSelection'
import type { DraftQuote } from './promptQuotes'
import type { Part } from '../../shared/protocol'
import { IconArrowDown, IconArrowUp } from './icons'
import { buildThreadWindow, mapWindow, markHeight, messageAtHeight, type ThreadPosition } from './threadWindow'
import './threadWindow.css'

const ThreadMessage = memo(MessageItem)

interface Props {
  backgroundParts: Part[]
  messages: Message[]
  outputTokensByMessage?: ReadonlyMap<string, bigint>
  projectPath?: string | null
  agents: Agent[]
  busy: boolean
  permission: PendingPermission | null
  elicitation: PendingElicitation | null
  onPermission: (optionId: string | null) => void
  onElicitation: (response: ElicitationResponse) => void
  editingMessage: Message | null
  onEdit: (message: Message) => void
  onCancelEdit: () => void
  onSubmitEdit: (message: Message, text: string, attachments: Attachment[]) => Promise<boolean>
  onRetry: (message: Message) => void
  onContinue: () => void
  hideMessageActions?: boolean
  footerContent?: ReactNode
  visible?: boolean
  savedScrollTop?: ThreadPosition
  onRememberScroll?: (position: ThreadPosition | null) => void
  onOpenArtifact?: (artifact: ArtifactReference) => void
  onOpenFile?: (reference: ProjectFileReference) => void
  onOpenCloudFile?: (file: LinkSenseCloudFile) => void
  onAddReview?: (request: string) => void
  onOpenChanges?: (messageId: string, path: string | undefined, trigger: HTMLButtonElement) => void
  onQuote?: (quote: DraftQuote) => void
  onSideChat?: (source: SideChatSource) => void
  /** Shown instead of the list while there are no messages. */
  empty: ReactNode
}

const compact = (value: string, fallback: string, preserveLines = false) => {
  const text = preserveLines
    ? value
        .replace(/\r/g, '')
        .replace(/[*_`]/g, '')
        .replace(/^\s*[-+]\s+/gm, '• ')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    : value.replace(/\s+/g, ' ').trim()
  if (!text) return fallback
  const limit = preserveLines ? 220 : 110
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

function messageSummary(
  message: Message,
  t: TFunction,
  preserveLines = false,
): string {
  const messageLabel = t('chat.thread.message')
  if (message.role === 'assistant' && message.status !== 'streaming') {
    const lastToolIndex = message.parts.findLastIndex((part) => part?.type === 'tool_call')
    if (lastToolIndex >= 0) {
      for (let index = lastToolIndex + 1; index < message.parts.length; index += 1) {
        const part = message.parts[index]
        if (part?.type === 'text') {
          return compact(part.text, messageLabel, preserveLines)
        }
        if (part?.type === 'error') return localRuntimeError(part.message, t)
      }
    }
  }
  for (const part of message.parts) {
    if (!part) continue
    if (part.type === 'text') {
      return compact(part.text, messageLabel, preserveLines)
    }
    if (part.type === 'file') return part.name
    if (part.type === 'image') return t('chat.thread.imageAttachment')
    if (part.type === 'tool_call') return part.title
    if (part.type === 'error') return localRuntimeError(part.message, t)
    if (part.type === 'thought') {
      return compact(part.text, t('chat.thread.thinking'), preserveLines)
    }
  }
  return message.status === 'streaming'
    ? t('chat.thread.working')
    : messageLabel
}

function ThreadMap({ turns, messages, active, onJump }: {
  turns: number[]
  messages: Message[]
  active: number
  onJump: (id: string) => void
}) {
  const { t } = useTranslation()
  const track = useRef<HTMLDivElement>(null)
  const [first, setFirst] = useState(0)
  const [focus, setFocus] = useState<number | null>(null)
  const focusRequest = useRef<number | null>(null)
  const [hover, setHover] = useState<{ index: number; top: number } | null>(null)
  const selected = hover?.index ?? active
  const hovered = hover ? messages[turns[hover.index]] : undefined
  const reply = hover ? messages[turns[hover.index] + 1] : undefined
  const show = (index: number, node: HTMLButtonElement) => {
    setHover({ index, top: node.offsetTop - (track.current?.scrollTop ?? 0) + node.offsetHeight / 2 })
  }
  useLayoutEffect(() => {
    const list = track.current
    if (!list || !list.clientHeight) return
    const target = focusRequest.current
    if (target === null && (list.contains(document.activeElement) || list.matches(':hover'))) return
    const top = (target ?? active) * markHeight
    if (top < list.scrollTop || top + markHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = top - list.clientHeight / 2
      setFirst(Math.floor(list.scrollTop / markHeight))
    }
    if (target !== null) {
      focusRequest.current = null
      list.querySelector<HTMLButtonElement>('[data-turn="' + target + '"]')?.focus({ preventScroll: true })
    }
  }, [active, turns.length, focus])
  return (
    <nav className="conversation-minimap thread-window-map" aria-label={t('chat.thread.conversationMap')}>
      <div
        className="conversation-minimap-track"
        ref={track}
        onScroll={event => setFirst(Math.floor(event.currentTarget.scrollTop / markHeight))}
        onWheel={() => setHover(null)}
        onKeyDown={event => {
          const current = event.target instanceof HTMLElement ? Number(event.target.dataset.turn) : NaN
          if (!Number.isInteger(current)) return
          let next: number
          switch (event.key) {
            case 'Home': next = 0; break
            case 'End': next = turns.length - 1; break
            case 'ArrowUp': next = current - 1; break
            case 'ArrowDown': next = current + 1; break
            case 'PageUp': next = current - 12; break
            case 'PageDown': next = current + 12; break
            default: return
          }
          event.preventDefault()
          const target = Math.max(0, Math.min(turns.length - 1, next))
          if (current !== target) {
            focusRequest.current = target
            setFocus(target)
          }
        }}
      >
        {mapWindow(turns.length, first, active, focus).map(index => {
          const message = messages[turns[index]]
          const distance = Math.abs(index - selected)
          const classes = ['conversation-minimap-mark']
          if (index === active) classes.push('is-active')
          if (index === hover?.index) classes.push('is-hovered')
          if (distance === 1 || distance === 2) classes.push('is-near-' + distance)
          return (
            <button
              key={message.id}
              type="button"
              data-turn={index}
              tabIndex={index === (focus !== null && focus < turns.length ? focus : active) ? 0 : -1}
              style={{ top: index * markHeight, height: markHeight }}
              data-tooltip-ignore="true"
              className={classes.join(' ')}
              aria-label={t('chat.thread.jumpToTurn', { title: messageSummary(message, t) })}
              aria-current={index === active ? 'location' : undefined}
              onPointerEnter={event => show(index, event.currentTarget)}
              onPointerLeave={() => setHover(null)}
              onFocus={event => { setFocus(index); show(index, event.currentTarget) }}
              onBlur={() => { setFocus(null); setHover(null) }}
              onClick={() => onJump(message.id)}
            >
              <span className="conversation-minimap-line" />
            </button>
          )
        })}
        <div aria-hidden="true" style={{ height: turns.length * markHeight }} />
      </div>
      {hover && hovered && (
        <span className="conversation-minimap-tooltip" style={{ top: hover.top }} aria-hidden="true">
          <strong>{messageSummary(hovered, t)}</strong>
          <span>{reply?.role === 'assistant' ? messageSummary(reply, t, true) : t('chat.thread.waiting')}</span>
        </span>
      )}
    </nav>
  )
}

export function Thread({
  backgroundParts,
  messages,
  outputTokensByMessage,
  projectPath,
  agents,
  busy,
  permission,
  elicitation,
  onPermission,
  onElicitation,
  editingMessage,
  onEdit,
  onCancelEdit,
  onSubmitEdit,
  onRetry,
  onContinue,
  hideMessageActions = false,
  footerContent,
  visible = true,
  savedScrollTop,
  onRememberScroll,
  onOpenArtifact,
  onOpenFile,
  onOpenCloudFile,
  onAddReview,
  onOpenChanges,
  onQuote,
  onSideChat,
  empty,
}: Props) {
  const { t } = useTranslation()
  // Inline callbacks from the two hosts change on every delta. Stable dispatchers keep
  // completed rows memoized while clicks still use the current task and permissions.
  const handlers = { onEdit, onCancelEdit, onSubmitEdit, onRetry, onContinue, onOpenArtifact, onOpenFile, onOpenCloudFile, onOpenChanges, onSideChat }
  const current = useRef(handlers)
  useLayoutEffect(() => { current.current = handlers })
  const canOpenChanges = Boolean(onOpenChanges)
  const canOpenSideChat = Boolean(onSideChat)
  const actions = useMemo<typeof handlers>(() => ({
    onEdit: message => current.current.onEdit(message),
    onCancelEdit: () => current.current.onCancelEdit(),
    onSubmitEdit: (message, text, files) => current.current.onSubmitEdit(message, text, files),
    onRetry: message => current.current.onRetry(message),
    onContinue: () => current.current.onContinue(),
    onOpenArtifact: file => current.current.onOpenArtifact?.(file),
    onOpenFile: file => current.current.onOpenFile?.(file),
    onOpenCloudFile: file => current.current.onOpenCloudFile?.(file),
    onOpenChanges: canOpenChanges ? (...args) => current.current.onOpenChanges?.(...args) : undefined,
    onSideChat: canOpenSideChat ? source => current.current.onSideChat?.(source) : undefined,
  }), [canOpenChanges, canOpenSideChat])
  const waiting = Boolean(permission || elicitation || footerContent)
  const ref = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const nodes = useRef(new Map<string, HTMLDivElement>())
  const rememberNode = useCallback((node: HTMLDivElement | null) => {
    const id = node?.dataset.messageId
    if (!node || !id) return
    nodes.current.set(id, node)
    return () => { nodes.current.delete(id) }
  }, [])
  const stick = useRef(!savedScrollTop)
  const positioned = useRef(false)
  const previousCount = useRef(0)
  const lastTop = useRef(0)
  const pending = useRef<ThreadPosition | undefined>(savedScrollTop)
  const restoreTimer = useRef<number | undefined>(undefined)
  const [showJump, setShowJump] = useState(false)
  const [activeTurn, setActiveTurn] = useState(-1)
  const [pages, setPages] = useState(() => new Set(savedScrollTop ? [savedScrollTop.firstId, savedScrollTop.id] : []))

  const { rows, turns } = useMemo(() => {
    const requested = editingMessage ? new Set(pages).add(editingMessage.id) : pages
    return buildThreadWindow(messages, requested)
  }, [messages, pages, editingMessage])

  const releaseAnchor = useCallback(() => {
    if (pending.current) nodes.current.get(pending.current.id)?.removeAttribute('data-thread-anchor')
    pending.current = undefined
    window.clearTimeout(restoreTimer.current)
    restoreTimer.current = undefined
  }, [])

  function reveal(id: string, position: ThreadPosition) {
    releaseAnchor()
    stick.current = false
    pending.current = position
    setPages(previous => new Set(previous).add(id).add(position.id))
  }

  function readPosition(scroller: HTMLDivElement): ThreadPosition | undefined {
    if (!rows.length) return
    const origin = scroller.getBoundingClientRect().top
    const top = (index: number) => (nodes.current.get(messages[rows[index].index].id)?.getBoundingClientRect().top ?? origin) - origin
    let index = messageAtHeight(rows.length, 0, top)
    const current = nodes.current.get(messages[rows[index].index].id)
    if (index + 1 < rows.length && current && current.getBoundingClientRect().bottom < origin) index += 1
    const row = rows[index]
    return { firstId: messages[rows[0].index].id, id: messages[row.index].id, offset: top(index) }
  }

  function measure(scroller: HTMLDivElement, userScroll = false) {
    if (!visible || !positioned.current || scroller.clientHeight === 0) return
    const upward = scroller.scrollTop < lastTop.current
    lastTop.current = scroller.scrollTop
    if (turns.length < 2 || scroller.scrollHeight - scroller.clientHeight <= 240) {
      setActiveTurn(-1)
    } else {
      const probe = scroller.getBoundingClientRect().top + Math.min(scroller.clientHeight * 0.35, 240)
      const row = messageAtHeight(rows.length, probe, index =>
        nodes.current.get(messages[rows[index].index].id)?.getBoundingClientRect().top ?? probe)
      setActiveTurn(Math.max(0, rows[row]?.turn ?? 0))
    }
    if (pending.current) return
    stick.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80
    setShowJump(!stick.current)
    const position = stick.current ? undefined : readPosition(scroller)
    onRememberScroll?.(position ?? null)
    const gap = rows[0]?.gap
    if (userScroll && position && gap && upward && scroller.scrollTop < 80) {
      reveal(gap.loadId, position)
    }
  }

  const finishPlacement = useEffectEvent(() => {
    releaseAnchor()
    if (ref.current) measure(ref.current)
  })

  // Intrinsic heights change as content-visibility lays out newly revealed rows.
  // Correct by the actual message offset, never by the height of a concurrent live reply.
  const place = useEffectEvent(() => {
    const el = ref.current
    if (!el || !visible || !positioned.current || !el.clientHeight) return
    const anchor = pending.current
    const node = anchor && nodes.current.get(anchor.id)
    if (anchor && node) {
      // A negative offset can be deeper than the intrinsic placeholder height.
      if (restoreTimer.current === undefined) {
        node.dataset.threadAnchor = ''
        onRememberScroll?.(anchor)
        restoreTimer.current = window.setTimeout(finishPlacement, 250)
      }
      const delta = node.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset
      if (Math.abs(delta) >= 0.5) el.scrollTop += delta
      setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight >= 80)
    } else {
      if (anchor) {
        releaseAnchor()
        stick.current = true
      }
      if (stick.current) el.scrollTop = el.scrollHeight
    }
    measure(el)
  })

  useEffect(() => () => {
    window.clearTimeout(restoreTimer.current)
    restoreTimer.current = undefined
  }, [])

  // The observer below handles height changes. Don't force a layout for each token.
  const count = messages.length
  const tailId = messages.at(-1)?.id
  const newTurn = messages.at(-1)?.role === 'assistant' && messages.at(-2)?.role === 'user'
  useLayoutEffect(() => {
    if (!visible || !count) return
    const added = count > previousCount.current
    if (positioned.current && added && newTurn && stick.current) {
      releaseAnchor()
      stick.current = true
    }
    positioned.current = true
    previousCount.current = count
    place()
  }, [count, tailId, newTurn, waiting, pages, visible, releaseAnchor])

  const hasContent = messages.length > 0 || !!footerContent
  useLayoutEffect(() => {
    const scroller = ref.current
    const inner = innerRef.current
    if (!visible || !scroller || !inner) return
    const observer = new ResizeObserver(() => place())
    observer.observe(scroller)
    observer.observe(inner)
    return () => observer.disconnect()
  }, [hasContent, visible])

  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? id

  return (
    <div className="thread-shell">
      {visible && (onQuote || onSideChat) && <MessageSelection scroller={ref} onQuote={onQuote} onSideChat={onSideChat} />}
      <div
        className={messages.length ? 'thread' : 'thread thread-empty'}
        ref={ref}
        tabIndex={messages.length ? 0 : undefined}
        aria-busy={messages.some((message) => message.status === 'streaming')}
        onWheel={releaseAnchor}
        onTouchStart={releaseAnchor}
        onPointerDown={releaseAnchor}
        onKeyDown={releaseAnchor}
        onScroll={event => measure(event.currentTarget, true)}
      >
        {messages.length === 0 && !footerContent ? (
          empty
        ) : (
          <div className="thread-inner" ref={innerRef}>
            {rows.map(({ index, gap }) => {
              const m = messages[index]
              return (
                <Fragment key={m.id}>
                  {gap && (
                    <button
                      className="thread-window-more"
                      type="button"
                      onClick={event => {
                        const scroller = ref.current
                        const position = scroller && readPosition(scroller)
                        if (!position) return
                        if (event.detail === 0) scroller.focus({ preventScroll: true })
                        reveal(gap.loadId, position)
                      }}
                    >
                      {rows[0].index === index && <IconArrowUp size={15} />}
                      {t(rows[0].index === index ? 'threadWindow.earlier' : 'threadWindow.more', { remaining: gap.remaining })}
                    </button>
                  )}
                  <div
                    className="thread-message"
                    data-message-id={m.id}
                    ref={rememberNode}
                  >
                    <ThreadMessage
                      message={m}
                      outputTokens={outputTokensByMessage?.get(m.id)}
                      projectPath={projectPath}
                      busy={busy}
                      latest={index === messages.length - 1}
                      editing={editingMessage?.id === m.id}
                      waiting={waiting && m.status === 'streaming'}
                      hideMessageActions={hideMessageActions}
                      onAddReview={onAddReview}
                      {...actions}
                    />
                  </div>
                </Fragment>
              )
            })}
            <RuntimeActivity parts={backgroundParts} />
            {permission && (
              <PermissionCard
                key={permission.request.request_id}
                request={permission.request}
                agentName={name(permission.request.agent)}
                onChoose={onPermission}
              />
            )}
            {elicitation && (
              <ElicitationCard
                key={elicitation.request.request_id}
                request={elicitation.request}
                agentName={name(elicitation.request.agent)}
                onRespond={onElicitation}
              />
            )}
            {footerContent}
          </div>
        )}
      </div>
      {activeTurn >= 0 && turns.length >= 2 && (
        <ThreadMap
          messages={messages}
          turns={turns}
          active={Math.min(activeTurn, turns.length - 1)}
          onJump={id => reveal(id, { id, firstId: id, offset: 24 })}
        />
      )}
      {showJump && (
        <button
          type="button"
          className="jump-latest"
          aria-label={t(waiting ? 'transcript.waiting' : busy ? 'transcript.progress' : 'chat.thread.jumpLatestMessage')}
          title={t('chat.thread.jumpLatest')}
          onClick={() => {
            const el = ref.current
            if (!el) return
            releaseAnchor()
            stick.current = true
            el.scrollTop = el.scrollHeight
            onRememberScroll?.(null)
            setShowJump(false)
          }}
        >
          <IconArrowDown size={20} />
          {(waiting || busy) && <span>{t(waiting ? 'transcript.waiting' : 'transcript.progress')}</span>}
        </button>
      )}
    </div>
  )
}
