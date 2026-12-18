import path from 'node:path'
import { parse } from 'smol-toml'
import { modelIdentifierSchema, reasoningEffortSchema } from '@linksense/shared'
import { z } from 'zod'
import type { CliModelSummary } from '../shared/protocol'
import { localAgentIdSchema, type AgentId, type RuntimeSummary } from '../shared/local-agents.ts'
import type { CapabilityPaths } from './desktop-paths'
import type { CodexModelConfig } from './model-providers'
import { readLocalConfig } from './local-config.ts'
import { resolveClaudeBinary } from './claude-binary.ts'

// Only model routing fields may cross into the private Codex home. Never pass
// a user config file, auth data, hooks, approval policies or the user's MCP list.
const endpoint = z.string().url().refine(value => {
  const url = new URL(value)
  return !url.username && !url.password && !url.search && !url.hash &&
    (url.protocol === 'https:' || (url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
})
const codexSettings = z.object({
  model: modelIdentifierSchema.optional(),
  model_reasoning_effort: reasoningEffortSchema.optional(),
  model_catalog_json: z.string().min(1).max(4096).optional(),
  openai_base_url: endpoint.optional(),
  model_provider: z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/).optional(),
  model_providers: z.record(z.string(), z.unknown()).optional(),
})
const responseProvider = z.object({
  base_url: endpoint,
  wire_api: z.literal('responses').optional(),
  env_key: z.string().regex(/^[A-Z_][A-Z0-9_]*$/).refine(key => !key.startsWith('LINKSENSE_')).optional(),
  requires_openai_auth: z.boolean().optional(),
  // Never silently strip inline authentication and send the task without it.
  experimental_bearer_token: z.never().optional(),
  http_headers: z.never().optional(),
  env_http_headers: z.never().optional(),
})

export function cliModelConfigPath(directory: string, agent: 'codex' | 'claude'): string {
  return path.join(directory, agent === 'codex' ? 'config.toml' : 'settings.json')
}

async function readCodex(directory: string): Promise<{ summary: CliModelSummary; args: string[]; customModel?: string }> {
  const text = await readLocalConfig(cliModelConfigPath(directory, 'codex'))
  if (text === null) return { summary: {}, args: [] }
  const config = codexSettings.parse(parse(text))
  const { model, model_reasoning_effort: effort, model_provider: provider } = config
  const args: string[] = []
  if (model) args.push(`model=${JSON.stringify(model)}`)
  if (effort) args.push(`model_reasoning_effort=${JSON.stringify(effort)}`)
  if (config.model_catalog_json) {
    const catalog = path.resolve(directory, config.model_catalog_json)
    args.push(`model_catalog_json=${JSON.stringify(catalog)}`)
  }
  if (provider && provider !== 'openai') {
    const entry = responseProvider.parse(config.model_providers?.[provider])
    const fields = [`name=${JSON.stringify(provider)}`, 'wire_api="responses"',
      `base_url=${JSON.stringify(entry.base_url)}`, `requires_openai_auth=${entry.requires_openai_auth ?? false}`]
    if (entry.env_key) fields.push(`env_key=${JSON.stringify(entry.env_key)}`)
    args.push(`model_provider=${JSON.stringify(provider)}`, `model_providers.${provider}={${fields.join(',')}}`)
  } else if (config.openai_base_url) {
    args.push(`openai_base_url=${JSON.stringify(config.openai_base_url)}`)
  }
  // With no local catalog, a custom endpoint only vouches for its configured
  // model. Built-in Codex suggestions need not be served by that endpoint.
  const custom = config.openai_base_url || (provider && provider !== 'openai')
  return { summary: { model, effort }, args, customModel: custom && !config.model_catalog_json ? model : undefined }
}

export async function codexModelDefaults(directory: string): Promise<CodexModelConfig> {
  try {
    const { args, customModel } = await readCodex(directory)
    return {
      args,
      apiKey: null,
      ...(customModel ? { catalog: [{ id: customModel, name: customModel }] } : {}),
    }
  } catch {
    // Parser errors can include raw lines from the user's configuration.
    throw new Error('CLI_MODEL_CONFIG_INVALID')
  }
}

const claudeId = z.string().trim().max(240).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]*(?:\[1m\])?$/i)
const claudeSettings = z.object({
  model: claudeId.nullish(),
  effortLevel: reasoningEffortSchema.nullish().catch(undefined),
  env: z.record(z.string(), z.unknown()).optional(),
})

async function readClaude(directory: string, env: NodeJS.ProcessEnv): Promise<CliModelSummary> {
  const text = await readLocalConfig(cliModelConfigPath(directory, 'claude'))
  const settings = claudeSettings.parse(text === null ? {} : JSON.parse(text))
  const field = (name: string) => env[name] ?? settings.env?.[name]
  const id = claudeId.nullish().parse(field('ANTHROPIC_MODEL') ?? settings.model)
  const alias = id?.match(/^(opus|sonnet|haiku|fable)(?:\[1m\])?$/i)?.[1]
  const target = alias && claudeId.optional().parse(field(`ANTHROPIC_DEFAULT_${alias.toUpperCase()}_MODEL`))
  const effort = reasoningEffortSchema.safeParse(field('CLAUDE_CODE_EFFORT_LEVEL') ?? settings.effortLevel)
  return { model: target || id || undefined, effort: effort.success ? effort.data : undefined }
}

/** No SDK or CLI needs to start just to render the settings screen. */
export async function cliModelSummaries(paths: CapabilityPaths, env: NodeJS.ProcessEnv): Promise<Record<'codex' | 'claude', CliModelSummary>> {
  const [codex, claude] = await Promise.all([
    readCodex(paths.codex).then(value => value.summary).catch(() => ({ unreadable: true })),
    readClaude(paths.claude, env).catch(() => ({ unreadable: true })),
  ])
  return { codex, claude }
}

const agents = z.array(z.object({
  id: localAgentIdSchema, name: z.string(), available: z.boolean(), command: z.string(), hint: z.string().optional(),
}))

export async function localAgentList(input: unknown, paths: CapabilityPaths, runtimes?: ReadonlyMap<AgentId, RuntimeSummary>) {
  const summaries = await cliModelSummaries(paths, process.env)
  const canLaunch = (id: AgentId): boolean => {
    if (!runtimes) return id !== 'claude' || !!resolveClaudeBinary({ home: paths.home })
    const source = runtimes.get(id)?.source
    return source === 'system' || source === 'managed'
  }
  return agents.parse(input).map(agent => ({
    ...agent,
    runtime: runtimes?.get(agent.id),
    available: agent.available && canLaunch(agent.id),
    cliModel: agent.id === 'codex' || agent.id === 'claude' ? summaries[agent.id] : undefined,
  }))
}
