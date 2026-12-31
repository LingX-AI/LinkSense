import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cleanErrorMessage } from './errorPresentation'
import { describeFailureCause } from '../../shared/failure-message'
import { useTranslation } from 'react-i18next'
import { ArrowUp, Forward, MessagesSquare, Square, X } from 'lucide-react'
import {
  sideChatHistoryLimit,
  sideChatReplyLimit,
  type SideChatResult,
  type SideChatAttachment,
  type SideChatHistory,
  type SideChatTarget,
} from '../../shared/side-chat'
import type { AvailableCommand, Message } from '../../shared/protocol'
import type { LinkSenseCloudFile } from '../../shared/linksense'
import type { MentionSpan } from './taskDrafts'
import type { AttachmentDraft } from './attachmentDrafts'
import { buildDesktopCommands, type DesktopCommand } from './commandPresentation'
import { useComposerCommands } from './ComposerCommands'
import {
  ComposerAddMenu,
  ComposerAttachments,
  ComposerDragOverlay,
  ComposerTextInput,
  IconSwap,
  useComposerAttachments,
} from './ComposerInput'
import { MessageItem } from './Message'
import { SentQuote } from './MessageSelection'
import { focusComposerFromToolbar } from './useComposer'
import './sideChat.css'
import { Button, IconButton } from '@/components/ui/button'
import { AnimatePresence, motion } from 'motion/react'
import { motionTransition } from '@/lib/motion'

type SideTurn = {
  id: string
  question: string
  attachments: AttachmentDraft[]
  reply: string
  created_at: string
  duration_ms?: number
} & ({ state: 'running' } | SideChatResult)

const ignoreEdit = async () => false
const ignoreMessage = () => undefined

function messageStatus(state: SideTurn['state']): Message['status'] {
  return state === 'running' ? 'streaming'
    : state === 'failed' ? 'error'
      : state === 'stopped' ? 'cancelled' : 'done'
}

function firstPrompt(target: SideChatTarget, question: string, first: boolean) {
  if (!first) return question
  const quote = target.source.text.trim().split(/\r?\n/).map(line => `> ${line}`).join('\n')
  return `${quote}\n\n${question}`
}

function sideChatAttachments(files: AttachmentDraft[]): SideChatAttachment[] {
  return files.map(file => file.type === 'image'
    ? { type: 'image', name: file.name, mime_type: file.mime_type, data: file.data }
    : { type: 'file', name: file.name, path: file.path })
}

function attachmentParts(text: string, files: AttachmentDraft[]): Message['parts'] {
  return [
    ...(text.trim() ? [{ type: 'text' as const, text }] : []),
    ...files.map(file => file.type === 'image'
      ? { type: 'image' as const, mime_type: file.mime_type, data: file.data }
      : { type: 'file' as const, path: file.path, name: file.name }),
  ]
}

function historyQuestion(turn: SideTurn) {
  return turn.question.trim() || turn.attachments.map(file => file.name).join(', ')
}

