import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Task } from '../src/shared/protocol.ts'
import {
  SESSION_RECOVERY_MAX_TASKS,
  emptySessionRecovery,
  parseSessionRecovery,
  serializeSessionRecovery,
  sessionRecoveryStatus,
  withAcknowledged,
  withSelection,
  withTurnDone,
  withTurnStarted,
} from '../src/shared/session-recovery.ts'
import { SessionRecoveryStore } from '../src/main/session-recovery-store.ts'
import { sessionRecoveryView } from '../src/renderer/src/sessionRecoveryPresentation.ts'

test('session recovery round-trips only bounded, sanitized identifiers', () => {
  const record = emptySessionRecovery('2026-12-23T00:00:00.000Z')
  assert.equal(parseSessionRecovery(null), null)
  assert.equal(parseSessionRecovery('{bad'), null)
  assert.equal(parseSessionRecovery(JSON.stringify({ version: 2, activeTaskIds: [] })), null)
  assert.equal(parseSessionRecovery('x'.repeat(40_000)), null)
  const parsed = parseSessionRecovery(JSON.stringify({
    version: 1,
    activeTaskIds: [' task-a ', 'task-a', '', ...Array.from({ length: 30 }, (_, i) => `task-${i}`)],
    lastActiveTaskId: ' task-b ',
    lastProjectId: 42,
    savedAt: '2026-12-23T00:00:00.000Z',
  }))
  assert.ok(parsed)
  assert.equal(parsed.activeTaskIds.length <= SESSION_RECOVERY_MAX_TASKS, true)
  assert.equal(parsed.activeTaskIds[0], 'task-a')
  assert.equal(parsed.lastActiveTaskId, 'task-b')
  assert.equal(parsed.lastProjectId, null)
  assert.deepEqual(parseSessionRecovery(serializeSessionRecovery(record)), record)
})

test('turn lifecycle records interrupted tasks until acknowledged', () => {
  let record = emptySessionRecovery()
  record = withSelection(record, null, 'project-1')
  record = withTurnStarted(record, 'task-a', '2026-12-23T00:00:01.000Z')
  record = withTurnStarted(record, 'task-b', '2026-12-23T00:00:02.000Z')
  assert.deepEqual(sessionRecoveryStatus(record).interruptedTaskIds, ['task-a', 'task-b'])
  record = withTurnDone(record, 'task-b')
  assert.deepEqual(sessionRecoveryStatus(record).interruptedTaskIds, ['task-a'])
  record = withAcknowledged(record, ['task-a'])
  assert.deepEqual(sessionRecoveryStatus(record).interruptedTaskIds, [])
  assert.equal(sessionRecoveryStatus(record).lastActiveTaskId, 'task-b')
})

test('opening a draft keeps the last real task as the resume target', () => {
  let record = withTurnStarted(emptySessionRecovery(), 'task-a')
  record = withSelection(record, null, 'project-2')
  assert.equal(record.lastActiveTaskId, 'task-a')
  assert.equal(record.lastProjectId, 'project-2')
})

test('the main-process ledger persists interrupted work across restarts', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'linksense-recovery-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const first = new SessionRecoveryStore(dir)
  first.load()
  first.selection(null, 'project-1')
  first.turnStarted('task-a')
  first.finalizeBeforeQuit()

  const reopened = new SessionRecoveryStore(dir)
  const status = reopened.load()
  assert.deepEqual(status.interruptedTaskIds, ['task-a'])
  assert.equal(status.lastActiveTaskId, 'task-a')
  assert.equal(status.lastProjectId, 'project-1')
  const afterOpen = reopened.acknowledge(['task-a'])
  assert.deepEqual(afterOpen.interruptedTaskIds, [])
})

test('recovery view matches interrupted ids to local tasks and ignores deleted ones', () => {
  const tasks: Task[] = [
    {
      id: 'task-a', project_id: 'project-1', title: 'Fix build', created_at: '2026-12-23T00:00:00.000Z',
      updated_at: '2026-12-23T00:00:00.000Z', message_count: 2, pinned: false, agent: 'codex',
    },
    {
      id: 'task-b', project_id: null, title: '  ', created_at: '2026-12-23T00:00:00.000Z',
      updated_at: '2026-12-23T00:00:00.000Z', message_count: 1, pinned: false, agent: 'claude',
    },
  ]
  const status = {
    version: 1 as const,
    interruptedTaskIds: ['task-a', 'task-b', 'deleted'],
    lastActiveTaskId: 'task-a',
    lastProjectId: 'project-1',
    savedAt: '2026-12-23T00:00:00.000Z',
  }
  const view = sessionRecoveryView(status, tasks, 'Untitled task')
  assert.deepEqual(view.interrupted.map(task => [task.id, task.title, task.projectId]), [
    ['task-a', 'Fix build', 'project-1'],
    ['task-b', 'Untitled task', null],
  ])
  assert.equal(view.missingCount, 1)
  assert.equal(view.lastActiveTask?.id, 'task-a')
})