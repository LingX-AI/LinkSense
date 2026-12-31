import { useSyncExternalStore } from 'react'
import { browserStorage, rendererHydration } from './hydrationGate.ts'
import { createWorkbenchStore, type WorkbenchStateUpdate } from './workbenchStore.ts'
import type { LocalWorkbenchTab, WorkbenchState } from './workbenchTabs.ts'

/**
 * App-wide workbench store. Created once per renderer module graph; it restores
 * synchronously from the gated storage above and persists every change through
 * the hydration gate so boot-time defaults cannot overwrite saved layout.
 */
export const appWorkbenchStore = createWorkbenchStore({
  storage: browserStorage(),
  gate: rendererHydration,
})

export function useWorkbenchStore(): [
  WorkbenchState<LocalWorkbenchTab>,
  (update: WorkbenchStateUpdate) => void,
] {
  const state = useSyncExternalStore(
    appWorkbenchStore.subscribe,
    appWorkbenchStore.getState,
    appWorkbenchStore.getState,
  )
  return [state, appWorkbenchStore.setState]
}