/**
 * Versioned local-session recovery ledger.
 *
 * Core persists transcripts and queued messages in SQLite, but a local turn that
 * was streaming when the app exited is reaped as cancelled on the next boot.
 * This ledger is the small main-process record that lets the renderer explain
 * what was interrupted and reopen the right task instead of silently dropping
 * the user back into a blank draft.
 */
export const SESSION_RECOVERY_VERSION = 1 as const
export const SESSION_RECOVERY_MAX_TASKS = 20
const ID_LIMIT = 128

export interface StoredSessionRecovery {
  version: typeof SESSION_RECOVERY_VERSION
  /** Local tasks whose turn was in flight; non-empty during a turn or after a crash/quit. */
  activeTaskIds: string[]
  lastActiveTaskId: string | null
  lastProjectId: string | null
  savedAt: string
}

export interface SessionRecoveryStatus {
  version: typeof SESSION_RECOVERY_VERSION
  interruptedTaskIds: string[]
  lastActiveTaskId: string | null
  lastProjectId: string | null
  savedAt: string | null
}

function cleanId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > ID_LIMIT) return null
  return trimmed
}

function cleanTimestamp(value: unknown): string {
  if (typeof value === 'string' && value.trim() && value.length <= 64) return value
  return new Date().toISOString()
}

function cleanActiveIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  for (const entry of value) {
    const id = cleanId(entry)
    if (!id || result.includes(id)) continue
    result.push(id)
    if (result.length >= SESSION_RECOVERY_MAX_TASKS) break
  }
  return result
}

export function emptySessionRecovery(now = new Date().toISOString()): StoredSessionRecovery {
  return {
    version: SESSION_RECOVERY_VERSION,
    activeTaskIds: [],
    lastActiveTaskId: null,
    lastProjectId: null,
    savedAt: now,
  }
}

/** Malformed, stale-version or oversized records degrade to a fresh ledger. */
export function parseSessionRecovery(raw: string | null): StoredSessionRecovery | null {
  if (!raw || raw.length > 32_768) return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (record.version !== SESSION_RECOVERY_VERSION) return null
  return {
    version: SESSION_RECOVERY_VERSION,
    activeTaskIds: cleanActiveIds(record.activeTaskIds),
    lastActiveTaskId: cleanId(record.lastActiveTaskId),
    lastProjectId: cleanId(record.lastProjectId),
    savedAt: cleanTimestamp(record.savedAt),
  }
}

export function serializeSessionRecovery(record: StoredSessionRecovery): string {
  const normalized: StoredSessionRecovery = {
    version: SESSION_RECOVERY_VERSION,
    activeTaskIds: cleanActiveIds(record.activeTaskIds),
    lastActiveTaskId: cleanId(record.lastActiveTaskId),
    lastProjectId: cleanId(record.lastProjectId),
    savedAt: cleanTimestamp(record.savedAt),
  }
  return JSON.stringify(normalized)
}

export function sessionRecoveryStatus(
  record: StoredSessionRecovery | null,
): SessionRecoveryStatus {
  if (!record) {
    return {
      version: SESSION_RECOVERY_VERSION,
      interruptedTaskIds: [],
      lastActiveTaskId: null,
      lastProjectId: null,
      savedAt: null,
    }
  }
  return {
    version: SESSION_RECOVERY_VERSION,
    interruptedTaskIds: [...record.activeTaskIds],
    lastActiveTaskId: record.lastActiveTaskId,
    lastProjectId: record.lastProjectId,
    savedAt: record.savedAt,
  }
}

export function withTurnStarted(
  record: StoredSessionRecovery,
  taskId: string,
  now = new Date().toISOString(),
): StoredSessionRecovery {
  const id = cleanId(taskId)
  if (!id) return record
  const activeTaskIds = cleanActiveIds([...record.activeTaskIds.filter(entry => entry !== id), id])
  return { ...record, activeTaskIds, lastActiveTaskId: id, savedAt: now }
}

export function withTurnDone(
  record: StoredSessionRecovery,
  taskId: string,
  now = new Date().toISOString(),
): StoredSessionRecovery {
  const id = cleanId(taskId)
  if (!id) return record
  const activeTaskIds = record.activeTaskIds.filter(entry => entry !== id)
  if (activeTaskIds.length === record.activeTaskIds.length) return record
  return { ...record, activeTaskIds, savedAt: now }
}

/** A draft has no durable task id yet; keep the previous task as the resume target. */
export function withSelection(
  record: StoredSessionRecovery,
  taskId: string | null,
  projectId: string | null,
  now = new Date().toISOString(),
): StoredSessionRecovery {
  const nextTaskId = cleanId(taskId) ?? record.lastActiveTaskId
  const nextProjectId = cleanId(projectId) ?? record.lastProjectId
  if (nextTaskId === record.lastActiveTaskId && nextProjectId === record.lastProjectId) return record
  return {
    ...record,
    lastActiveTaskId: nextTaskId,
    lastProjectId: nextProjectId,
    savedAt: now,
  }
}

/** Clear every interrupted task, or only the ones the user chose to reopen. */
export function withAcknowledged(
  record: StoredSessionRecovery,
  taskIds: readonly string[] | null,
  now = new Date().toISOString(),
): StoredSessionRecovery {
  if (taskIds === null) {
    if (!record.activeTaskIds.length) return record
    return { ...record, activeTaskIds: [], savedAt: now }
  }
  const cleared = new Set(taskIds.map(cleanId).filter((id): id is string => id !== null))
  const activeTaskIds = record.activeTaskIds.filter(id => !cleared.has(id))
  if (activeTaskIds.length === record.activeTaskIds.length) return record
  return { ...record, activeTaskIds, savedAt: now }
}