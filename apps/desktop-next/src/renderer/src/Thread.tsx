import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { TFunction } from 'i18next'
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
import type { Part } from '../../shared/protocol'
import { IconArrowDown } from './icons'

interface Props {
  backgroundParts: Part[]
  messages: Message[]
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
  savedScrollTop?: number
  onRememberScroll?: (scrollTop: number | null) => void
  onOpenArtifact?: (artifact: ArtifactReference) => void
  onOpenFile?: (reference: ProjectFileReference) => void
  onOpenCloudFile?: (file: LinkSenseCloudFile) => void
  /** Shown instead of the list while there are no messages. */
  empty: ReactNode
}

interface ConversationTurn {
  id: string
  title: string
  preview: string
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
        if (part?.type === 'error') return part.message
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
    if (part.type === 'error') return part.message
    if (part.type === 'thought') {
      return compact(part.text, t('chat.thread.thinking'), preserveLines)
    }
  }
  return message.status === 'streaming'
    ? t('chat.thread.working')
    : messageLabel
}

export function Thread({
  backgroundParts,
  messages,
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
  empty,
}: Props) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  // Follow new content unless the user has scrolled up to read.
  const stick = useRef(true)
  const positioned = useRef(false)
  const previousCount = useRef(0)
  const restoringScrollTop = useRef<number | null>(null)
  const restoreTimer = useRef<number | null>(null)
  const [showJump, setShowJump] = useState(false)
  const [showMinimap, setShowMinimap] = useState(false)
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null)
  const [hoveredTurnId, setHoveredTurnId] = useState<string | null>(null)

  const turns = useMemo<ConversationTurn[]>(() => {
    const result: ConversationTurn[] = []
    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index]
      if (message.role !== 'user') continue
      let reply: Message | undefined
      for (let next = index + 1; next < messages.length; next += 1) {
        if (messages[next].role === 'user') break
        if (messages[next].role === 'assistant') {
          reply = messages[next]
          break
        }
      }
      result.push({
        id: message.id,
        title: messageSummary(message, t),
        preview: reply
          ? messageSummary(reply, t, true)
          : t('chat.thread.waiting'),
      })
    }
    return result
  }, [messages, t])

  const updateMinimap = useCallback(() => {
    const scroller = ref.current
    const inner = innerRef.current
    if (!scroller || !inner) {
      setShowMinimap(false)
      setActiveTurnId(null)
      return
    }
    const longEnough = turns.length >= 2 && scroller.scrollHeight - scroller.clientHeight > 240
    setShowMinimap((current) => (current === longEnough ? current : longEnough))
    if (!longEnough) {
      setActiveTurnId(null)
      return
    }

    const probe = scroller.scrollTop + Math.min(scroller.clientHeight * 0.35, 240)
    let active = turns[0]?.id ?? null
    for (const turn of turns) {
      const node = inner.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(turn.id)}"]`)
      if (!node) continue
      const top = node.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
      if (top > probe) break
      active = turn.id
    }
    setActiveTurnId((current) => (current === active ? current : active))
  }, [turns])

  const restoreScroll = useCallback((el: HTMLDivElement, allowClamp = false) => {
    const top = restoringScrollTop.current
    const max = el.scrollHeight - el.clientHeight
    if (top === null || el.clientHeight === 0 || (!allowClamp && top > max)) return
    restoringScrollTop.current = null
    el.scrollTop = top
    stick.current = max - el.scrollTop < 80
    setShowJump(!stick.current)
  }, [])

  useEffect(() => () => {
    if (restoreTimer.current !== null) window.clearTimeout(restoreTimer.current)
  }, [])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !visible) return
    const firstContent = !positioned.current && messages.length > 0
    const restorePosition = firstContent && savedScrollTop !== undefined
    const addedMessage = messages.length > previousCount.current
    const newest = messages[messages.length - 1]
    // Sending a message is an explicit return to the live edge. Token updates only
    // follow when the reader was already there.
    if (!firstContent && addedMessage && newest?.role === 'assistant') {
      const userBeforeIt = messages[messages.length - 2]
      if (userBeforeIt?.role === 'user') stick.current = true
    }
    if (restorePosition) {
      stick.current = false
      restoringScrollTop.current = savedScrollTop
      restoreScroll(el)
      // Off-screen messages start at their intrinsic size until Chromium lays them out.
      if (restoringScrollTop.current !== null) {
        restoreTimer.current = window.setTimeout(() => restoreScroll(el, true), 250)
      }
    } else if (restoringScrollTop.current !== null) {
      restoreScroll(el)
    } else if (stick.current) {
      if (firstContent || !addedMessage) {
        // Token chunks already arrive as small increments. Jumping to each new edge keeps
        // them visually continuous; restarting smooth scrolling per chunk causes stutter.
        el.scrollTop = el.scrollHeight
      } else {
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
      }
    }
    if (messages.length > 0) positioned.current = true
    previousCount.current = messages.length
    const frame = requestAnimationFrame(updateMinimap)
    return () => cancelAnimationFrame(frame)
  }, [messages, permission, restoreScroll, savedScrollTop, updateMinimap, visible])

  useEffect(() => {
    const scroller = ref.current
    const inner = innerRef.current
    if (!scroller || !inner) return
    const observer = new ResizeObserver(() => {
      if (visible) restoreScroll(scroller)
      updateMinimap()
    })
    observer.observe(scroller)
    observer.observe(inner)
    updateMinimap()
    return () => observer.disconnect()
  }, [restoreScroll, updateMinimap, visible])

  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? id
  const minimapNaturalHeight = Math.max(18, (turns.length - 1) * 10 + 8)
  const activeTurnIndex = turns.findIndex((turn) => turn.id === activeTurnId)
  const hoveredTurnIndex = turns.findIndex((turn) => turn.id === hoveredTurnId)
  const focalTurnIndex = hoveredTurnIndex >= 0 ? hoveredTurnIndex : activeTurnIndex

  return (
    <div className="thread-shell">
      <div
        className={`thread${messages.length === 0 ? ' thread-empty' : ''}`}
        ref={ref}
        aria-busy={messages.some((message) => message.status === 'streaming')}
        onWheel={() => { restoringScrollTop.current = null }}
        onScroll={() => {
          const el = ref.current
          if (!el || !visible || !positioned.current || el.clientHeight === 0 ||
              restoringScrollTop.current !== null) return
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
          onRememberScroll?.(stick.current ? null : el.scrollTop)
          setShowJump(!stick.current)
          updateMinimap()
        }}
      >
        {messages.length === 0 && !footerContent ? (
          empty
        ) : (
          <div className="thread-inner" ref={innerRef}>
            {messages.map((m, index) => (
              <div key={m.id} className="thread-message" data-message-id={m.id}>
                <MessageItem
                  message={m}
                  busy={busy}
                  latest={index === messages.length - 1}
                  editing={editingMessage?.id === m.id}
                  onEdit={onEdit}
                  onCancelEdit={onCancelEdit}
                  onSubmitEdit={onSubmitEdit}
                  onRetry={onRetry}
                  onContinue={onContinue}
                  hideMessageActions={hideMessageActions}
                  onOpenArtifact={onOpenArtifact}
                  onOpenFile={onOpenFile}
                  onOpenCloudFile={onOpenCloudFile}
                />
              </div>
            ))}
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
      {showMinimap && (
        <nav
          className="conversation-minimap"
          aria-label={t('chat.thread.conversationMap')}
          style={{ height: `min(${minimapNaturalHeight}px, 54vh, 420px)` }}
        >
          <div className="conversation-minimap-track">
            {turns.map((turn, index) => {
              const distance = focalTurnIndex < 0 ? Number.POSITIVE_INFINITY : Math.abs(index - focalTurnIndex)
              return (
                <button
                  key={turn.id}
                  type="button"
                  data-tooltip-ignore="true"
                  className={`conversation-minimap-mark${turn.id === activeTurnId ? ' is-active' : ''}${turn.id === hoveredTurnId ? ' is-hovered' : ''}${distance === 1 ? ' is-near-1' : ''}${distance === 2 ? ' is-near-2' : ''}${index === 0 ? ' is-first' : ''}${index === turns.length - 1 ? ' is-last' : ''}`}
                  style={{ top: `${((4 + index * 10) / minimapNaturalHeight) * 100}%` }}
                  aria-label={t('chat.thread.jumpToTurn', {
                    title: turn.title,
                  })}
                  aria-current={turn.id === activeTurnId ? 'location' : undefined}
                  onPointerEnter={() => setHoveredTurnId(turn.id)}
                  onPointerLeave={() => setHoveredTurnId(null)}
                  onFocus={() => setHoveredTurnId(turn.id)}
                  onBlur={() => setHoveredTurnId(null)}
                  onClick={() => {
                    const scroller = ref.current
                    const node = innerRef.current?.querySelector<HTMLElement>(
                      `[data-message-id="${CSS.escape(turn.id)}"]`,
                    )
                    if (!scroller || !node) return
                    stick.current = false
                    const top =
                      node.getBoundingClientRect().top -
                      scroller.getBoundingClientRect().top +
                      scroller.scrollTop
                    scroller.scrollTo({ top: Math.max(0, top - 24), behavior: 'smooth' })
                  }}
                >
                  <span className="conversation-minimap-line" />
                  <span className="conversation-minimap-tooltip">
                    <strong>{turn.title}</strong>
                    <span>{turn.preview}</span>
                  </span>
                </button>
              )
            })}
          </div>
        </nav>
      )}
      {showJump && (
        <button
          type="button"
          className="jump-latest"
          aria-label={t('chat.thread.jumpLatestMessage')}
          title={t('chat.thread.jumpLatest')}
          onClick={() => {
            const el = ref.current
            if (!el) return
            stick.current = true
            el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
            setShowJump(false)
          }}
        >
          <IconArrowDown size={17} />
        </button>
      )}
    </div>
  )
}
