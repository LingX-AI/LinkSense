import type { AgentId } from '../shared/local-agents.ts'
import type { CapabilitySource } from '../shared/protocol.ts'

export type LocalMcpSource = 'global' | 'codex' | 'claude' | 'pi' | 'cursor' | 'gemini'

/** Capabilities a local agent already owns natively and can use without importing. */
const agentSources: Record<AgentId, { skills: readonly CapabilitySource[]; mcp: readonly LocalMcpSource[] }> = {
  codex: { skills: ['global', 'codex'], mcp: ['global', 'codex'] },
  claude: { skills: ['global', 'claude'], mcp: ['global', 'claude'] },
  pi: { skills: ['global', 'pi'], mcp: ['global', 'pi'] },
  'ai-sdk': { skills: ['global'], mcp: ['global'] },
  dsh: { skills: [], mcp: ['global'] },
}

const autoSkillSources = new Set(Object.values(agentSources).flatMap(entry => entry.skills))
const autoMcpSources = new Set(Object.values(agentSources).flatMap(entry => entry.mcp))

export function skillSourcesForAgent(agent: AgentId): readonly CapabilitySource[] {
  return agentSources[agent].skills
}

export function mcpSourcesForAgent(agent: AgentId): readonly LocalMcpSource[] {
  return agentSources[agent].mcp
}

export function isAutoSkillSource(source: CapabilitySource): boolean {
  return autoSkillSources.has(source)
}

export function isAutoMcpSource(source: LocalMcpSource): boolean {
  return autoMcpSources.has(source)
}
