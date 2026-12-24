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
import type { PendingElicitation, PendingPermission } from './pendingApprovals'
import { ElicitationCard } from './ElicitationCard'
import { PermissionCard } from './PermissionCard'
import { pendingRequestPresentation } from './pendingRequestPresentation'
import type { ContextCompaction } from './contextUsage'
import { DevServerCard, MessageItem } from './Message'
import type { StopDevServer } from './devServerPresentation'
import { CompactionActivity } from './CompactionActivity'
import type { CloudMessage } from './cloudEvents'
import { parseDevServerPart } from '../../shared/dev-server.ts'
import { RuntimeActivity } from './RuntimeActivity'
import { GoalBar } from './GoalBar'
import type { TaskGoal } from './goalPresentation'
import { MessageSelection, type SideChatSource } from './MessageSelection'
import type { DraftQuote } from './promptQuotes'
import type { Part } from '../../shared/protocol'
import type { PublicKnowledgeCitation } from '@linksense/shared'
import { IconArrowDown, IconArrowUp } from './icons'
import { ChevronDown, ChevronUp, ChevronsDown, ChevronsUp } from 'lucide-react'
import { buildThreadWindow, messageAtHeight, type ThreadPosition } from './threadWindow'
import { adjacentUserMessageIndex } from './threadNavigation'
import { installAssistantProseCopy } from './proseClipboard'
import './threadWindow.css'
import { Button, IconButton } from '@/components/ui/button'
import { AnimatePresence, motion } from 'motion/react'
import { cardEnterVariants, floatingControlVariants, messageEnterVariants } from './lib/motion'

const ThreadMessage = memo(MessageItem)

interface Props {
  backgroundParts: Part[]
  goal?: TaskGoal | null
  messages: CloudMessage[]
  activeCloudTurnId?: string | null
  contextCompactions?: readonly ContextCompaction[]
  compacting?: boolean
  compactingAt?: number
  outputTokensByMessage?: ReadonlyMap<string, bigint>
  projectPath?: string | null
  agents: Agent[]
  busy: boolean
  permission: PendingPermission | null
  elicitation: PendingElicitation | null
  onPermission: (optionId: string | null) => Promise<boolean>
  onElicitation: (response: ElicitationResponse) => Promise<boolean>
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
  cloudMentionFiles?: ReadonlyMap<string, LinkSenseCloudFile | null>
  onOpenCloudFile?: (file: LinkSenseCloudFile) => void
  onOpenCitation?: (citation: PublicKnowledgeCitation) => void
  onAddReview?: (request: string) => void
  onOpenChanges?: (messageId: string, path: string | undefined, trigger: HTMLButtonElement) => void
  onQuote?: (quote: DraftQuote) => void
  onSideChat?: (source: SideChatSource) => void
  onOpenUrl?: (url: string) => Promise<void> | void
  onStopDevServer?: StopDevServer
  onManageModels?: () => void
  /** Stable key for remembering reviewed files in change dialogs. */
  reviewScope?: string
  /** Shown instead of the list while there are no messages. */
  empty: ReactNode
}

