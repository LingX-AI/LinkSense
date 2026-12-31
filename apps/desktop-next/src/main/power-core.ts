export interface PowerLifecycle {
  readonly hasActiveTasks: boolean
  taskStarted(taskId: string): void
  taskFinished(taskId: string): void
  closeAll(): void
}

/** Keep one app-suspension blocker while at least one local task is active. */
export function createPowerLifecycle(
  start: () => number,
  stop: (id: number) => void,
): PowerLifecycle {
  const active = new Set<string>()
  let blocker: number | null = null

  const reconcile = () => {
    if (active.size > 0 && blocker === null) {
      blocker = start()
    } else if (active.size === 0 && blocker !== null) {
      stop(blocker)
      blocker = null
    }
  }

  return {
    get hasActiveTasks() { return active.size > 0 },
    taskStarted: taskId => {
      active.add(taskId)
      reconcile()
    },
    taskFinished: taskId => {
      active.delete(taskId)
      reconcile()
    },
    closeAll: () => {
      active.clear()
      reconcile()
    },
  }
}
