import { z } from 'zod'
import { localAgentIdSchema, type AgentId, type RuntimeSummary } from '../shared/local-agents.ts'

const agents = z.array(z.object({
  id: localAgentIdSchema, name: z.string(), available: z.boolean(), command: z.string(), hint: z.string().optional(),
}))

export function localAgentList(input: unknown, runtimes: ReadonlyMap<AgentId, RuntimeSummary>) {
  const canLaunch = (id: AgentId): boolean => {
    const source = runtimes.get(id)?.source
    return source === 'system' || source === 'managed'
  }
  return agents.parse(input).map(agent => ({
    ...agent,
    runtime: runtimes.get(agent.id),
    available: agent.available && canLaunch(agent.id),
  }))
}
