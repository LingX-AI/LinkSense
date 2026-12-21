import type { CodexHostCapabilities, CodexMcpServerSummary, CodexSkillSummary } from '../../shared/protocol'

export type CapabilityEntry = CodexSkillSummary | CodexMcpServerSummary
export type CapabilityTone = 'ok' | 'warning' | 'danger' | 'muted'

const mcpStatusTones: Record<string, CapabilityTone> = {
  connected: 'ok',
  starting: 'muted',
  notStarted: 'muted',
  disabled: 'muted',
  cancelled: 'muted',
  authenticationRequired: 'warning',
  failed: 'danger',
}

export function mcpStatusTone(status?: string): CapabilityTone {
  return (status && mcpStatusTones[status]) || 'muted'
}

const stateTone: Record<CapabilityEntry['state'], CapabilityTone> = {
  installed: 'ok',
  available: 'ok',
  linked: 'ok',
  conflict: 'warning',
  changed: 'warning',
  missing: 'danger',
  unsupported: 'danger',
}

export function capabilityStateTone(state: CapabilityEntry['state']): CapabilityTone {
  return stateTone[state]
}

export function isCapabilityIssue(state: CapabilityEntry['state']): boolean {
  return state === 'conflict' || state === 'changed' || state === 'missing' || state === 'unsupported'
}

export interface CapabilityHealthSummary {
  mcpConnected: number
  mcpAttention: number
  issues: number
}

/** Aggregate health for the capability summary: connected servers, broken MCP status, and link issues. */
export function capabilityHealthSummary(data: Pick<CodexHostCapabilities, 'skills' | 'mcpServers'>): CapabilityHealthSummary {
  let mcpConnected = 0
  let mcpAttention = 0
  let issues = 0
  for (const server of data.mcpServers) {
    if (server.status === 'connected') mcpConnected++
    else if (server.status === 'failed' || server.status === 'authenticationRequired') mcpAttention++
    if (isCapabilityIssue(server.state)) issues++
  }
  for (const skill of data.skills) {
    if (isCapabilityIssue(skill.state)) issues++
  }
  return { mcpConnected, mcpAttention, issues }
}
