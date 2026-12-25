import {
  desktopHandoffSnapshotSchema,
  desktopHandoffTaskKeySchema,
  type DesktopHandoffMessage,
  type DesktopHandoffSnapshot,
} from '@linksense/shared'
import { z } from 'zod'

export const handoffHistorySchema = z.strictObject({
  title: z.string(),
  message_count: z.number().int().nonnegative(),
  messages: z.array(z.strictObject({
    id: desktopHandoffTaskKeySchema,
    role: z.enum(['user', 'assistant']),
    text: z.string(),
    agent: z.string().nullable(),
    status: z.enum(['streaming', 'done', 'error', 'cancelled']),
  })).max(60),
  history_truncated: z.boolean(),
})

export type HandoffHistory = z.infer<typeof handoffHistorySchema>

export function boundedHandoffText(text: string, maximum: number): string {
  // A UTF-16 length cap may cut a surrogate pair in half.
  return text.slice(0, maximum).replace(/[\uD800-\uDBFF]$/u, '')
}

export function handoffSnapshot(
  history: HandoffHistory,
  waitingForApproval: boolean,
): DesktopHandoffSnapshot {
  let remaining = 160_000
  let truncated = history.history_truncated
  const messages: DesktopHandoffMessage[] = []
  for (let index = history.messages.length - 1; index >= 0; index -= 1) {
    const { id, role, text } = history.messages[index]
    if (!text.trim()) continue
    if (remaining === 0) {
      truncated = true
      break
    }
    const bounded = boundedHandoffText(text, Math.min(64_000, remaining))
    remaining -= bounded.length
    if (bounded.length < text.length) truncated = true
    if (bounded) messages.push({ id, role, text: bounded })
  }
  const last = history.messages.findLast(message => message.role === 'assistant')
  const status = waitingForApproval
    ? 'waiting_for_approval'
    : last?.status === 'streaming'
      ? 'running'
      : last?.status === 'done'
        ? 'completed'
        : last?.status === 'cancelled'
          ? 'interrupted'
          : last?.status === 'error' ? 'failed' : 'idle'
  return desktopHandoffSnapshotSchema.parse({
    title: boundedHandoffText(history.title.trim(), 240) || 'LinkSense',
    status,
    messages: messages.reverse(),
    history_truncated: truncated,
  })
}