export function Thread({
  backgroundParts,
  goal,
  messages,
  activeCloudTurnId,
  contextCompactions,
  compacting,
  compactingAt,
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
  cloudMentionFiles,
  onOpenCloudFile,
  onOpenCitation,
  onAddReview,
  onOpenChanges,
  onQuote,
  onSideChat,
  onOpenUrl,
  onStopDevServer,
  onManageModels,
  reviewScope,
  empty,
}: Props) {
  const { t } = useTranslation()
  // Inline callbacks from the two hosts change on every delta. Stable dispatchers keep
  // completed rows memoized while clicks still use the current task and permissions.
  const handlers = { onEdit, onCancelEdit, onSubmitEdit, onRetry, onContinue, onOpenArtifact, onOpenFile, onOpenCloudFile, onOpenCitation, onOpenChanges, onSideChat, onOpenUrl, onStopDevServer, onManageModels }
  const current = useRef(handlers)
  useLayoutEffect(() => { current.current = handlers })
  const canOpenChanges = Boolean(onOpenChanges)
  const canOpenSideChat = Boolean(onSideChat)
  const canOpenUrl = Boolean(onOpenUrl)
  const canStopDevServer = Boolean(onStopDevServer)
  const canManageModels = Boolean(onManageModels)
  const actions = useMemo<typeof handlers>(() => ({
    onEdit: message => current.current.onEdit(message),
    onCancelEdit: () => current.current.onCancelEdit(),
    onSubmitEdit: (message, text, files) => current.current.onSubmitEdit(message, text, files),
    onRetry: message => current.current.onRetry(message),
    onContinue: () => current.current.onContinue(),
    onOpenArtifact: file => current.current.onOpenArtifact?.(file),
    onOpenFile: file => current.current.onOpenFile?.(file),
    onOpenCloudFile: file => current.current.onOpenCloudFile?.(file),
    onOpenCitation: citation => current.current.onOpenCitation?.(citation),
    onOpenChanges: canOpenChanges ? (...args) => current.current.onOpenChanges?.(...args) : undefined,
    onSideChat: canOpenSideChat ? source => current.current.onSideChat?.(source) : undefined,
    onOpenUrl: canOpenUrl ? url => current.current.onOpenUrl?.(url) : undefined,
    onStopDevServer: canStopDevServer ? async id => { await current.current.onStopDevServer?.(id) } : undefined,
    onManageModels: canManageModels ? () => current.current.onManageModels?.() : undefined,
  }), [canOpenChanges, canOpenSideChat, canOpenUrl, canStopDevServer, canManageModels])
  const pendingView = useMemo(() => permission
    ? pendingRequestPresentation({ kind: 'permission', request: permission.request }, t)
    : elicitation
      ? pendingRequestPresentation({ kind: 'elicitation', request: elicitation.request }, t)
      : null, [permission, elicitation, t])
  const waiting = Boolean(permission || elicitation || footerContent)
  const waitingLabel = pendingView?.status ?? t('transcript.waiting')
  const ref = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = ref.current
    if (!visible || !root) return
    return installAssistantProseCopy(root)
  }, [visible])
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
  const [visibleIndex, setVisibleIndex] = useState(() => Math.max(0, messages.length - 1))
  const [navVisible, setNavVisible] = useState(false)
  const [keyboardNavigation, setKeyboardNavigation] = useState(false)
  const navTimer = useRef<number | null>(null)
  const [pages, setPages] = useState(() => new Set(savedScrollTop ? [savedScrollTop.firstId, savedScrollTop.id] : []))
  const scrollFrame = useRef<number | null>(null)
  const readingPosition = useRef<ThreadPosition | undefined>(undefined)
  const [enteringId, setEnteringId] = useState<string | null>(null)
  const animatedIds = useRef(new Set<string>())

  const { rows } = useMemo(() => {
    const requested = editingMessage ? new Set(pages).add(editingMessage.id) : pages
    return buildThreadWindow(messages, requested)
  }, [messages, pages, editingMessage])
  const backgroundDevServers = useMemo(() => {
    const latest = new Map<string, ReturnType<typeof parseDevServerPart>>()
    for (const part of backgroundParts) {
      if (part.type !== 'event' || part.kind !== 'dev_server') continue
      const data = parseDevServerPart(part.data)
      if (data) latest.set(data.id, data)
    }
    return [...latest.values()].filter((data): data is NonNullable<typeof data> => data !== null)
  }, [backgroundParts])
  const backgroundDevServerIds = useMemo(() => new Set(backgroundDevServers.map(server => server.id)), [backgroundDevServers])

  const compactionsBeforeMessage = useMemo(() => {
    const byMessage = new Map<string | undefined, ContextCompaction[]>()
    if (!contextCompactions?.length) return byMessage
    let nextMessage = 0
    for (const compaction of contextCompactions) {
      while (nextMessage < messages.length && Date.parse(messages[nextMessage].created_at) <= compaction.at) {
        nextMessage++
      }
      const before = messages[nextMessage]?.id
      const entries = byMessage.get(before)
      if (entries) entries.push(compaction)
      else byMessage.set(before, [compaction])
    }
    return byMessage
  }, [contextCompactions, messages])
  const compactingBeforeMessage = useMemo(() => {
    if (compactingAt == null) return undefined
    let nextMessage = 0
    while (nextMessage < messages.length && Date.parse(messages[nextMessage].created_at) <= compactingAt) {
      nextMessage++
    }
    return messages[nextMessage]?.id
  }, [compactingAt, messages])
  const compactingAnchorVisible = compactingBeforeMessage !== undefined && rows.some(({ index }) =>
    messages[index].id === compactingBeforeMessage)

  const releaseAnchor = useCallback(() => {
    if (pending.current) nodes.current.get(pending.current.id)?.removeAttribute('data-thread-anchor')
    pending.current = undefined
    window.clearTimeout(restoreTimer.current)
    restoreTimer.current = undefined
  }, [])

  const releaseFollow = useCallback(() => {
    releaseAnchor()
    readingPosition.current = undefined
    if (!stick.current) return
    stick.current = false
    const el = ref.current
    if (el) setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight >= 80)
  }, [releaseAnchor])

  function reveal(id: string, position: ThreadPosition) {
    releaseAnchor()
    readingPosition.current = undefined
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
    if (pending.current) return
    stick.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80
    setShowJump(!stick.current)
    const position = !stick.current || userScroll ? readPosition(scroller) : undefined
    readingPosition.current = !stick.current ? position : undefined
    if (position) {
      const index = messages.findIndex(message => message.id === position.id)
      if (index >= 0) setVisibleIndex(current => current === index ? current : index)
    }
    onRememberScroll?.(stick.current ? null : position ?? null)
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
      if (stick.current) {
        el.scrollTop = el.scrollHeight
      } else {
        const reading = readingPosition.current
        const readingNode = reading && nodes.current.get(reading.id)
        if (reading && readingNode) {
          const delta = readingNode.getBoundingClientRect().top - el.getBoundingClientRect().top - reading.offset
          if (Math.abs(delta) >= 0.5) el.scrollTop += delta
        }
      }
    }
    measure(el)
  })

  useEffect(() => () => {
    window.clearTimeout(restoreTimer.current)
    restoreTimer.current = undefined
    window.clearTimeout(navTimer.current ?? undefined)
    navTimer.current = null
    if (scrollFrame.current !== null) window.cancelAnimationFrame(scrollFrame.current)
    scrollFrame.current = null
  }, [])

  // The observer below handles height changes. Don't force a layout for each token.
  const count = messages.length
  const tailId = messages.at(-1)?.id
  const tailRole = messages.at(-1)?.role
  const newTurn = tailRole === 'assistant' && messages.at(-2)?.role === 'user'
  useLayoutEffect(() => {
    if (!visible || !count) return
    const added = count > previousCount.current
    let anchored = false
    if (positioned.current && added && tailRole === 'user' && tailId) {
      animatedIds.current.add(tailId)
      setEnteringId(tailId)
      if (!stick.current) {
        // A new prompt sent while reading earlier history becomes the new turn anchor.
        const first = rows[0] ? messages[rows[0].index] : undefined
        if (first) {
          reveal(tailId, { firstId: first.id, id: tailId, offset: 56 })
          setShowJump(true)
          anchored = true
        }
      }
    }
    if (positioned.current && added && newTurn && stick.current) {
      releaseAnchor()
      stick.current = true
    }
    positioned.current = true
    previousCount.current = count
    if (stick.current) setVisibleIndex(count - 1)
    // Wait for the render that mounts the newly revealed turn before placing it.
    if (!anchored) place()
  }, [count, tailId, tailRole, newTurn, waiting, pages, visible, releaseAnchor])

  useEffect(() => {
    if (keyboardNavigation) return
    const enableForKeyboard = (event: KeyboardEvent) => {
      if (event.key === 'Tab') setKeyboardNavigation(true)
    }
    window.addEventListener('keydown', enableForKeyboard, true)
    return () => window.removeEventListener('keydown', enableForKeyboard, true)
  }, [keyboardNavigation])

  const hasContent = messages.length > 0 || !!footerContent || !!goal
  useLayoutEffect(() => {
    const scroller = ref.current
    const inner = innerRef.current
    if (!visible || !scroller || !inner) return
    const observer = new ResizeObserver(() => place())
    observer.observe(scroller)
    observer.observe(inner)
    return () => observer.disconnect()
  }, [hasContent, visible])

  const showNavSoon = () => {
    window.clearTimeout(navTimer.current ?? undefined)
    navTimer.current = null
    setNavVisible(true)
  }
  const hideNavSoon = () => {
    window.clearTimeout(navTimer.current ?? undefined)
    navTimer.current = window.setTimeout(() => {
      navTimer.current = null
      setNavVisible(false)
    }, 2000)
  }
  const jumpToMessage = (index: number) => {
    const target = messages[index]
    if (!target) return
    const first = rows[0] ? messages[rows[0].index] : target
    reveal(target.id, { firstId: first.id, id: target.id, offset: 0 })
    setNavVisible(true)
  }
  const jumpToTail = () => {
    const el = ref.current
    if (!el) return
    releaseAnchor()
    readingPosition.current = undefined
    stick.current = true
    el.scrollTop = el.scrollHeight
    onRememberScroll?.(null)
    setShowJump(false)
  }
  const previousUserIndex = adjacentUserMessageIndex(messages, visibleIndex, -1)
  const nextUserIndex = adjacentUserMessageIndex(messages, visibleIndex, 1)
  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? id
  const threadBusy = messages.some((message) => message.status === 'streaming') || compacting

  return (
    <div className="thread-shell flex-1 min-h-0 relative">
      {visible && (onQuote || onSideChat) && <MessageSelection scroller={ref} onQuote={onQuote} onSideChat={onSideChat} />}
      <div
        className={messages.length ? 'thread h-full overflow-y-auto overflow-x-hidden [container-type:inline-size] select-text overscroll-contain' : 'thread thread-empty h-full overflow-y-auto overflow-x-hidden [container-type:inline-size] select-text overscroll-contain flex items-center justify-center'}
        ref={ref}
        tabIndex={messages.length ? 0 : undefined}
        role={messages.length ? 'region' : undefined}
        aria-label={messages.length ? t('chat.thread.messagesLabel') : undefined}
        aria-busy={threadBusy}
        onWheel={releaseFollow}
        onTouchStart={releaseFollow}
        onPointerDown={releaseFollow}
        onKeyDown={releaseFollow}
        onScroll={event => {
          if (scrollFrame.current !== null) return
          const scroller = event.currentTarget
          scrollFrame.current = window.requestAnimationFrame(() => {
            scrollFrame.current = null
            measure(scroller, true)
          })
        }}
      >
        {messages.length === 0 && !footerContent && !goal ? (
          empty
        ) : (
          <div
            className="thread-inner max-w-[var(--column)] mx-auto px-[var(--workspace-gutter)] pt-4 pb-[18px] flex flex-col gap-3.5"
            ref={innerRef}
            role={messages.length ? 'log' : undefined}
            aria-relevant={messages.length ? 'additions' : undefined}
            aria-busy={threadBusy}
          >
            {rows.map(({ index, gap }) => {
              const m = messages[index]
              return (
                <Fragment key={m.id}>
                  {gap && (
                    <Button bare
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
                    </Button>
                  )}
                  {compactionsBeforeMessage.get(m.id)?.map(entry => (
                    <CompactionActivity key={entry.id} active={false} label={t('commands.compactDone')} />
                  ))}
                  {compacting && compactingBeforeMessage === m.id && (
                    <CompactionActivity active label={t('commands.compactPending')} />
                  )}
                  {animatedIds.current.has(m.id) ? (
                    <motion.div
                      className="thread-message min-w-0 px-1.5 -mx-1.5 [content-visibility:auto] [contain-intrinsic-size:auto_120px]"
                      data-message-id={m.id}
                      data-thread-latest={index === messages.length - 1 ? '' : undefined}
                      ref={rememberNode}
                      variants={messageEnterVariants}
                      initial={enteringId === m.id ? 'initial' : false}
                      animate="animate"
                      onAnimationComplete={() => setEnteringId(current => current === m.id ? null : current)}
                    >
                      <ThreadMessage
                        message={m}
                        outputTokens={outputTokensByMessage?.get(m.id)}
                        projectPath={projectPath}
                        busy={busy}
                        hideChanges={activeCloudTurnId != null && m.cloudTurnId === activeCloudTurnId}
                        latest={index === messages.length - 1}
                        editing={editingMessage?.id === m.id}
                        waiting={waiting && m.status === 'streaming'}
                        hideMessageActions={hideMessageActions}
                        cloudMentionFiles={m.role === 'user' ? cloudMentionFiles : undefined}
                        reviewScope={reviewScope}
                        hiddenDevServerIds={backgroundDevServerIds}
                        onAddReview={onAddReview}
                        revealActions={keyboardNavigation}
                        {...actions}
                      />
                    </motion.div>
                  ) : (
                    <div
                      className="thread-message min-w-0 px-1.5 -mx-1.5 [content-visibility:auto] [contain-intrinsic-size:auto_120px]"
                      data-message-id={m.id}
                      data-thread-latest={index === messages.length - 1 ? '' : undefined}
                      ref={rememberNode}
                    >
                      <ThreadMessage
                        message={m}
                        outputTokens={outputTokensByMessage?.get(m.id)}
                        projectPath={projectPath}
                        busy={busy}
                        hideChanges={activeCloudTurnId != null && m.cloudTurnId === activeCloudTurnId}
                        latest={index === messages.length - 1}
                        editing={editingMessage?.id === m.id}
                        waiting={waiting && m.status === 'streaming'}
                        hideMessageActions={hideMessageActions}
                        cloudMentionFiles={m.role === 'user' ? cloudMentionFiles : undefined}
                        reviewScope={reviewScope}
                        hiddenDevServerIds={backgroundDevServerIds}
                        onAddReview={onAddReview}
                        revealActions={keyboardNavigation}
                        {...actions}
                      />
                    </div>
                  )}
                </Fragment>
              )
            })}
            {backgroundDevServers.map(data => <DevServerCard key={`background-dev-server:${data.id}`} data={data}
              onOpenUrl={onOpenUrl} onStop={onStopDevServer} />)}
            <RuntimeActivity parts={backgroundParts} />
            {compactionsBeforeMessage.get(undefined)?.map(entry => (
              <CompactionActivity key={entry.id} active={false} label={t('commands.compactDone')} />
            ))}
            {compacting && (!compactingBeforeMessage || !compactingAnchorVisible) && (
              <CompactionActivity active label={t('commands.compactPending')} />
            )}
            {permission && (
              <motion.div
                key={permission.request.request_id}
                variants={cardEnterVariants}
                initial="initial"
                animate="animate"
              >
                <PermissionCard
                  request={permission.request}
                  agentName={name(permission.request.agent)}
                  onChoose={onPermission}
                />
              </motion.div>
            )}
            {elicitation && (
              <motion.div
                key={elicitation.request.request_id}
                variants={cardEnterVariants}
                initial="initial"
                animate="animate"
              >
                <ElicitationCard
                  request={elicitation.request}
                  agentName={name(elicitation.request.agent)}
                  onRespond={onElicitation}
                />
              </motion.div>
            )}
            {goal && <GoalBar goal={goal} />}
            {footerContent}
          </div>
        )}
      </div>
      <AnimatePresence initial={false}>
        {showJump && (
          <div className="pointer-events-none absolute inset-x-0 bottom-3 z-[5] flex justify-center px-4">
            <motion.div
              className="pointer-events-auto max-w-full"
              variants={floatingControlVariants}
              initial="initial"
              animate="animate"
              exit="exit"
            >
              <Button bare
                type="button"
                className="jump-latest min-w-10 h-10 max-w-full px-[9px] gap-1.5 border border-edge rounded-3xl inline-flex items-center justify-center text-ink bg-elevated text-[13px] shadow-[var(--shadow)]"
                aria-label={waiting ? waitingLabel : busy ? t('transcript.progress') : t('chat.thread.jumpLatestMessage')}
                onClick={jumpToTail}
              >
                <IconArrowDown size={20} />
                {(waiting || busy) && <span>{waiting ? waitingLabel : t('transcript.progress')}</span>}
              </Button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      {messages.length > 0 && (
        <nav
          className={`thread-nav${navVisible ? ' is-visible' : ''}`}
          aria-label={t('chat.thread.navLabel')}
          onMouseEnter={showNavSoon}
          onMouseLeave={hideNavSoon}
          onFocusCapture={showNavSoon}
          onBlurCapture={event => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setNavVisible(false)
          }}
        >
          <IconButton bare
            type="button"
            className="thread-nav-button inline-flex items-center justify-center w-7 h-7 rounded-[7px] text-muted hover:not-disabled:bg-hover hover:not-disabled:text-ink focus-visible:not-disabled:bg-hover focus-visible:not-disabled:text-ink disabled:opacity-[0.35]"
            aria-label={t('chat.thread.toTop')}
            onClick={() => jumpToMessage(0)}
          >
            <ChevronsUp size={16} aria-hidden="true" />
          </IconButton>
          <IconButton bare
            type="button"
            className="thread-nav-button inline-flex items-center justify-center w-7 h-7 rounded-[7px] text-muted hover:not-disabled:bg-hover hover:not-disabled:text-ink focus-visible:not-disabled:bg-hover focus-visible:not-disabled:text-ink disabled:opacity-[0.35]"
            aria-label={t('chat.thread.previousUserMessage')}
            disabled={previousUserIndex === null}
            onClick={() => { if (previousUserIndex !== null) jumpToMessage(previousUserIndex) }}
          >
            <ChevronUp size={16} aria-hidden="true" />
          </IconButton>
          <IconButton bare
            type="button"
            className="thread-nav-button inline-flex items-center justify-center w-7 h-7 rounded-[7px] text-muted hover:not-disabled:bg-hover hover:not-disabled:text-ink focus-visible:not-disabled:bg-hover focus-visible:not-disabled:text-ink disabled:opacity-[0.35]"
            aria-label={t('chat.thread.nextUserMessage')}
            disabled={nextUserIndex === null}
            onClick={() => { if (nextUserIndex !== null) jumpToMessage(nextUserIndex) }}
          >
            <ChevronDown size={16} aria-hidden="true" />
          </IconButton>
          <IconButton bare
            type="button"
            className="thread-nav-button inline-flex items-center justify-center w-7 h-7 rounded-[7px] text-muted hover:not-disabled:bg-hover hover:not-disabled:text-ink focus-visible:not-disabled:bg-hover focus-visible:not-disabled:text-ink disabled:opacity-[0.35]"
            aria-label={t('chat.thread.jumpLatestMessage')}
            onClick={jumpToTail}
          >
            <ChevronsDown size={16} aria-hidden="true" />
          </IconButton>
        </nav>
      )}
    </div>
  )
}
