import type { Part } from '../../shared/protocol'

export interface ChildAgent {
  id: string
  parentId?: string
  name: string
  status: string
  model?: string
  activities: unknown[]
}

export type AgentActivityKind = 'started' | 'updated' | 'completed' | 'interrupted' | 'failed'

export interface AgentActivityEntry {
  kind: AgentActivityKind
}

export interface ChildAgentTreeEntry {
  agent: ChildAgent
  depth: number
}

export type PlanStepStatus = 'pending' | 'inProgress' | 'completed' | 'unknown'

export interface PlanStep {
  text: string
  status: PlanStepStatus
}

export interface TaskPlan {
  entries: PlanStep[]
  completed: number
  total: number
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

/**
 * Normalize only bounded activity lifecycle kinds. Raw activity payloads and
 * free-form provider text never reach the UI.
 */
export function agentActivities(activities: unknown[]): AgentActivityEntry[] {
  const entries: AgentActivityEntry[] = []
  for (const value of activities) {
    if (entries.length >= 64) break
    const item = record(value)
    const raw = typeof item.kind === 'string'
      ? item.kind
      : typeof item.type === 'string'
        ? item.type
        : typeof item.status === 'string'
          ? item.status
          : typeof item.event === 'string'
            ? item.event
            : null
    if (!raw) continue
    const normalized = raw.toLowerCase().replace(/[_\s-]/g, '')
    if (normalized === 'started' || normalized === 'start' || normalized === 'spawned') {
      entries.push({ kind: 'started' })
    } else if (
      normalized === 'interacted' || normalized === 'updated' || normalized === 'update' ||
      normalized === 'inprogress' || normalized === 'running' || normalized === 'active'
    ) {
      entries.push({ kind: 'updated' })
    } else if (normalized === 'completed' || normalized === 'complete' || normalized === 'done') {
      entries.push({ kind: 'completed' })
    } else if (
      normalized === 'interrupted' || normalized === 'cancelled' || normalized === 'canceled' ||
      normalized === 'shutdown' || normalized === 'notfound'
    ) {
      entries.push({ kind: 'interrupted' })
    } else if (normalized === 'failed' || normalized === 'error' || normalized === 'errored') {
      entries.push({ kind: 'failed' })
    }
  }
  return entries
}

/** Flatten the parent/child relation in stable event order and indent nested agents. */
export function childAgentTree(agents: ChildAgent[]): ChildAgentTreeEntry[] {
  const ids = new Set(agents.map(agent => agent.id))
  const children = new Map<string, ChildAgent[]>()
  const roots: ChildAgent[] = []
  for (const agent of agents) {
    if (agent.parentId && ids.has(agent.parentId) && agent.parentId !== agent.id) {
      const siblings = children.get(agent.parentId) ?? []
      siblings.push(agent)
      children.set(agent.parentId, siblings)
    } else {
      roots.push(agent)
    }
  }
  const ordered: ChildAgentTreeEntry[] = []
  const visited = new Set<string>()
  const visit = (agent: ChildAgent, depth: number) => {
    if (visited.has(agent.id)) return
    visited.add(agent.id)
    ordered.push({ agent, depth: Math.min(depth, 8) })
    for (const child of children.get(agent.id) ?? []) visit(child, depth + 1)
  }
  for (const root of roots) visit(root, 0)
  for (const agent of agents) visit(agent, 0)
  return ordered
}

export function isRuntimeActivity(kind: string): boolean {
  return kind === 'agent.updated' || kind === 'provider.unknown' || kind === 'runtime.error'
}

function agentState(status: string) {
  switch (status) {
    case 'running': case 'inProgress': case 'in_progress': case 'active': case 'started': case 'interacted': return 'inProgress'
    case 'pending': case 'queued': case 'pendingInit': return 'pending'
    case 'completed': case 'done': return 'completed'
    case 'failed': case 'error': case 'errored': return 'failed'
    case 'interrupted': case 'cancelled': case 'shutdown': case 'notFound': return 'interrupted'
    default: return 'unknown'
  }
}

export function activitySummary(parts: Part[]) {
  const agents = childAgentTree(childAgents(parts)).map(({ agent, depth }) => ({
    id: agent.id,
    label: agent.name && agent.name !== agent.id ? agent.name : null,
    state: agentState(agent.status),
    model: agent.model,
    parentId: agent.parentId,
    depth,
    activities: agentActivities(agent.activities),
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

function planStatus(value: unknown): PlanStepStatus {
  if (typeof value !== 'string') return 'unknown'
  const normalized = value.toLowerCase().replace(/[_\s-]/g, '')
  if (normalized === 'pending' || normalized === 'queued') return 'pending'
  if (normalized === 'inprogress' || normalized === 'active' || normalized === 'running') return 'inProgress'
  if (normalized === 'completed' || normalized === 'complete' || normalized === 'done') return 'completed'
  return 'unknown'
}

function planEntries(value: unknown): PlanStep[] | null {
  if (!Array.isArray(value)) return null
  const entries: PlanStep[] = []
  for (const item of value.slice(0, 200)) {
    const entry = record(item)
    const rawText =
      typeof entry.content === 'string'
        ? entry.content
        : typeof entry.step === 'string'
          ? entry.step
          : typeof entry.text === 'string'
            ? entry.text
            : null
    if (!rawText) continue
    const text = rawText.replace(/\s+/g, ' ').trim().slice(0, 2_000)
    if (!text) continue
    entries.push({ text, status: planStatus(entry.status) })
  }
  return entries
}

function planFromPart(part: Part): PlanStep[] | null {
  if (part.type !== 'event' || part.kind !== 'plan') return null
  const data = record(part.data)
  if (Array.isArray(data.entries)) return planEntries(data.entries)
  if (Array.isArray(data.plan)) return planEntries(data.plan)
  const params = record(data.params)
  if (Array.isArray(params.plan)) return planEntries(params.plan)
  return null
}

/** Select the latest complete plan snapshot; an explicit empty snapshot clears it. */
export function latestPlan(parts: Part[]): TaskPlan | null {
  let entries: PlanStep[] | null = null
  for (const part of parts) {
    const next = planFromPart(part)
    if (next !== null) entries = next
  }
  if (!entries || entries.length === 0) return null
  return {
    entries,
    completed: entries.filter(entry => entry.status === 'completed').length,
    total: entries.length,
  }
}