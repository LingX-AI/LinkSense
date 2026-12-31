import type { ModelPreference } from '@linksense/shared'
import { z } from 'zod'
import {
  contextBreakdownSchema, contextCompactedEvent, contextCompactedSchema, contextUsageEvent,
  contextUsageSchema, type ContextDetails, type ContextUsage,
} from '../../shared/context-usage.ts'
import type { AgentEvent, AgentId, Message } from '../../shared/protocol'

const tokenCount = z.int().nonnegative()
const contextWindow = z.int().positive()
const codexUsageSchema = z.object({
  tokenUsage: z.object({
    last: z.object({ totalTokens: tokenCount }).passthrough(),
    modelContextWindow: contextWindow.nullish().catch(null),
  }),
})
const acpUsageSchema = z.object({ used: tokenCount, size: contextWindow })

export type { ContextUsage }
export type ContextModel = Pick<ModelPreference['models'][number], 'id' | 'display_name' | 'context_window'>

export function contextUsageCapacity(usage: ContextUsage, catalog?: readonly ContextModel[]) {
  const model = usage.model ? catalog?.find(candidate => candidate.id === usage.model) : undefined
  const total = usage.modelContextWindow ?? model?.context_window
  return { modelName: model?.display_name ?? usage.model, total: total && total > 0 ? total : null }
}

export type ContextPanelRow = ContextDetails['categories'][number] | {
  id: 'used' | 'input' | 'cached' | 'output' | 'reasoning'
  kind: 'used' | 'included'
  tokens: number
}

export function contextPanelRows(usage: ContextUsage, total: number | null): ContextPanelRow[] {
  const categories = usage.details?.categories ?? []
  const used: ContextPanelRow[] = categories.filter(row => row.kind === 'used' && row.tokens > 0)
    .sort((left, right) => right.tokens - left.tokens)
  if (!used.length) {
    const counts = usage.breakdown
    if (counts) {
      const cached = counts.cachedInputTokens ?? 0
      used.push(
        { id: 'input', kind: 'used', tokens: counts.inputTokens - cached },
        { id: 'cached', kind: 'used', tokens: cached },
        { id: 'output', kind: 'used', tokens: counts.outputTokens },
      )
      if (counts.reasoningOutputTokens) {
        used.push({ id: 'reasoning', kind: 'included', tokens: counts.reasoningOutputTokens })
      }
    } else used.push({ id: 'used', kind: 'used', tokens: usage.usedTokens })
  }
  const attributed = used.reduce((sum, row) => row.kind === 'used' ? sum + row.tokens : sum, 0)
  if (attributed < usage.usedTokens) {
    used.push({ id: 'other', kind: 'used', tokens: usage.usedTokens - attributed })
  }
  const buffers = categories.filter(row => row.kind === 'buffer' && row.tokens > 0)
  const reserved = buffers.reduce((sum, row) => sum + row.tokens, 0)
  const free = total === null ? [] : [categories.find(row => row.kind === 'free') ?? {
    id: 'free_space' as const, kind: 'free' as const, tokens: Math.max(0, total - usage.usedTokens - reserved),
  }]
  return [...used.filter(row => row.tokens > 0 || row.id === 'used'), ...buffers, ...free,
    ...categories.filter(row => row.kind === 'deferred' && row.tokens > 0)]
}

export function readCodexContextUsage(data: unknown): ContextUsage | null {
  const parsed = codexUsageSchema.safeParse(data)
  if (!parsed.success) return null
  const { last, modelContextWindow } = parsed.data.tokenUsage
  return {
    usedTokens: last.totalTokens,
    modelContextWindow: modelContextWindow ?? null,
    breakdown: contextBreakdownSchema.safeParse(last).data ?? null,
  }
}

export function isContextUsageEvent(kind: string): boolean {
  return kind === 'usage.updated' || kind === 'usage_update' || kind === contextUsageEvent || kind === contextCompactedEvent
}

function readLocalContextUsage(agent: AgentId, kind: string, data: unknown): ContextUsage | null {
  if (kind === 'usage.updated' && agent === 'codex') return readCodexContextUsage(data)
  if (kind === 'usage_update') {
    const { data: usage } = acpUsageSchema.safeParse(data)
    return usage ? { usedTokens: usage.used, modelContextWindow: usage.size, breakdown: null } : null
  }
  if (kind === contextUsageEvent) return contextUsageSchema.safeParse(data).data ?? null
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

export function selectLocalCompaction(
  messages: readonly Message[],
  events: readonly AgentEvent[],
  taskId: string | null,
  agent: AgentId | null,
): string | null {
  if (!taskId || !agent) return null
  let latest: string | null = null
  let latestTime = -Infinity
  function read(data: unknown) {
    const parsed = contextCompactedSchema.safeParse(data)
    if (!parsed.success) return
    const time = Date.parse(parsed.data.at)
    if (time > latestTime) {
      latestTime = time
      latest = parsed.data.at
    }
  }
  for (const event of events) {
    if (event.task_id === taskId && event.agent === agent && event.kind === contextCompactedEvent) read(event.data)
  }
  for (const message of messages) {
    if (message.task_id !== taskId || message.agent !== agent || message.role !== 'assistant') continue
    for (const part of message.parts) {
      if (part?.type === 'event' && part.kind === contextCompactedEvent) read(part.data)
    }
  }
  return latest
}

export interface ContextCompaction {
  id: string
  at: number
}

/** Standalone completions are stored outside replies. Inline compactions keep their existing presentation. */
export function selectStandaloneCompactions(
  messages: readonly Message[],
  events: readonly AgentEvent[],
  taskId: string | null,
): ContextCompaction[] {
  if (!taskId) return []
  const completed = new Map<string, ContextCompaction & { agent: AgentId }>()
  for (const event of events) {
    if (event.task_id !== taskId || event.kind !== contextCompactedEvent) continue
    const { data } = contextCompactedSchema.safeParse(event.data)
    if (data) completed.set(event.id, { id: event.id, at: Date.parse(data.at), agent: event.agent })
  }
  if (completed.size === 0) return []
  const inlineCompletions = new Set<string>()
  for (const message of messages) {
    if (message.task_id !== taskId || message.role !== 'assistant') continue
    for (const part of message.parts) {
      if (part?.type !== 'event' || part.kind !== contextCompactedEvent) continue
      const { data } = contextCompactedSchema.safeParse(part.data)
      if (data) inlineCompletions.add(message.agent + '/' + Date.parse(data.at))
    }
  }
  // Discard older completions when the transcript has no history before them.
  const firstMessageAt = Date.parse(messages[0]?.created_at ?? '')
  return [...completed.values()]
    .filter(event => event.at >= firstMessageAt && !inlineCompletions.has(event.agent + '/' + event.at))
    .sort((left, right) => left.at - right.at)
    .map(({ id, at }) => ({ id, at }))
}
