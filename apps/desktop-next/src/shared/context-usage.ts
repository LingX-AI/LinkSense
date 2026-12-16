import { z } from 'zod'

const tokens = z.int().nonnegative()
export const contextCategoryId = z.enum([
  'messages', 'skills', 'system_prompt', 'system_tools', 'mcp_tools', 'memory_files',
  'mcp_instructions', 'custom_agents', 'free_space', 'autocompact_buffer', 'compact_buffer',
  'mcp_tools_deferred', 'system_tools_deferred', 'other',
])
export type ContextCategoryId = z.infer<typeof contextCategoryId>

export const contextCategoryKind = z.enum(['used', 'free', 'buffer', 'deferred'])
export const contextDetailItem = z.object({
  name: z.string().min(1).max(180),
  source: z.string().min(1).max(120).optional(),
  tokens,
})
export type ContextDetailItem = z.infer<typeof contextDetailItem>
export const contextDetailLimit = 500

const detailsSchema = z.object({
  categories: z.array(z.object({ id: contextCategoryId, kind: contextCategoryKind, tokens })).max(32),
  groups: z.array(z.object({
    id: contextCategoryId,
    count: tokens,
    items: z.array(contextDetailItem).max(contextDetailLimit),
  })).max(12),
  autoCompact: z.object({ enabled: z.boolean(), thresholdTokens: z.int().positive().optional() }).optional(),
})
export type ContextDetails = z.infer<typeof detailsSchema>

export const claudeContextUsageSchema = z.object({
  usedTokens: tokens,
  modelContextWindow: z.int().positive(),
  details: detailsSchema.optional().catch(undefined),
})
export type ClaudeContextUsage = z.infer<typeof claudeContextUsageSchema>
export const contextCompactedEvent = 'context.compacted'
export const contextCompactedSchema = z.object({ at: z.iso.datetime() })

export const autoCompactConfigId = 'auto_compact_window'
export const autoCompactWindowOptions = ['auto', '1000000', '500000', '400000', '300000', '200000', '100000'] as const
export const autoCompactWindow = z.enum(autoCompactWindowOptions)
export type AutoCompactWindow = z.infer<typeof autoCompactWindow>
