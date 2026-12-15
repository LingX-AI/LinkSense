import { z } from 'zod'
import type { AgentEvent, AgentId, Message } from '../../shared/protocol'

const tokenCount = z.int().nonnegative()
const contextWindow = z.int().positive()
const codexUsageSchema = z.object({
  tokenUsage: z.object({
    last: z.object({ totalTokens: tokenCount }).passthrough(),
    modelContextWindow: contextWindow.nullish().catch(null),
  }),
})
const breakdownSchema = z.object({
  inputTokens: tokenCount,
  cachedInputTokens: tokenCount,
  outputTokens: tokenCount,
  reasoningOutputTokens: tokenCount,
}).refine(usage => usage.cachedInputTokens <= usage.inputTokens &&
  usage.reasoningOutputTokens <= usage.outputTokens)
const acpUsageSchema = z.object({ used: tokenCount, size: contextWindow })
const claudeUsageSchema = z.object({ usedTokens: tokenCount, modelContextWindow: contextWindow })

export type ContextUsage = Readonly<{
  usedTokens: number
  modelContextWindow: number | null
  breakdown: Readonly<z.infer<typeof breakdownSchema>> | null
}>

export function readCodexContextUsage(data: unknown): ContextUsage | null {
  const parsed = codexUsageSchema.safeParse(data)
  if (!parsed.success) return null
  const { last, modelContextWindow } = parsed.data.tokenUsage
  return {
    usedTokens: last.totalTokens,
    modelContextWindow: modelContextWindow ?? null,
    breakdown: breakdownSchema.safeParse(last).data ?? null,
  }
}

export function isContextUsageEvent(kind: string): boolean {
  return kind === 'usage.updated' || kind === 'usage_update' || kind === 'context.usage'
}

function readLocalContextUsage(agent: AgentId, kind: string, data: unknown): ContextUsage | null {
  if (kind === 'usage.updated' && agent === 'codex') return readCodexContextUsage(data)
  if (kind === 'usage_update') {
    const { data: usage } = acpUsageSchema.safeParse(data)
    return usage ? { usedTokens: usage.used, modelContextWindow: usage.size, breakdown: null } : null
  }
  if (kind === 'context.usage' && agent === 'claude') {
    const { data: usage } = claudeUsageSchema.safeParse(data)
    return usage ? { ...usage, breakdown: null } : null
  }
  return null
}

/** Core stores usage in the assistant reply when a turn is active. Other
 * updates, including ACP reports on resume, land in the ordered task event log. */
export function selectLocalContextUsage(
  messages: readonly Message[],
  events: readonly AgentEvent[],
  taskId: string | null,
  agent: AgentId | null,
): ContextUsage | null {
  if (taskId === null || agent === null) return null
  let background: { usage: ContextUsage; at: number } | undefined
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event.task_id !== taskId || event.agent !== agent) continue
    const usage = readLocalContextUsage(agent, event.kind, event.data)
    if (!usage) continue
    background = { usage, at: Date.parse(event.created_at) }
    break
  }
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.task_id !== taskId || message.agent !== agent || message.role !== 'assistant') continue
    for (let partIndex = message.parts.length - 1; partIndex >= 0; partIndex--) {
      const part = message.parts[partIndex]
      if (part?.type !== 'event') continue
      const usage = readLocalContextUsage(agent, part.kind, part.data)
      if (usage) return background && background.at > Date.parse(message.created_at) ? background.usage : usage
    }
  }
  return background?.usage ?? null
}
