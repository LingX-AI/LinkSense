import { z } from 'zod'

export const outputTokenCountSchema = z.int().nonnegative()
export const turnOutputEvent = 'model.output.tokens'
export const turnOutputSchema = z.object({ outputTokens: outputTokenCountSchema })
export const thinkingOutputEvent = 'model.thinking.tokens'
export const thinkingOutputSchema = z.object({ estimatedTokens: outputTokenCountSchema })
/** Cumulative per-turn token usage including cache breakdown when the provider reports it. */
export const turnUsageEvent = 'model.usage'
export const turnUsageSchema = z.object({
  inputTokens: outputTokenCountSchema.optional(),
  cachedInputTokens: outputTokenCountSchema.optional(),
  cacheWriteTokens: outputTokenCountSchema.optional(),
  outputTokens: outputTokenCountSchema.optional(),
})