export function SideChatPanel({
  target,
  cloudMessages,
  cloudMentionFiles,
  onClose,
  onBringToMain,
  onSendToMain,
  onOpenCloudFile,
  commands = [],
  onCommand,
  tab = false,
  hidden = false,
}: {
  target: SideChatTarget
  cloudMessages?: readonly Message[]
  cloudMentionFiles?: ReadonlyMap<string, LinkSenseCloudFile | null>
  onClose: () => void
  onBringToMain?: (text: string) => void
  onSendToMain?: (text: string) => Promise<boolean>
  onOpenCloudFile?: (file: LinkSenseCloudFile) => void
  commands?: AvailableCommand[]
  onCommand?: (command: DesktopCommand, argument: string) => boolean
  tab?: boolean
  hidden?: boolean
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<{ question: string; mentions?: MentionSpan[] }>({ question: '' })
  const { question, mentions } = draft
  const setQuestion = (question: string) => setDraft(current => ({ ...current, question }))
  const [turns, setTurns] = useState<SideTurn[]>([])
  const running = useRef<string | null>(null)
  const hasNextDraft = useRef(false)
  const input = useRef<HTMLElement>(null)
  const composerRef = useRef<HTMLFormElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const deliverToMain = useRef(onSendToMain)
  const pending = turns.at(-1)?.state === 'running'
  const {
    attachments,
    notice: attachmentNotice,
    preparing,
    dragging,
    dragHandlers,
    addFiles,
    pickFiles: pickAttachmentFiles,
    pickFolder: pickAttachmentFolder,
    remove: removeAttachment,
    clear: clearAttachments,
    restore: restoreAttachments,
    dismissNotice,
  } = useComposerAttachments({ inputRef: input })

  useLayoutEffect(() => {
    hasNextDraft.current = pending && Boolean(question || attachments.length || preparing)
  }, [pending, question, attachments.length, preparing])
  useLayoutEffect(() => {
    if (!hidden) input.current?.focus({ preventScroll: true })
  }, [hidden])
  useLayoutEffect(() => { deliverToMain.current = onSendToMain }, [onSendToMain])
  useLayoutEffect(() => {
    if (follow.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [turns])

  useEffect(() => {
    const off = window.linksense.onSideChatReply(({ requestId, text }) => {
      if (running.current !== requestId) return
      setTurns(current => current.map(turn => turn.id === requestId ? { ...turn, reply: text } : turn))
    })
    const offAction = window.linksense.onSideChatAction?.(async ({ requestId, text }) => {
      if (running.current !== requestId || !deliverToMain.current) return null
      try {
        return { ok: await deliverToMain.current(text) }
      } catch {
        return { ok: false }
      }
    })
    return () => {
      off()
      offAction?.()
      if (running.current) void window.linksense.stopSideChat(running.current).catch(() => undefined)
      running.current = null
    }
  }, [])

  function stop() {
    const requestId = running.current
    if (!requestId) return
    void window.linksense.stopSideChat(requestId).catch(() => undefined)
  }

  const desktopCommands = useMemo(() => buildDesktopCommands(commands, {
    agent: target.location === 'local' ? target.agent : null,
    hasChat: true,
    draft: false,
    streaming: pending,
    hasModel: false,
    hasEffort: false,
    hasPermissions: false,
    hasContext: false,
  }, key => t(key)), [commands, pending, t, target])
  const commandPickerEnabled = !!onCommand
  const runSideCommand = (command: DesktopCommand, argument: string): boolean => {
    if (command.action === 'add-dir') {
      void pickAttachmentFolder()
      return true
    }
    return onCommand?.(command, argument) ?? false
  }
  const commandPicker = useComposerCommands({
    text: question,
    onTextChange: setQuestion,
    input,
    anchor: composerRef,
    agent: target.location === 'local' ? target.agent : null,
    commands: desktopCommands,
    enabled: commandPickerEnabled,
    loading: false,
    onCommand: runSideCommand,
  })

  async function send() {
    const text = question.trim()
    const outgoing = attachments
    if ((!text && outgoing.length === 0) || running.current || preparing) return
    const requestId = crypto.randomUUID()
    const history: SideChatHistory = turns
      .filter(turn => turn.state === 'done')
      .slice(-sideChatHistoryLimit / 2)
      .flatMap(turn => [
        { role: 'user', text: historyQuestion(turn) },
        { role: 'assistant', text: turn.reply.slice(0, sideChatReplyLimit) },
      ])
    running.current = requestId
    follow.current = true
    setDraft({ question: '' })
    commandPicker.close()
    clearAttachments()
    const createdAt = new Date().toISOString()
    setTurns(current => [...current, {
      id: requestId, question: text, attachments: outgoing, reply: '', state: 'running', created_at: createdAt,
    }])
    let result: SideChatResult
    try {
      const request = {
        requestId,
        question: text,
        attachments: sideChatAttachments(outgoing),
        ...target,
      }
      result = await window.linksense.askSideChat(request.location === 'local'
        ? { ...request, question, mentions, history } : request)
    } catch (error) {
      result = { state: 'failed', message: cleanErrorMessage(describeFailureCause(error)) }
    }
    if (running.current !== requestId) return
    running.current = null
    setTurns(current => current.map(turn => turn.id === requestId ? {
      ...turn, ...result, duration_ms: Math.max(0, Date.now() - Date.parse(turn.created_at)),
    } : turn))
    if (result.state === 'failed' && !hasNextDraft.current) {
      setDraft(draft)
      restoreAttachments(outgoing)
    }
  }

  return (
    <aside className={`side-chat-panel${tab ? '' : ' preview-pane [container-name:file-preview] [container-type:inline-size] min-w-0 min-h-0 flex flex-col overflow-hidden border-l border-edge bg-canvas'}`} aria-label={t('conversationActions.sideChat')}
      hidden={hidden}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
        event.preventDefault()
        if (pending) stop()
        else onClose()
      }}>
      {!tab && <header className="preview-topbar min-h-[38px] flex-none flex items-center pr-2 gap-1 border-b border-divider side-chat-heading">
        <MessagesSquare size={16} aria-hidden="true" /><h2>{t('conversationActions.sideChat')}</h2>
        <IconButton size="small" type="button" onClick={onClose}
          aria-label={t('workbench.hidePanel')}><X size={16} aria-hidden="true" /></IconButton>
      </header>}
      <div className="side-chat-transcript scroll-fade-y" ref={scroller} onScroll={event => {
        const node = event.currentTarget
        follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 32
      }}>
        <AnimatePresence initial={false}>
        {turns.map((turn, index) => {
          const agent = target.location === 'local' ? target.agent : 'codex'
          const base = { task_id: target.taskId, agent, created_at: turn.created_at }
          const userMessage: Message = {
            ...base, id: `${turn.id}:question`, role: 'user', status: 'done',
            parts: attachmentParts(firstPrompt(target, turn.question, index === 0), turn.attachments),
          }
          const assistantMessage: Message = {
            ...base, id: turn.id, role: 'assistant', status: messageStatus(turn.state),
            parts: turn.reply ? [{ type: 'text', text: turn.reply }] : [],
            duration_ms: turn.duration_ms ?? null,
          }
          if (turn.state === 'failed') {
            const message = turn.message || turn.errorCode
            if (message) assistantMessage.parts.push({ type: 'error', message })
          }
          const extraActions = turn.reply.trim() && turn.state !== 'running' && onBringToMain ? (
            <Button bare type="button" className="msg-action msg-action-wide"
              onClick={() => onBringToMain(turn.reply.trim())}>
              <Forward size={13} aria-hidden="true" />
              {t('conversationActions.bringToMain')}
            </Button>
          ) : undefined
          return (
            <motion.section className="side-chat-turn" key={turn.id} aria-busy={turn.state === 'running'}
              initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }} transition={motionTransition.base}>
              <MessageItem message={userMessage} busy={false} waiting={false} latest={false} editing={false}
                hideMessageActions
                cloudMentionFiles={cloudMentionFiles} onOpenCloudFile={onOpenCloudFile}
                onEdit={ignoreMessage} onCancelEdit={ignoreMessage} onSubmitEdit={ignoreEdit}
                onRetry={ignoreMessage} onContinue={ignoreMessage} />
              <MessageItem message={assistantMessage} busy={turn.state === 'running'} waiting={false}
                latest={index === turns.length - 1} editing={false} hideMessageActions
                extraActions={extraActions}
                onEdit={ignoreMessage} onCancelEdit={ignoreMessage} onSubmitEdit={ignoreEdit}
                onRetry={ignoreMessage} onContinue={ignoreMessage} />
            </motion.section>
          )
        })}
        </AnimatePresence>
      </div>
      <form
        ref={composerRef}
        className={`side-chat-composer relative${dragging ? ' dragging' : ''}`}
        onSubmit={event => { event.preventDefault(); void send() }}
        {...dragHandlers}
      >
        <ComposerDragOverlay active={dragging} />
        {turns.length === 0 && <SentQuote text={target.source.text} />}
        <ComposerAttachments
          attachments={attachments}
          notice={attachmentNotice}
          onRemove={removeAttachment}
          onDismissNotice={dismissNotice}
        />
        {preparing && <p className="composer-hint m-0 text-muted text-xs leading-[1.4] [overflow-wrap:anywhere]" role="status">{t('composerFeedback.preparing')}</p>}
        <div className="composer-row flex items-end justify-between gap-2 cursor-text" onMouseDown={event => focusComposerFromToolbar(event, input.current)}>
          <div className="composer-group flex items-center gap-0.5 min-w-0">
            <ComposerAddMenu
              className="side-chat-add"
              allowFolder={target.location === 'local'}
              commandPickerEnabled={commandPickerEnabled}
              onPickFiles={() => void pickAttachmentFiles()}
              onPickFolder={() => void pickAttachmentFolder()}
              onOpenCommands={commandPicker.openFromAdd}
            />
          </div>
          <ComposerTextInput
            inputRef={input}
            sideChat
            workspace={target.location === 'local' ? target :
              cloudMessages ? { location: 'cloud', taskId: target.taskId, messages: cloudMessages } : null}
            mentions={mentions}
            onMentionsChange={mentions => setDraft(current => ({ ...current, mentions }))}
            value={question}
            onChange={setQuestion}
            placeholder={t('conversationActions.question')}
            ariaLabel={t('conversationActions.question')}
            ariaKeyShortcuts="Enter"
            maxLength={12_000}
            commandPicker={commandPicker}
            commands={desktopCommands}
            onCommand={runSideCommand}
            onSubmit={() => void send()}
            onPasteFiles={addFiles}
            guideShortcutEnabled={pending}
          />
          <div className="composer-group flex items-center gap-0.5 min-w-0 ml-auto">
            <IconSwap swapKey={pending ? 'stop' : 'send'}>
              {pending ? <IconButton bare type="button" className="send flex-none w-[30px] h-[30px] ml-[3px] rounded-full inline-flex items-center justify-center bg-accent text-accent-fg transition-[opacity,transform,background-color] duration-[120ms] enabled:hover:opacity-[0.85] stop" onClick={stop} aria-label={t('chat.composer.stopResponseAria')}>
                <Square size={14} aria-hidden="true" />
              </IconButton> : <IconButton bare className="send disabled:bg-edge disabled:text-subtle flex-none w-[30px] h-[30px] ml-[3px] rounded-full inline-flex items-center justify-center bg-accent text-accent-fg transition-[opacity,transform,background-color] duration-[120ms] enabled:hover:opacity-[0.85]" type="submit"
                disabled={preparing || (!question.trim() && attachments.length === 0)}
                aria-label={t('chat.composer.sendMessage')}>
                <ArrowUp size={16} aria-hidden="true" />
              </IconButton>}
            </IconSwap>
          </div>
        </div>
      </form>
    </aside>
  )
}
