import type { ReactNode } from 'react'
import { GoalBar } from '../../src/renderer/src/GoalBar'

export default {
  name: 'Cloud task goal',
  widths: [720, 390, 320],
  render(): ReactNode {
    return (
      <GoalBar
        goal={{
          objective: 'Ship the unified local and cloud composer without visual drift',
          status: 'active',
          tokenBudget: 120_000,
          tokensUsed: 18_400,
          timeUsedSeconds: 125,
          updatedAt: new Date().toISOString(),
        }}
      />
    )
  },
}