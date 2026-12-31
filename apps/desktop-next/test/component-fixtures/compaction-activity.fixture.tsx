import type { ReactNode } from 'react'
import { CompactionActivity } from '../../src/renderer/src/CompactionActivity'

export default {
  name: 'Compaction activity',
  widths: [720, 390, 320],
  render(): ReactNode {
    return (
      <div style={{ display: 'grid', gap: 8 }}>
        <CompactionActivity active label="Compacting conversation context" />
        <CompactionActivity active={false} label="Conversation context compacted" />
      </div>
    )
  },
}