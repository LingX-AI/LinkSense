import { z } from 'zod'

declare const __AGENT_CDN__: string
export const agentCdnDomain = z.hostname().regex(/\.[a-z]{2,63}$/iu)
export const localRuntimeCdn = typeof __AGENT_CDN__ === 'string' ? __AGENT_CDN__ : ''

// Local CLI identities also appear in saved drafts and encrypted device grants.
export const localAgentIdSchema = z.enum(['claude', 'codex', 'dsh', 'pi'])
export type AgentId = z.infer<typeof localAgentIdSchema>

// Pinned desktop downloads. A compatible local CLI always takes precedence.
export const localRuntimeVersions = {
  codex: '0.177.4', pi: '1.10.0', dsh: '0.2.2-rc.5', claude: '2.1.257',
} as const satisfies Record<AgentId, string>

export interface RuntimeSummary {
  source: 'system' | 'managed' | 'missing' | 'incompatible'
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
