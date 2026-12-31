import type { Message } from '../../shared/protocol'
import type { LinkSenseCloudTurn } from '../../shared/linksense'
import { turnUsageEvent, turnUsageSchema } from '../../shared/output-sample.ts'
import { cloudTurnDuration } from './cloudEvents.ts'
import { readMessageOutput } from './messageOutput.ts'

export interface SessionUsageSummary {
  durationMs: number | null
  requests: number
  succeeded: number
  failed: number
  cancelled: number
  inputTokens: bigint | null
  uncachedInputTokens: bigint | null
  cachedInputTokens: bigint | null
  cacheWriteTokens: bigint | null
  outputTokens: bigint | null
  timedReplies: number
  outputSpeed: number | null
}

export type SessionTokenTotals = { input_tokens: string; output_tokens: string } | null | undefined
export interface SessionCloudTurns {
  turns: readonly LinkSenseCloudTurn[]
  turnOutputs?: ReadonlyMap<string, bigint>
}

function parseTokenCount(value: string | undefined): bigint | null {
  return value && /^\d{1,30}$/.test(value) ? BigInt(value) : null
}

function lastTurnUsage(message: Message) {
  for (let index = message.parts.length - 1; index >= 0; index--) {
    const part = message.parts[index]
    if (part?.type !== 'event' || part.kind !== turnUsageEvent) continue
    const parsed = turnUsageSchema.safeParse(part.data)
    if (parsed.success) return parsed.data
  }
  return null
}

function cloudTurnUsage({ turns, turnOutputs }: SessionCloudTurns) {
  let durationMs: number | null = null
  let succeeded = 0
  let failed = 0
  let cancelled = 0
  let timedReplies = 0
  let measuredDuration = 0
  let measuredOutput = 0n
  for (const turn of turns) {
    if (turn.status === 'running') continue
    if (turn.status === 'completed') succeeded++
    else if (turn.status === 'failed') failed++
    else if (turn.status === 'interrupted') cancelled++
    const duration = cloudTurnDuration(turn)
    if (duration === null) continue
    durationMs = (durationMs ?? 0) + duration
    const output = turnOutputs?.get(turn.id)
    if (output === undefined || duration === 0) continue
    measuredDuration += duration
    measuredOutput += output
    timedReplies++
  }
  return {
    requests: succeeded + failed + cancelled, succeeded, failed, cancelled, durationMs, timedReplies,
    outputSpeed: measuredDuration > 0 && measuredOutput > 0n ? Number(measuredOutput) * 1000 / measuredDuration : null,
  }
}

/** Session totals: reported cloud token stats first, otherwise summed per-message readings. */
export function sessionUsage(
  messages: readonly Message[], tokens?: SessionTokenTotals, cloud?: SessionCloudTurns,
): SessionUsageSummary {
  let durationMs: number | null = null
  let requests = 0
  let succeeded = 0
  let failed = 0
  let cancelled = 0
  let timedReplies = 0
  let input = 0n
  let cached = 0n
  let cacheWrite = 0n
  let output = 0n
  let hasInput = false
  let hasCached = false
  let hasCacheWrite = false
  let hasOutput = false
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    if (message.status === 'done') { requests++; succeeded++ }
    else if (message.status === 'error') { requests++; failed++ }
    else if (message.status === 'cancelled') { requests++; cancelled++ }
    if (typeof message.duration_ms === 'number' && Number.isFinite(message.duration_ms) && message.duration_ms >= 0) {
      durationMs = (durationMs ?? 0) + message.duration_ms
      timedReplies++
    }
    const usage = lastTurnUsage(message)
    if (usage) {
      if (usage.inputTokens !== undefined) { input += BigInt(usage.inputTokens); hasInput = true }
      if (usage.cachedInputTokens !== undefined) { cached += BigInt(usage.cachedInputTokens); hasCached = true }
      if (usage.cacheWriteTokens !== undefined) { cacheWrite += BigInt(usage.cacheWriteTokens); hasCacheWrite = true }
      if (usage.outputTokens !== undefined) { output += BigInt(usage.outputTokens); hasOutput = true }
    } else {
      const reading = readMessageOutput(message)
      if (reading?.kind === 'tokens') { output += reading.count; hasOutput = true }
    }
  }
  const reportedInput = parseTokenCount(tokens?.input_tokens)
  const reportedOutput = parseTokenCount(tokens?.output_tokens)
  if (reportedInput !== null) {
    input = reportedInput
    hasInput = true
    cached = 0n
    cacheWrite = 0n
    hasCached = false
    hasCacheWrite = false
  }
  if (reportedOutput !== null) { output = reportedOutput; hasOutput = true }
  const inputTokens = hasInput ? input : null
  const cachedInputTokens = hasCached ? cached : null
  const cacheWriteTokens = hasCacheWrite ? cacheWrite : null
  const uncached = inputTokens === null
    ? null
    : inputTokens - (cachedInputTokens ?? 0n) - (cacheWriteTokens ?? 0n)
  return {
    durationMs,
    requests,
    succeeded,
    failed,
    cancelled,
    inputTokens,
    uncachedInputTokens: uncached === null ? null : uncached < 0n ? 0n : uncached,
    cachedInputTokens,
    cacheWriteTokens,
    outputTokens: hasOutput ? output : null,
    timedReplies,
    outputSpeed: durationMs && output > 0n ? Number(output) * 1000 / durationMs : null,
    ...(cloud ? cloudTurnUsage(cloud) : {}),
  }
}
