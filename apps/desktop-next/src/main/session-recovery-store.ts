import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  emptySessionRecovery,
  parseSessionRecovery,
  serializeSessionRecovery,
  sessionRecoveryStatus,
  withAcknowledged,
  withSelection,
  withTurnDone,
  withTurnStarted,
  type SessionRecoveryStatus,
  type StoredSessionRecovery,
} from '../shared/session-recovery.ts'

const FILE_NAME = 'session-recovery.json'

/**
 * Small, best-effort durable ledger for the main process. Writes are atomic
 * (temp file + rename) and synchronous because they happen on turn boundaries
 * and during shutdown, where a lost write is exactly the failure this guards.
 */
export class SessionRecoveryStore {
  private readonly filePath: string
  private record: StoredSessionRecovery = emptySessionRecovery()

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, FILE_NAME)
  }

  load(): SessionRecoveryStatus {
    try {
      const raw = readFileSync(this.filePath, 'utf8')
      const parsed = parseSessionRecovery(raw)
      this.record = parsed ?? emptySessionRecovery()
    } catch {
      this.record = emptySessionRecovery()
    }
    return sessionRecoveryStatus(this.record)
  }

  snapshot(): SessionRecoveryStatus {
    return sessionRecoveryStatus(this.record)
  }

  turnStarted(taskId: string): SessionRecoveryStatus {
    return this.commit(withTurnStarted(this.record, taskId))
  }

  turnDone(taskId: string): SessionRecoveryStatus {
    return this.commit(withTurnDone(this.record, taskId))
  }

  selection(taskId: string | null, projectId: string | null): SessionRecoveryStatus {
    return this.commit(withSelection(this.record, taskId, projectId))
  }

  acknowledge(taskIds: readonly string[] | null = null): SessionRecoveryStatus {
    return this.commit(withAcknowledged(this.record, taskIds))
  }

  finalizeBeforeQuit(): SessionRecoveryStatus {
    return this.commit({ ...this.record, savedAt: new Date().toISOString() })
  }

  private commit(next: StoredSessionRecovery): SessionRecoveryStatus {
    if (next === this.record) return sessionRecoveryStatus(this.record)
    this.record = next
    this.persist()
    return sessionRecoveryStatus(this.record)
  }

  private persist(): void {
    try {
      mkdirSync(path.dirname(this.filePath), { recursive: true })
      const temporary = `${this.filePath}.${process.pid}.tmp`
      writeFileSync(temporary, serializeSessionRecovery(this.record), { encoding: 'utf8', mode: 0o600 })
      renameSync(temporary, this.filePath)
    } catch {
      // Recovery metadata is best effort; never block a turn or shutdown on it.
    }
  }
}