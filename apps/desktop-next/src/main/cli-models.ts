import { z } from 'zod'
import { localAgentIdSchema, type AgentId, type RuntimeSummary } from '../shared/local-agents.ts'

const agents = z.array(z.object({
  id: localAgentIdSchema, name: z.string(), available: z.boolean(), command: z.string(), hint: z.string().optional(),
}))

export function localAgentList(input: unknown, runtimes: ReadonlyMap<AgentId, RuntimeSummary>, missingBash = false) {
  const canLaunch = (id: AgentId): boolean => {
    const source = runtimes.get(id)?.source
    return source === 'builtin' || source === 'system' || source === 'managed'
  }
  return agents.parse(input).map(agent => ({
    ...agent,
    runtime: missingBash ? { source: 'missing-bash' as const, version: null, downloadBytes: null } : runtimes.get(agent.id),
    available: !missingBash && agent.available && canLaunch(agent.id),
  }))
}
