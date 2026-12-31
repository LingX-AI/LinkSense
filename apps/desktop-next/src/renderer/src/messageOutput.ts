import { z } from 'zod'
import {
  outputTokenCountSchema, thinkingOutputEvent, thinkingOutputSchema, turnOutputEvent, turnOutputSchema,
} from '../../shared/output-sample.ts'
import type { Message, Part } from '../../shared/protocol'

const codexSnapshot = z.object({
  threadId: z.string().optional(),
  turnId: z.string().optional(),
  tokenUsage: z.object({ total: turnOutputSchema, last: turnOutputSchema }),
})
const claudeResult = z.object({ usage: z.object({ output_tokens: outputTokenCountSchema }) })
const supplementaryCharacters = /[\u{10000}-\u{10FFFF}]/gu

export type MessageOutput =
  | { kind: 'tokens'; count: bigint }
  | { kind: 'thinking'; count: number }
  | { kind: 'characters'; count: number }

export function readMessageOutput(message: Message, recordedTokens?: bigint): MessageOutput | null {
  if (message.role !== 'assistant') return null
  if (recordedTokens !== undefined) return { kind: 'tokens', count: recordedTokens }

  const claude = message.agent === 'claude' ? lastEvent(message.parts, 'usage.updated') : undefined
  const result = claude !== undefined
    ? claudeResult.safeParse(claude).data?.usage.output_tokens
    : message.usage == null ? undefined : turnOutputSchema.safeParse(message.usage).data?.outputTokens
  if (result !== undefined) return { kind: 'tokens', count: BigInt(result) }
  if (message.agent === 'claude' && message.status === 'streaming') {
    const estimate = readThinkingEstimate(message.parts)
    if (estimate !== undefined) return { kind: 'thinking', count: estimate }
  }
  const streamed = lastEvent(message.parts, turnOutputEvent)
  const live = streamed === undefined ? undefined : turnOutputSchema.safeParse(streamed).data?.outputTokens
  const outputTokens = live ?? (message.agent === 'codex' ? readCodexOutput(message.parts) : undefined)
  if (outputTokens !== undefined) return { kind: 'tokens', count: BigInt(outputTokens) }

  let characters = 0
  for (const part of message.parts) {
    if (part?.type !== 'text') continue
    characters += part.text.length - (part.text.match(supplementaryCharacters)?.length ?? 0)
  }
  return characters ? { kind: 'characters', count: characters } : null
}

function readThinkingEstimate(parts: readonly Part[]): number | undefined {
  const latest = parts.findLast(part => {
    if (part?.type === 'event') return part.kind === thinkingOutputEvent || part.kind === turnOutputEvent
    return part?.type === 'tool_call' || (part?.type === 'text' && part.text.length > 0)
  })
  if (latest?.type === 'event' && latest.kind === thinkingOutputEvent) {
    return thinkingOutputSchema.safeParse(latest.data).data?.estimatedTokens
  }
  return undefined
}

function lastEvent(parts: readonly Part[], kind: string): unknown {
  const part = parts.findLast(part => part?.type === 'event' && part.kind === kind)
  return part?.type === 'event' ? part.data : undefined
}

function readCodexOutput(parts: readonly Part[]): number | undefined {
  let first: z.infer<typeof codexSnapshot> | undefined
  let latestTotal = 0
  for (const part of parts) {
    if (part?.type !== 'event' || part.kind !== 'usage.updated') continue
    const reading = codexSnapshot.safeParse(part.data).data
    if (!reading || reading.tokenUsage.last.outputTokens > reading.tokenUsage.total.outputTokens) continue
    first ??= reading
    if (reading.threadId !== first.threadId || reading.turnId !== first.turnId) continue
    latestTotal = Math.max(latestTotal, reading.tokenUsage.total.outputTokens)
  }
  if (!first) return undefined
  // The first captured request's last usage establishes the pre-turn baseline.
  return latestTotal - first.tokenUsage.total.outputTokens + first.tokenUsage.last.outputTokens
}
