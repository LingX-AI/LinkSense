import type { ReactNode } from 'react'
import { MessageItem } from '../../src/renderer/src/Message'
import type { Message } from '../../src/shared/protocol'

const older: Message = {
  id: 'assistant-previous',
  task_id: 'task',
  role: 'assistant',
  agent: 'claude',
  parts: [{ type: 'text', text: 'This is the previous reply, kept so you can compare regenerated answers.' }],
  created_at: '2026-12-24T00:00:00Z',
  status: 'done',
  duration_ms: 12400,
}

const active: Message = {
  id: 'assistant-current',
  task_id: 'task',
  role: 'assistant',
  agent: 'claude',
  parts: [{ type: 'text', text: 'This is the regenerated reply. Use the pager below to switch back to the earlier version.' }],
  created_at: '2026-12-24T00:00:00Z',
  status: 'done',
  duration_ms: 18300,
  revisions: [older],
}

export default {
  name: 'Assistant reply version pager',
  widths: [720, 390, 320],
  render(): ReactNode {
    const noop = () => undefined
    return (
      <div className="thread-inner mx-auto px-4 py-4">
        <div className="thread-message" data-thread-latest="">
          <MessageItem
            message={active}
            busy={false}
            latest
            editing={false}
            revealActions
            onEdit={noop}
            onCancelEdit={noop}
            onSubmitEdit={async () => true}
            onRetry={noop}
            onContinue={noop}
          />
        </div>
      </div>
    )
  },
}
