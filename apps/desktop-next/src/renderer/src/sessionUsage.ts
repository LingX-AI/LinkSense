import type { Message } from '../../shared/protocol'
import { readMessageOutput } from './messageOutput.ts'

export interface SessionUsageSummary {
  durationMs: number | null
  inputTokens: bigint | null
  outputTokens: bigint | null
}

export type SessionTokenTotals = { input_tokens: string; output_tokens: string } | null | undefined

function parseTokenCount(value: string | undefined): bigint | null {
  return value && /^\d{1,30}$/.test(value) ? BigInt(value) : null
}

/** Session totals: reported cloud token stats first, otherwise summed per-message readings. */
export function sessionUsage(messages: readonly Message[], tokens?: SessionTokenTotals): SessionUsageSummary {
  let durationMs: number | null = null
  const reportedOutput = parseTokenCount(tokens?.output_tokens)
  let outputTokens = reportedOutput
  const inputTokens = parseTokenCount(tokens?.input_tokens)
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    if (typeof message.duration_ms === 'number' && Number.isFinite(message.duration_ms) && message.duration_ms >= 0) {
      durationMs = (durationMs ?? 0) + message.duration_ms
    }
    if (reportedOutput === null) {
      const output = readMessageOutput(message)
      if (output?.kind === 'tokens') outputTokens = (outputTokens ?? 0n) + output.count
    }
  }
  return { durationMs, inputTokens, outputTokens }
}
