import type { ReactNode } from 'react'
import { SessionRecoveryBanner } from '../../src/renderer/src/SessionRecoveryBanner'

export default {
  name: 'Session recovery banner',
  widths: [720, 390, 320],
  render(): ReactNode {
    return (
      <SessionRecoveryBanner
        interrupted={[
          { id: 'task-1', title: 'Fix desktop build cache', projectId: 'project-1' },
          { id: 'task-2', title: 'Review cloud reconnect behaviour', projectId: 'project-1' },
          { id: 'task-3', title: 'Audit MCP forwarding', projectId: 'project-2' },
        ]}
        currentTaskId="task-2"
        onOpen={() => undefined}
        onDismiss={() => undefined}
      />
    )
  },
}