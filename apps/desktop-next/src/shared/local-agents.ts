import { aiHarnessKindSchema } from '@linksense/shared/ai-harness'
import { AI_HARNESS_VERSIONS } from '@linksense/ai-adapter/versions'
import { z } from 'zod'

declare const __AGENT_CDN__: string
export const agentCdnDomain = z.hostname().regex(/\.[a-z]{2,63}$/iu)
export const localRuntimeCdn = typeof __AGENT_CDN__ === 'string' ? __AGENT_CDN__ : ''

export const localAgentIdSchema = aiHarnessKindSchema
export type AgentId = z.infer<typeof localAgentIdSchema>
export type CliAgent = Extract<AgentId, 'codex' | 'claude'>

export function requiresCli(agent: AgentId): agent is CliAgent {
  return agent === 'codex' || agent === 'claude'
}

// Desktop targets follow the Agent Adapter. A compatible local CLI always takes precedence.
export const localRuntimeVersions = AI_HARNESS_VERSIONS.runtimes satisfies Record<AgentId, string>

export interface RuntimeSummary {
  source: 'builtin' | 'system' | 'managed' | 'missing' | 'incompatible' | 'missing-bash'
  version: string | null
  downloadBytes: number | null
}
export type RuntimeFailure = 'network' | 'integrity' | 'storage' | 'unsupported' | 'busy' | 'cancelled'
export type RuntimeResult = { ok: true } | { ok: false; reason: RuntimeFailure }
export interface RuntimeProgress {
  agent: AgentId
  received: number
  total: number
}
