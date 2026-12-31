/**
 * Cross-task attention inbox. Local approvals/questions/unread completions and cloud
 * completions/attention requests share one priority order, one mute model, and one badge.
 */
export type AttentionKind = 'approval' | 'question' | 'waiting' | 'completed'
export type AttentionSource = 'local' | 'cloud'

export interface AttentionItem {
  /** Stable React key and preference identity across refreshes. */
  id: string
  kind: AttentionKind
  source: AttentionSource
  taskId: string
  title: string
  detail?: string
  projectId?: string | null
  projectName?: string | null
  updatedAt?: string | null
}

export interface AttentionPreferences {
  mutedTaskIds: string[]
  mutedProjectIds: string[]
  mutedKinds: AttentionKind[]
}

export const attentionKinds: readonly AttentionKind[] = ['approval', 'question', 'waiting', 'completed']

export function emptyAttentionPreferences(): AttentionPreferences {
  return { mutedTaskIds: [], mutedProjectIds: [], mutedKinds: [] }
}

export function parseAttentionPreferences(raw: unknown): AttentionPreferences {
  let value: unknown = raw
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw) } catch { return emptyAttentionPreferences() }
  }
  if (!value || typeof value !== 'object') return emptyAttentionPreferences()
  const record = value as Record<string, unknown>
  const strings = (input: unknown): string[] => [...new Set(
    Array.isArray(input)
      ? input.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0 && entry.length <= 200)
      : [],
  )].slice(0, 500)
  const kinds = new Set<AttentionKind>()
  if (Array.isArray(record.mutedKinds)) {
    for (const entry of record.mutedKinds) {
      if (attentionKinds.includes(entry as AttentionKind)) kinds.add(entry as AttentionKind)
    }
  }
  return {
    mutedTaskIds: strings(record.mutedTaskIds),
    mutedProjectIds: strings(record.mutedProjectIds),
    mutedKinds: [...kinds],
  }
}

interface LocalTaskLike {
  id: string
  title: string
  project_id?: string | null
  updated_at?: string | null
}

interface PendingPermissionLike {
  request_id: string
  task_id: string
  title?: string
  presentation?: string
}

interface PendingQuestionLike {
  request_id: string
  task_id: string
  message?: string
}

interface CloudTaskLike {
  id: string
  title?: string | null
  updated_at?: string | null
  has_unread_completion?: boolean
  needs_attention?: boolean
  execution_status?: string
}

export interface AttentionInput {
  localTasks: readonly LocalTaskLike[]
  localProjects: readonly { id: string; name: string }[]
  unreadTaskIds: ReadonlySet<string>
  permissions: readonly PendingPermissionLike[]
  elicitations: readonly PendingQuestionLike[]
  cloudTasks: readonly CloudTaskLike[]
}

const priority: Record<AttentionKind, number> = {
  approval: 0,
  question: 1,
  waiting: 2,
  completed: 3,
}

function byPriority(a: AttentionItem, b: AttentionItem): number {
  const order = priority[a.kind] - priority[b.kind]
  if (order !== 0) return order
  const updated = (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')
  return updated !== 0 ? updated : a.id.localeCompare(b.id)
}

export function buildAttentionItems(input: AttentionInput): AttentionItem[] {
  const taskById = new Map(input.localTasks.map(task => [task.id, task]))
  const projectNames = new Map(input.localProjects.map(project => [project.id, project.name]))
  const items: AttentionItem[] = []
  const waitingLocal = new Set<string>()
  const waitingCloud = new Set<string>()

  const localMeta = (taskId: string) => {
    const task = taskById.get(taskId)
    const projectId = task?.project_id ?? null
    return {
      title: task?.title || taskId,
      projectId,
      projectName: projectId ? projectNames.get(projectId) ?? null : null,
      updatedAt: task?.updated_at ?? null,
    }
  }

  for (const permission of input.permissions) {
    waitingLocal.add(permission.task_id)
    const meta = localMeta(permission.task_id)
    items.push({
      id: `approval:${permission.request_id}`,
      kind: 'approval',
      source: 'local',
      taskId: permission.task_id,
      title: meta.title,
      detail: permission.title,
      projectId: meta.projectId,
      projectName: meta.projectName,
      updatedAt: meta.updatedAt,
    })
  }

  for (const question of input.elicitations) {
    waitingLocal.add(question.task_id)
    const meta = localMeta(question.task_id)
    items.push({
      id: `question:${question.request_id}`,
      kind: 'question',
      source: 'local',
      taskId: question.task_id,
      title: meta.title,
      detail: question.message,
      projectId: meta.projectId,
      projectName: meta.projectName,
      updatedAt: meta.updatedAt,
    })
  }

  for (const taskId of input.unreadTaskIds) {
    if (waitingLocal.has(taskId) || !taskById.has(taskId)) continue
    const meta = localMeta(taskId)
    items.push({
      id: `local-completed:${taskId}`,
      kind: 'completed',
      source: 'local',
      taskId,
      title: meta.title,
      projectId: meta.projectId,
      projectName: meta.projectName,
      updatedAt: meta.updatedAt,
    })
  }

  for (const task of input.cloudTasks) {
    const meta = {
      title: task.title || task.id,
      updatedAt: task.updated_at ?? null,
    }
    if (task.needs_attention) {
      waitingCloud.add(task.id)
      items.push({
        id: `cloud-attention:${task.id}`,
        kind: 'waiting',
        source: 'cloud',
        taskId: task.id,
        ...meta,
      })
    }
    if (task.has_unread_completion && !waitingCloud.has(task.id)) {
      items.push({
        id: `cloud-completed:${task.id}`,
        kind: 'completed',
        source: 'cloud',
        taskId: task.id,
        ...meta,
      })
    }
  }

  return items.sort(byPriority)
}

export function isAttentionMuted(item: AttentionItem, preferences: AttentionPreferences): boolean {
  return preferences.mutedKinds.includes(item.kind) ||
    preferences.mutedTaskIds.includes(item.taskId) ||
    Boolean(item.projectId && preferences.mutedProjectIds.includes(item.projectId))
}

export function visibleAttentionItems(
  items: readonly AttentionItem[],
  preferences: AttentionPreferences,
): AttentionItem[] {
  return items.filter(item => !isAttentionMuted(item, preferences))
}

export function summarizeAttention(items: readonly AttentionItem[]): {
  total: number
  approvals: number
  questions: number
  waiting: number
  completed: number
} {
  return {
    total: items.length,
    approvals: items.filter(item => item.kind === 'approval').length,
    questions: items.filter(item => item.kind === 'question').length,
    waiting: items.filter(item => item.kind === 'waiting').length,
    completed: items.filter(item => item.kind === 'completed').length,
  }
}