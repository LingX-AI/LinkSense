import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { i18n } from '../src/renderer/src/i18n'
import { DevServerCard } from '../src/renderer/src/Message'
import { SessionReview } from '../src/renderer/src/SessionReview'
import type { DevServerPartData } from '../src/shared/dev-server'
import type { Message } from '../src/shared/protocol'

const server: DevServerPartData = {
  id: 'test-server', schema_version: 1, title: 'Fixture server', command: 'pnpm dev', status: 'running',
  url: 'http://127.0.0.1:5173',
}

function Example() {
  const [attempts, setAttempts] = useState(0)
  const [pending, setPending] = useState(false)
  const stop = async () => {
    setAttempts(value => value + 1)
    setPending(true)
    await new Promise<void>(resolve => window.addEventListener('fixture.stop.failed', () => resolve(), { once: true }))
    setPending(false)
  }
  const messages: Message[] = [{
    id: 'message', role: 'assistant', agent: 'codex', task_id: 'task', status: 'done', created_at: '',
    parts: [{ type: 'event', kind: 'dev_server', data: server }],
  }]
  return <>
    <SessionReview host={null} source="local" taskId="task" messages={messages}
      onOpen={() => {}} onStopDevServer={stop} />
    <DevServerCard data={server} onStop={stop} />
    <output id="attempts">{attempts}</output>
    {pending && <output id="pending">Stopping</output>}
  </>
}

void i18n.changeLanguage('en-US').then(() => {
  createRoot(document.body.appendChild(document.createElement('div'))).render(<Example />)
})
