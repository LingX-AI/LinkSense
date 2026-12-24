import { createRoot } from 'react-dom/client'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import type { Message, Part } from '../src/shared/protocol'
import { MessageItem } from '../src/renderer/src/Message'
import '../src/renderer/src/styles.css'
import '../src/renderer/src/tailwind.css'
import { enUS } from '../src/renderer/src/i18n/en-US'

const compaction: Part = {
  type: 'tool_call', id: 'compact', title: 'Compact conversation', kind: 'compaction',
  status: 'completed', output: 'INTERNAL_COMPACTION_MARKER', _meta: { contextCompaction: {} },
  content: [{ type: 'content', content: { type: 'text', text: 'INTERNAL_COMPACTION_MARKER' } }],
}
const localCommand: Part = {
  type: 'tool_call', id: 'private-command', title: 'env DEMO_MARKER="sample value" custom-tool --flag',
  kind: 'execute', status: 'in_progress',
}
const publishedCommand: Part = {
  type: 'tool_call', id: 'public-command', title: 'bash -c "pnpm test"', kind: 'execute',
  status: 'completed', output: '{"content":[{"type":"text","text":"literal JSON"}]}',
  _meta: { toolOutputFormat: 'text' },
}
const hiddenDevServer: Part = {
  type: 'event', kind: 'dev_server',
  data: { schema_version: 1, id: 'server-1', title: 'Start the development server', command: 'pnpm dev', status: 'running' },
}
const steered: Message = {
  id: 'steered', task_id: 't', role: 'user', agent: 'codex', status: 'done', created_at: '',
  parts: [
    { type: 'text', text: 'Original prompt' },
    { type: 'text', text: '\n\nFollow-up guidance', _meta: { steer: true } },
  ],
}
const messages: Message[] = [
  steered,
  { id: 'finished', task_id: 't', role: 'assistant', agent: 'codex', status: 'done',
    created_at: '', parts: [hiddenDevServer, compaction, publishedCommand] },
  { id: 'live', task_id: 't', role: 'assistant', agent: 'codex', status: 'streaming',
    created_at: new Date().toISOString(), parts: [localCommand] },
]
const noop = () => {}
const i18n = createInstance()
void i18n.init({ lng: 'en-US', resources: { 'en-US': { translation: enUS } } }).then(() =>
  createRoot(document.getElementById('root')!).render(
    <I18nextProvider i18n={i18n}>
      {messages.map(message =>
        <main id={message.id} key={message.id}>
          <MessageItem message={message} busy={message.status === 'streaming'} latest={true} editing={false}
            hideMessageActions={message.id !== 'steered'} onEdit={noop} onCancelEdit={noop} onSubmitEdit={async () => false}
            onRetry={noop} onContinue={noop} />
        </main>)}
    </I18nextProvider>,
  ),
)
