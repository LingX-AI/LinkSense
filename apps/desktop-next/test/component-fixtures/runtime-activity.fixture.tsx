import type { ReactNode } from 'react'
import { RuntimeActivity } from '../../src/renderer/src/RuntimeActivity'
import type { Part } from '../../src/shared/protocol'

const parts: Part[] = [
  {
    type: 'event',
    kind: 'agent.updated',
    data: { id: 'agent-1', name: 'Research worker', status: 'running', model: 'gpt-5.4-codex' },
  },
  {
    type: 'event',
    kind: 'agent.updated',
    data: { id: 'agent-2', name: 'Verification worker', status: 'completed' },
  },
  {
    type: 'event',
    kind: 'agent.updated',
    data: { id: 'agent-3', status: 'interrupted' },
  },
]

export default {
  name: 'Runtime activity',
  widths: [720, 390, 320],
  render(): ReactNode {
    return <RuntimeActivity parts={parts} />
  },
}