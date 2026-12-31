/**
 * Renderer hydration write gate.
 *
 * The renderer reads UI preferences synchronously while it mounts, but the
 * authoritative boot data (projects, tasks, runtime status) arrives later.
 * Persisted state that depends on that boot must not be written back before
 * restore has settled — otherwise a default/empty snapshot can overwrite the
 * last good state. Writes issued before `markHydrated()` are queued (coalesced
 * per key) and flushed once, in order, when boot finishes.
 */

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

interface DeferredWrite {
  storage: StorageLike
  key: string
  value: string | null
}

export interface HydrationGate {
  readonly hydrated: boolean
  read(storage: StorageLike, key: string): string | null
  write(storage: StorageLike, key: string, value: string): void
  remove(storage: StorageLike, key: string): void
  markHydrated(): void
  pendingCount(): number
}

function applyWrite(storage: StorageLike, key: string, value: string | null): void {
  try {
    if (value === null) storage.removeItem(key)
    else storage.setItem(key, value)
  } catch {
    // Persistence is best effort (quota, private mode, or a locked profile).
  }
}

export function createHydrationGate(): HydrationGate {
  let hydrated = false
  const deferred: DeferredWrite[] = []

  function enqueue(storage: StorageLike, key: string, value: string | null): void {
    if (hydrated) {
      applyWrite(storage, key, value)
      return
    }
    const existing = deferred.findIndex(item => item.storage === storage && item.key === key)
    if (existing >= 0) deferred[existing] = { storage, key, value }
    else deferred.push({ storage, key, value })
  }

  return {
    get hydrated() {
      return hydrated
    },
    read(storage, key) {
      try {
        return storage.getItem(key)
      } catch {
        return null
      }
    },
    write(storage, key, value) {
      enqueue(storage, key, value)
    },
    remove(storage, key) {
      enqueue(storage, key, null)
    },
    markHydrated() {
      if (hydrated) return
      hydrated = true
      const queued = deferred.splice(0)
      for (const item of queued) applyWrite(item.storage, item.key, item.value)
    },
    pendingCount() {
      return deferred.length
    },
  }
}

/** The app-wide gate: unlocked once the renderer's boot restore has settled. */
export const rendererHydration = createHydrationGate()

/** localStorage is not always reachable (sandboxed frames, opaque origins). */
export function browserStorage(): StorageLike | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage
  } catch {
    return null
  }
}