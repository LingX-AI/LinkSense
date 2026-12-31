import { z } from 'zod'
import {
  contextCategoryId, contextCategoryKind, contextDetailLimit,
  type ClaudeContextUsage, type ContextCategoryId, type ContextDetailItem, type ContextDetails,
} from '../../shared/context-usage.ts'

const nativeRows = z.array(z.unknown()).catch([])
const tokens = z.int().nonnegative()
const nativeUsage = z.object({
  totalTokens: tokens,
  rawMaxTokens: z.int().positive().optional().catch(undefined),
  maxTokens: z.int().positive().optional().catch(undefined),
  isAutoCompactEnabled: z.boolean().optional().catch(undefined),
  autoCompactThreshold: z.int().positive().optional().catch(undefined),
  categories: nativeRows,
  memoryFiles: nativeRows,
  mcpTools: nativeRows,
  mcpInstructions: nativeRows,
  deferredBuiltinTools: nativeRows,
  agents: nativeRows,
  skills: z.object({ totalSkills: tokens, skillFrontmatter: nativeRows }).optional().catch(undefined),
})

const categoryRow = z.object({
  id: contextCategoryId.optional().catch(undefined),
  name: z.string().optional().catch(undefined),
  kind: contextCategoryKind.optional().catch(undefined),
  isDeferred: z.boolean().optional().catch(undefined),
  tokens,
})
const shortName = z.string().trim().min(1).transform(value => value.slice(0, 180))
const shortSource = z.string().trim().min(1).transform(value => {
  const parts = value.replaceAll('\\', '/').split('/').filter(Boolean)
  return (parts.length > 1 ? parts.at(-1)! : value).slice(0, 120)
}).optional().catch(undefined)
const namedTokens = z.object({ name: shortName, source: shortSource, tokens })
const memoryFile = z.object({ path: z.string().min(1), type: shortSource, tokens })
const mcpTool = z.object({ name: shortName, serverName: shortSource, tokens, isLoaded: z.boolean().optional() })
const mcpInstruction = z.object({ serverName: shortName, tokens })
const customAgent = z.object({ agentType: shortName, source: shortSource, tokens })
const legacyCategories = new Map<string, ContextCategoryId>([
  ['messages', 'messages'],
  ['skills', 'skills'],
  ['system prompt', 'system_prompt'],
  ['system tools', 'system_tools'],
  ['mcp tools', 'mcp_tools'],
  ['memory files', 'memory_files'],
  ['mcp server instructions', 'mcp_instructions'],
  ['custom agents', 'custom_agents'],
  ['free space', 'free_space'],
  ['autocompact buffer', 'autocompact_buffer'],
  ['auto-compact buffer', 'autocompact_buffer'],
  ['compact buffer', 'compact_buffer'],
  ['mcp tools (deferred)', 'mcp_tools_deferred'],
  ['system tools (deferred)', 'system_tools_deferred'],
])

function rows<T>(schema: z.ZodType<T>, data: readonly unknown[], limit = contextDetailLimit): T[] {
  return data.slice(0, limit).flatMap(raw => {
    const parsed = schema.safeParse(raw)
    return parsed.success ? [parsed.data] : []
  })
}

function categories(data: readonly unknown[]): ContextDetails['categories'] {
  const result = new Map<string, ContextDetails['categories'][number]>()
  for (const row of rows(categoryRow, data, 32)) {
    let id = row.id ?? legacyCategories.get(row.name?.trim().toLowerCase() ?? '')
    if (!id && !row.kind) continue
    if (row.isDeferred && id === 'mcp_tools') id = 'mcp_tools_deferred'
    if (row.isDeferred && id === 'system_tools') id = 'system_tools_deferred'
    const kind = row.isDeferred || id?.endsWith('_deferred') ? 'deferred'
      : id === 'free_space' ? 'free' : id?.endsWith('_buffer') ? 'buffer' : row.kind ?? 'used'
    const category = { id: id ?? 'other', kind, tokens: row.tokens } satisfies ContextDetails['categories'][number]
    result.set(category.id + ':' + kind, category)
  }
  return [...result.values()]
}

function group(id: ContextCategoryId, items: ContextDetailItem[], count = items.length): ContextDetails['groups'] {
  if (!items.length) return []
  const unique = new Map<string, ContextDetailItem>()
  for (const item of items) {
    const key = JSON.stringify([item.name, item.source])
    const previous = unique.get(key)
    unique.set(key, previous ? { ...item, tokens: Math.min(Number.MAX_SAFE_INTEGER, previous.tokens + item.tokens) } : item)
  }
  return [{ id, count: Math.max(count, items.length), items: [...unique.values()] }]
}

export function normalizeClaudeContext(value: unknown): ClaudeContextUsage | null {
  const result = nativeUsage.safeParse(value)
  if (!result.success) return null
  const snapshot = result.data
  const modelContextWindow = snapshot.rawMaxTokens ?? snapshot.maxTokens
  if (modelContextWindow === undefined) return null
  const summary = { usedTokens: snapshot.totalTokens, modelContextWindow }
  const categoryDetails = categories(snapshot.categories)
  const tools = rows(mcpTool, snapshot.mcpTools).map(tool => ({
    name: tool.name, source: tool.serverName, tokens: tool.tokens, deferred: tool.isLoaded === false,
  }))
  const memory = rows(memoryFile, snapshot.memoryFiles).flatMap(file => {
    const name = file.path.split(/[\\/]/u).at(-1)?.trim().slice(0, 180)
    return name ? [{ name, source: file.type, tokens: file.tokens }] : []
  })
  const agents = rows(customAgent, snapshot.agents).map(agent => ({
    name: agent.agentType, source: agent.source, tokens: agent.tokens,
  }))
  const instructions = rows(mcpInstruction, snapshot.mcpInstructions).map(item => ({ name: item.serverName, tokens: item.tokens }))
  const groups = [
    ...group('skills', rows(namedTokens, snapshot.skills?.skillFrontmatter ?? []), snapshot.skills?.totalSkills),
    ...group('memory_files', memory),
    ...group('mcp_tools', tools.filter(tool => !tool.deferred).map(({ name, source, tokens }) => ({ name, source, tokens }))),
    ...group('mcp_instructions', instructions),
    ...group('custom_agents', agents),
    ...group('mcp_tools_deferred', tools.filter(tool => tool.deferred).map(({ name, source, tokens }) => ({ name, source, tokens }))),
    ...group('system_tools_deferred', rows(namedTokens, snapshot.deferredBuiltinTools)),
  ]
  const autoCompact = snapshot.isAutoCompactEnabled === undefined ? undefined : {
    enabled: snapshot.isAutoCompactEnabled,
    ...(snapshot.autoCompactThreshold && { thresholdTokens: snapshot.autoCompactThreshold }),
  }
  return categoryDetails.length || groups.length || autoCompact
    ? { ...summary, details: { categories: categoryDetails, groups, ...(autoCompact && { autoCompact }) } }
    : summary
}
