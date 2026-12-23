import type { Part } from '../../shared/protocol'
import { parseDevServerPart, type DevServerPartData } from '../../shared/dev-server.ts'
import { activitySummary } from './runtimePresentation.ts'

export interface ComposerAgentActivity {
  id: string
  name: string
  model?: string
  state: 'inProgress' | 'pending' | 'failed' | 'interrupted'
}

export interface ComposerBackgroundActivity {
  devServers: DevServerPartData[]
  agents: ComposerAgentActivity[]
  attentionCount: number
  runningCount: number
}

const AGENT_ORDER: Record<ComposerAgentActivity['state'], number> = {
  failed: 0,
  interrupted: 1,
  inProgress: 2,
  pending: 3,
}

/**
 * Keep only the background work that still matters above the composer:
 * running development servers and live/attention child agents. Completed
 * agents and stopped servers remain in the transcript instead of lingering here.
 */
export function composerBackgroundActivity(
  parts: readonly Part[],
  busy: boolean,
): ComposerBackgroundActivity {
  const latestServers = new Map<string, DevServerPartData>()
  for (const part of parts) {
    if (part.type !== 'event' || part.kind !== 'dev_server') continue
    const server = parseDevServerPart(part.data)
    if (server) latestServers.set(server.id, server)
  }
  const devServers = [...latestServers.values()].filter(server => server.status === 'running')

  const { agents: runtimeAgents } = activitySummary(parts as Part[])
  const agents: ComposerAgentActivity[] = []
  for (const agent of runtimeAgents) {
    if (agent.state === 'failed' || agent.state === 'interrupted') {
      if (!busy) continue
    } else if (agent.state !== 'inProgress' && agent.state !== 'pending') {
      continue
    }
    agents.push({
      id: agent.id,
      name: agent.label ?? '',
      ...(agent.model ? { model: agent.model } : {}),
      state: agent.state,
    })
  }
  agents.sort((left, right) => AGENT_ORDER[left.state] - AGENT_ORDER[right.state])

  const attentionCount = agents.filter(agent => agent.state === 'failed' || agent.state === 'interrupted').length
  const runningCount = agents.filter(agent => agent.state === 'inProgress').length
  return { devServers, agents, attentionCount, runningCount }
}