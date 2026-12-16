import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUp, MessagesSquare, Square, X } from 'lucide-react'
import { sideChatHistoryLimit, sideChatReplyLimit, type SideChatHistory, type SideChatTarget } from '../../shared/side-chat'
import { StreamingMarkdown } from './Message'
import { composerShortcut } from './useComposer'
import './sideChat.css'

interface SideTurn { id: string; question: string; reply: string; state: 'running' | 'done' | 'failed' | 'stopped' }

export function SideChatPanel({ target, onClose, tab = false }: { target: SideChatTarget; onClose: () => void; tab?: boolean }) {
  const { t } = useTranslation()
  const [question, setQuestion] = useState('')
  const [turns, setTurns] = useState<SideTurn[]>([])
  const running = useRef<string | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const pending = turns.at(-1)?.state === 'running'

  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }) }, [])
  useLayoutEffect(() => {
    if (follow.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [turns])

  useEffect(() => {
    const off = window.linksense.onSideChatReply(({ requestId, text }) => {
      if (running.current !== requestId) return
      setTurns(current => current.map(turn => turn.id === requestId ? { ...turn, reply: text } : turn))
    })
    return () => {
      off()
      if (running.current) void window.linksense.stopSideChat(running.current).catch(() => undefined)
      running.current = null
    }
  }, [])

  function stop() {
    const requestId = running.current
    if (!requestId) return
    running.current = null
    setTurns(current => current.map(turn => turn.id === requestId ? { ...turn, state: 'stopped' } : turn))
    void window.linksense.stopSideChat(requestId).catch(() => undefined)
  }

  async function send() {
    const text = question.trim()
    if (!text || running.current) return
    const requestId = crypto.randomUUID()
    const history: SideChatHistory = turns.filter(turn => turn.state === 'done').slice(-sideChatHistoryLimit / 2).flatMap(turn => [
      { role: 'user', text: turn.question },
      { role: 'assistant', text: turn.reply.slice(0, sideChatReplyLimit) },
    ])
    running.current = requestId
    follow.current = true
    setQuestion('')
    setTurns(current => [...current, { id: requestId, question: text, reply: '', state: 'running' }])
    try {
      const request = { requestId, question: text, ...target }
      const reply = await window.linksense.askSideChat(request.location === 'local' ? { ...request, history } : request)
      if (running.current === requestId)
        setTurns(current => current.map(turn => turn.id === requestId ? { ...turn, reply, state: 'done' } : turn))
    } catch {
      if (running.current === requestId) {
        setTurns(current => current.map(turn => turn.id === requestId ? { ...turn, state: 'failed' } : turn))
        setQuestion(current => current || text)
      }
    } finally {
      if (running.current === requestId) running.current = null
    }
  }

  return (
    <aside className={`side-chat-panel${tab ? '' : ' preview-pane'}`} aria-label={t('conversationActions.sideChat')}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
        event.preventDefault()
        if (pending) stop()
        else onClose()
      }}>
      {!tab && <header className="preview-topbar side-chat-heading">
        <MessagesSquare size={16} aria-hidden="true" /><h2>{t('conversationActions.sideChat')}</h2>
        <button type="button" className="icon-btn small" onClick={onClose}
          aria-label={t('workbench.hidePanel')}><X size={16} aria-hidden="true" /></button>
      </header>}
      <div className="side-chat-transcript" ref={scroller} onScroll={event => {
        const node = event.currentTarget
        follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 32
      }}>
        {turns.map(turn => (
          <section className="side-chat-turn" key={turn.id} aria-busy={turn.state === 'running'}>
            <p className="bubble" dir="auto">{turn.question}</p>
            {turn.reply && <StreamingMarkdown text={turn.reply} live={turn.state === 'running'} />}
            {turn.state === 'running' && !turn.reply && <span className="side-chat-state" role="status">{t('transcript.progress')}</span>}
            {turn.state === 'failed' && <span className="side-chat-state" role="alert">{t('conversationActions.failed')}</span>}
            {turn.state === 'stopped' && <span className="side-chat-state" role="status">{t('chat.message.stopped')}</span>}
          </section>
        ))}
      </div>
      <form className="side-chat-composer" onSubmit={event => { event.preventDefault(); void send() }}>
        <details className="sent-quote">
          <summary><span>{target.source.text}</span></summary>
          <blockquote dir="auto">{target.source.text}</blockquote>
        </details>
        <textarea ref={input} aria-label={t('conversationActions.question')} placeholder={t('conversationActions.question')}
          rows={2} maxLength={12_000} value={question} onChange={event => setQuestion(event.currentTarget.value)}
          onKeyDown={event => {
            if (composerShortcut(event.nativeEvent) !== 'Enter') return
            event.preventDefault()
            void send()
          }} />
        {pending ? <button type="button" className="send stop" onClick={stop} aria-label={t('chat.composer.stopResponseAria')}>
          <Square size={14} aria-hidden="true" />
        </button> : <button className="send" type="submit" disabled={!question.trim()} aria-label={t('chat.composer.sendMessage')}>
          <ArrowUp size={16} aria-hidden="true" />
        </button>}
      </form>
    </aside>
  )
}
