import type { Part } from '../../shared/protocol'

export interface ChildAgent {
  id: string
  parentId?: string
  name: string
  status: string
  model?: string
  activities: unknown[]
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
/** Only normalized events are interpreted here. No provider tool names or prose. */
export function childAgents(parts: Part[]): ChildAgent[] {
  const children = new Map<string, ChildAgent>()
  for (const part of parts) {
    if (part.type !== 'event' || part.kind !== 'agent.updated') continue
    const data = record(part.data)
    if (typeof data.id !== 'string') continue
    const old = children.get(data.id)
    const activities = old?.activities ?? []
    if (data.activity) activities.push(data.activity)
    children.set(data.id, {
      id: data.id,
      parentId:
        typeof data.parentId === 'string' ? data.parentId : old?.parentId,
      name: typeof data.name === 'string' ? data.name : old?.name || data.id,
      status:
        typeof data.status === 'string'
          ? data.status
          : old?.status || 'unknown',
      model: typeof data.model === 'string' ? data.model : old?.model,
      activities,
    })
  }
  return [...children.values()]
}

export function isRuntimeActivity(kind: string): boolean {
  return kind === 'agent.updated' || kind === 'provider.unknown' || kind === 'runtime.error'
}

function agentState(status: string) {
  switch (status) {
    case 'running': case 'inProgress': case 'in_progress': case 'active': return 'inProgress'
    case 'pending': case 'queued': return 'pending'
    case 'completed': case 'done': return 'completed'
    case 'failed': case 'error': return 'failed'
    case 'interrupted': case 'cancelled': return 'interrupted'
    default: return 'unknown'
  }
}

export function activitySummary(parts: Part[]) {
  const agents = childAgents(parts).map(agent => ({
    id: agent.id,
    label: agent.name && agent.name !== agent.id ? agent.name : null,
    state: agentState(agent.status),
    model: agent.model,
  }))
  let errors = 0
  let additional = 0
  for (const part of parts) {
    if (part.type !== 'event') continue
    if (part.kind === 'provider.unknown') additional++
    if (part.kind === 'runtime.error') errors++
  }
  return { agents, errors, additional, running: agents.filter(agent => agent.state === 'inProgress').length }
}
