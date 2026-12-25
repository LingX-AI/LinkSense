import type { AgentId, ChatUpdate, Message } from '../../shared/protocol'

export type UpdateFrame = Map<string, Map<number, ChatUpdate>>

// Local chat.update replaces an entire indexed part. Cloud SSE deltas are additive
// and must never be passed through this coalescer.
export function collectUpdate(frame: UpdateFrame, update: ChatUpdate): void {
  const parts = frame.get(update.message_id) ?? new Map<number, ChatUpdate>()
  parts.set(update.part_index, update)
  frame.set(update.message_id, parts)
}

export function applyUpdates(
  previous: Message[], frame: UpdateFrame, taskId: string, agent: AgentId | null,
): Message[] {
  let next = previous
  for (const [id, snapshots] of frame) {
    const index = previous.findLastIndex(message => message.id === id)
    const message = previous[index]
    const parts = message ? message.parts.slice() : []
    let changed = false
    for (const update of snapshots.values()) {
      if (update.task_id !== taskId) continue
      parts[update.part_index] = update.part
      changed = true
    }
    if (!changed) continue
    if (next === previous) next = previous.slice()
    if (message) next[index] = { ...message, parts }
    else next.push({
      id, task_id: taskId, role: 'assistant', agent, parts,
      created_at: new Date().toISOString(), status: 'streaming',
    })
  }
  return next
}

// The initial history request and live IPC notifications can arrive in either order.
export function mergeLoadedHistory(history: Message[], live: Message[]): Message[] {
  if (!live.length) return history
  const byId = new Map(history.map(message => [message.id, message]))
  for (const current of live) {
    const saved = byId.get(current.id)
    if (!saved) {
      byId.set(current.id, current)
    } else if (saved.status === 'streaming') {
      const parts = saved.parts.slice()
      current.parts.forEach((part, index) => { if (part) parts[index] = part })
      byId.set(current.id, { ...saved, ...current, created_at: saved.created_at, parts })
    }
  }
  return [...byId.values()]
}
