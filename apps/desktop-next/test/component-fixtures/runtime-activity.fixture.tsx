import type { ReactNode } from 'react'
import { PlanActivity } from '../../src/renderer/src/PlanActivity'
import { RuntimeActivity } from '../../src/renderer/src/RuntimeActivity'
import type { Part } from '../../src/shared/protocol'

const parts: Part[] = [
  {
    type: 'event',
    kind: 'plan',
    data: {
      sessionUpdate: 'plan',
      entries: [
        { content: 'Inspect the current composer layout', status: 'completed', priority: 'high' },
        { content: 'Align cloud and local attachment menus', status: 'in_progress', priority: 'high' },
        { content: 'Verify smoke tests on the packaged app', status: 'pending', priority: 'medium' },
      ],
    },
  },
  {
    type: 'event',
    kind: 'agent.updated',
    data: {
      id: 'agent-1', name: 'Research worker', status: 'running', model: 'gpt-5.4-codex',
      activity: { kind: 'started' },
    },
  },
  {
    type: 'event',
    kind: 'agent.updated',
    data: {
      id: 'agent-child', parentId: 'agent-1', name: 'Verification worker', status: 'completed',
      activity: { kind: 'completed' },
    },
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
    return (
      <>
        <PlanActivity parts={parts} />
        <RuntimeActivity parts={parts} />
      </>
    )
  },
}