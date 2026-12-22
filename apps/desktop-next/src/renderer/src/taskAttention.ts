/** Shared attention model for local and cloud tasks in the sidebar. */
export type TaskFilter = 'all' | 'active' | 'needs-input' | 'unread'
export type TaskIndicator = 'needs-input' | 'working' | 'scheduled' | 'unread' | null

export interface TaskAttention {
  waiting: boolean
  working: boolean
  scheduled?: boolean
  unread: boolean
  /** The conversation currently open in the stage does not show an unread dot. */
  selected?: boolean
}

/**
 * One priority order for every task row: a pending user decision outranks
 * running work, which outranks a queued cloud turn, which outranks unread.
 */
export function taskIndicator(attention: TaskAttention): TaskIndicator {
  if (attention.waiting) return 'needs-input'
  if (attention.working) return 'working'
  if (attention.scheduled) return 'scheduled'
  if (attention.unread && !attention.selected) return 'unread'
  return null
}

export function matchesTaskFilter(filter: TaskFilter, attention: TaskAttention): boolean {
  switch (filter) {
    case 'all': return true
    case 'active': return attention.waiting || attention.working || Boolean(attention.scheduled)
    case 'needs-input': return attention.waiting
    case 'unread': return attention.unread
  }
}

/** Local tasks encode running/waiting through renderer sets; cloud tasks through status fields. */
export function localAttention(
  taskId: string,
  sets: { working: ReadonlySet<string>; waiting: ReadonlySet<string>; unread: ReadonlySet<string> },
  selected = false,
): TaskAttention {
  return {
    waiting: sets.waiting.has(taskId),
    working: sets.working.has(taskId),
    unread: sets.unread.has(taskId),
    selected,
  }
}

export function cloudAttention(
  task: { needs_attention?: boolean; execution_status?: string; has_unread_completion?: boolean } | null | undefined,
  selected = false,
): TaskAttention {
  return {
    waiting: Boolean(task?.needs_attention),
    working: task?.execution_status === 'running',
    scheduled: task?.execution_status === 'pending',
    unread: Boolean(task?.has_unread_completion),
    selected,
  }
}