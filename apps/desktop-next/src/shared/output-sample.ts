import { z } from 'zod'

export const outputTokenCountSchema = z.int().nonnegative()
export const turnOutputEvent = 'model.output.tokens'
export const turnOutputSchema = z.object({ outputTokens: outputTokenCountSchema })
export const thinkingOutputEvent = 'model.thinking.tokens'
export const thinkingOutputSchema = z.object({ estimatedTokens: outputTokenCountSchema })

export const outputSampleEvent = 'model.output.measured'
export const outputSampleSchema = z.object({ outputTokens: z.int().positive(), decodeMs: z.number().positive() })
export type OutputSample = z.infer<typeof outputSampleSchema>
