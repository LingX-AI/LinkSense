import { z } from 'zod'
import { outputSampleEvent, outputSampleSchema, outputTokenCountSchema } from '../../shared/output-sample.ts'
import type { AgentEvent, AgentId, Message } from '../../shared/protocol'

const count = z.int().nonnegative()
const tokenPair = z.object({ inputTokens: count, outputTokens: outputTokenCountSchema })
const codexTotals = z.object({ tokenUsage: z.object({ total: tokenPair }) })
const claudeTotals = z.object({
  usage: z.object({
    input_tokens: count,
    output_tokens: outputTokenCountSchema,
    cache_read_input_tokens: count.nullish(),
    cache_creation_input_tokens: count.nullish(),
  }),
})

export interface SessionTokenTotals { input: bigint; output: bigint }

export interface SessionFooterStats {
  tokens: SessionTokenTotals | null
  tokensPerSecond: number | null
}

export function selectSessionFooterStats(
  messages: readonly Message[],
  taskId: string,
  agent: AgentId,
  backgroundUsage?: AgentEvent,
): SessionFooterStats {
  let tokens: SessionTokenTotals | null = null
  let tokensPerSecond: number | null = null
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.role !== 'assistant' || message.status === 'streaming' || message.task_id !== taskId || message.agent !== agent) continue
    let output = 0
    let decode = 0
    for (let partIndex = message.parts.length - 1; partIndex >= 0; partIndex--) {
      const part = message.parts[partIndex]
      if (part?.type !== 'event') continue
      if (tokensPerSecond === null && message.status === 'done' && part.kind === outputSampleEvent) {
        const sample = outputSampleSchema.safeParse(part.data).data
        if (sample) {
          output += sample.outputTokens
          decode += sample.decodeMs
        }
      }
      if (agent === 'codex' && tokens === null && part.kind === 'usage.updated') {
        const total = codexTotals.safeParse(part.data).data?.tokenUsage.total
        if (total) {
          const background = backgroundUsage && Date.parse(backgroundUsage.created_at) > Date.parse(message.created_at)
            ? codexTotals.safeParse(backgroundUsage.data).data?.tokenUsage.total : null
          const current = background ?? total
          tokens = { input: BigInt(current.inputTokens), output: BigInt(current.outputTokens) }
        }
      }
    }
    if (decode > 0) tokensPerSecond = output * 1000 / decode
    if (agent === 'codex') {
      // Codex totals are cumulative in each native thread, so snapshots are never added together.
      if (tokens !== null && tokensPerSecond !== null) break
      continue
    }
    const usage = agent === 'claude' ? readClaudeTurnTokens(message) : readAcpTurnTokens(message)
    if (usage) tokens = { input: (tokens?.input ?? 0n) + usage.input, output: (tokens?.output ?? 0n) + usage.output }
  }
  if (agent === 'codex' && !tokens && backgroundUsage) {
    const total = codexTotals.safeParse(backgroundUsage.data).data?.tokenUsage.total
    if (total) tokens = { input: BigInt(total.inputTokens), output: BigInt(total.outputTokens) }
  }
  return { tokens, tokensPerSecond }
}

function readAcpTurnTokens(message: Message): SessionTokenTotals | null {
  const usage = tokenPair.safeParse(message.usage).data
  return usage ? { input: BigInt(usage.inputTokens), output: BigInt(usage.outputTokens) } : null
}

function readClaudeTurnTokens(message: Message): SessionTokenTotals | null {
  const part = message.parts.findLast(part => part?.type === 'event' && part.kind === 'usage.updated')
  const usage = claudeTotals.safeParse(part?.type === 'event' ? part.data : null).data?.usage
  if (!usage) return readAcpTurnTokens(message)
  return {
    input: BigInt(usage.input_tokens) + BigInt(usage.cache_read_input_tokens ?? 0) + BigInt(usage.cache_creation_input_tokens ?? 0),
    output: BigInt(usage.output_tokens),
  }
}
