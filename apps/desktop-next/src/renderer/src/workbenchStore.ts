import type { HydrationGate, StorageLike } from './hydrationGate.ts'
import {
  WORKBENCH_STORAGE_KEY,
  buildRestoredWorkbench,
  parsePersistedWorkbench,
  persistedFileTabs,
  restoredFileTab,
  serializeWorkbench,
  type PersistedFileTab,
  type PersistedWorkbench,
  type WorkbenchFileLoaders,
} from './workbenchPersistence.ts'
import {
  emptyWorkbenchState,
  removeTaskWorkbenchTabs,
  type LocalWorkbenchTab,
  type WorkbenchState,
} from './workbenchTabs.ts'

type WorkbenchGate = Pick<HydrationGate, 'read' | 'write' | 'remove'>

export type WorkbenchStateUpdate =
  | WorkbenchState<LocalWorkbenchTab>
  | ((current: WorkbenchState<LocalWorkbenchTab>) => WorkbenchState<LocalWorkbenchTab>)

export interface WorkbenchStore {
  getState(): WorkbenchState<LocalWorkbenchTab>
  subscribe(listener: () => void): () => void
  setState(update: WorkbenchStateUpdate): void
  hasPendingFiles(): boolean
  /** Re-inspect persisted file tabs on the host; resolves even when some files disappeared. */
  hydrateFileTabs(loaders: WorkbenchFileLoaders): Promise<void>
  /** Drop restored tabs for tasks that no longer exist after boot. */
  retainTasks(taskIds: ReadonlySet<string>): void
}

export interface WorkbenchStoreOptions {
  storage: StorageLike | null
  gate: WorkbenchGate
}

interface TaskSnapshot {
  keys: string[]
  activeKey: string | undefined
  hidden: boolean
}

function snapshotTasks(state: WorkbenchState<LocalWorkbenchTab>): Map<string, TaskSnapshot> {
  const snapshots = new Map<string, TaskSnapshot>()
  for (const tab of state.tabs) {
    let entry = snapshots.get(tab.taskId)
    if (!entry) {
      entry = {
        keys: [],
        activeKey: state.activeByTask[tab.taskId],
        hidden: state.hiddenByTask?.[tab.taskId] === true,
      }
      snapshots.set(tab.taskId, entry)
    }
    entry.keys.push(tab.key)
  }
  return snapshots
}

/**
 * Renderer workbench state: persisted through the hydration gate, restored
 * synchronously for layout-only tabs and asynchronously for file previews.
 */
export function createWorkbenchStore({ storage, gate }: WorkbenchStoreOptions): WorkbenchStore {
  const persisted: PersistedWorkbench | null = storage
    ? parsePersistedWorkbench(gate.read(storage, WORKBENCH_STORAGE_KEY))
    : null
  const pendingFiles: PersistedFileTab[] = persisted ? persistedFileTabs(persisted) : []
  let state: WorkbenchState<LocalWorkbenchTab> = persisted
    ? buildRestoredWorkbench(persisted)
    : emptyWorkbenchState()
  const initialTasks = snapshotTasks(state)
  let settled = pendingFiles.length === 0
  let fileHydration: Promise<void> | null = null
  const listeners = new Set<() => void>()

  function persist(): void {
    if (!storage) return
    const empty = state.tabs.length === 0
      && Object.values(state.activeByTask).every(value => value === undefined)
      && Object.values(state.hiddenByTask ?? {}).every(value => !value)
    if (empty) gate.remove(storage, WORKBENCH_STORAGE_KEY)
    else gate.write(storage, WORKBENCH_STORAGE_KEY, serializeWorkbench(state))
  }

  function notify(): void {
    for (const listener of [...listeners]) listener()
  }

  function commit(next: WorkbenchState<LocalWorkbenchTab>): void {
    if (next === state) return
    state = next
    if (settled) persist()
    notify()
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setState(update) {
      const next = typeof update === 'function' ? update(state) : update
      commit(next)
    },
    hasPendingFiles: () => pendingFiles.length > 0,
    hydrateFileTabs(loaders) {
      if (fileHydration) return fileHydration
      if (pendingFiles.length === 0) {
        settled = true
        persist()
        return Promise.resolve()
      }
      fileHydration = (async () => {
        try {
          const results = await Promise.allSettled(pendingFiles.map(async (file) => {
            const preview = file.kind === 'artifact'
              ? await loaders.artifact(file.taskId, file.path)
              : await loaders.projectFile(file.taskId, file.path)
            return restoredFileTab(file, preview)
          }))
          const loaded = new Map<string, LocalWorkbenchTab>()
          results.forEach((result, index) => {
            if (result.status === 'fulfilled') loaded.set(pendingFiles[index].key, result.value)
          })
          if (persisted && loaded.size > 0) {
            const restored = buildRestoredWorkbench(persisted, loaded)
            const restoredByTask = new Map<string, LocalWorkbenchTab[]>()
            for (const tab of restored.tabs) {
              const list = restoredByTask.get(tab.taskId) ?? []
              list.push(tab)
              restoredByTask.set(tab.taskId, list)
            }
            let tabs = [...state.tabs]
            const activeByTask = { ...state.activeByTask }
            const hiddenByTask = { ...state.hiddenByTask }
            for (const [taskId, restoredTabs] of restoredByTask) {
              const snapshot = initialTasks.get(taskId)
              const currentTabs = tabs.filter(tab => tab.taskId === taskId)
              const currentActive = state.activeByTask[taskId]
              const currentHidden = state.hiddenByTask?.[taskId] === true
              const untouched = snapshot
                ? snapshot.keys.length === currentTabs.length
                  && snapshot.keys.every((key, index) => currentTabs[index]?.key === key)
                  && snapshot.activeKey === currentActive
                  && snapshot.hidden === currentHidden
                : currentTabs.length === 0 && currentActive === undefined && !currentHidden
              if (untouched) {
                tabs = tabs.filter(tab => tab.taskId !== taskId).concat(restoredTabs)
                const restoredActive = restored.activeByTask[taskId]
                if (restoredActive) activeByTask[taskId] = restoredActive
                else delete activeByTask[taskId]
                if (restored.hiddenByTask?.[taskId]) hiddenByTask[taskId] = true
                else delete hiddenByTask[taskId]
              } else {
                // The user touched this task while files were loading; keep their
                // selection and only append previews they haven't closed.
                for (const tab of restoredTabs) {
                  if (!tabs.some(existing => existing.key === tab.key)) tabs.push(tab)
                }
              }
            }
            state = { ...state, tabs, activeByTask, hiddenByTask }
          }
        } finally {
          settled = true
          persist()
          notify()
        }
      })()
      return fileHydration
    },
    retainTasks(taskIds) {
      const missing = new Set<string>()
      for (const tab of state.tabs) {
        if (!taskIds.has(tab.taskId)) missing.add(tab.taskId)
      }
      for (const taskId of Object.keys(state.activeByTask)) {
        if (!taskIds.has(taskId)) missing.add(taskId)
      }
      for (const taskId of Object.keys(state.hiddenByTask ?? {})) {
        if (!taskIds.has(taskId)) missing.add(taskId)
      }
      if (missing.size === 0) return
      commit(removeTaskWorkbenchTabs(state, missing))
    },
  }
}