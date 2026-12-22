import type { Task } from '../../shared/protocol.ts'
import type { SessionRecoveryStatus } from '../../shared/session-recovery.ts'

export interface RecoveredLocalTask {
  id: string
  title: string
  projectId: string | null
}

export interface SessionRecoveryView {
  interrupted: RecoveredLocalTask[]
  lastActiveTask: RecoveredLocalTask | null
  /** Interrupted ids whose tasks no longer exist, so the banner can still be dismissed. */
  missingCount: number
}

function taskLookup(tasks: readonly Task[]): Map<string, Task> {
  return new Map(tasks.filter(task => task.message_count > 0).map(task => [task.id, task]))
}

function recovered(task: Task, untitled: string): RecoveredLocalTask {
  return {
    id: task.id,
    title: task.title.trim() || untitled,
    projectId: task.project_id,
  }
}

/** Pair main-process recovery facts with the tasks the renderer actually has loaded. */
export function sessionRecoveryView(
  status: SessionRecoveryStatus | null,
  tasks: readonly Task[],
  untitled = 'Untitled task',
): SessionRecoveryView {
  if (!status) return { interrupted: [], lastActiveTask: null, missingCount: 0 }
  const byId = taskLookup(tasks)
  const interrupted: RecoveredLocalTask[] = []
  let missingCount = 0
  for (const id of status.interruptedTaskIds) {
    const task = byId.get(id)
    if (task) interrupted.push(recovered(task, untitled))
    else missingCount += 1
  }
  const lastTask = status.lastActiveTaskId ? byId.get(status.lastActiveTaskId) : undefined
  return {
    interrupted,
    lastActiveTask: lastTask ? recovered(lastTask, untitled) : null,
    missingCount,
  }
}