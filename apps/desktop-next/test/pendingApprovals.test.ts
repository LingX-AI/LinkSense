import assert from 'node:assert/strict'
import test from 'node:test'
import type { ApprovalDelivery } from '../src/shared/local-approval.ts'
import type { PermissionRequest } from '../src/shared/protocol.ts'
import {
  deliverPending,
  pendingForTask,
  removePending,
  trackPending,
  type PendingPermission,
} from '../src/renderer/src/pendingApprovals.ts'

function permissionRequest(requestId: string, taskId: string, agent: 'codex' | 'claude'): PermissionRequest {
  return {
    request_id: requestId,
    task_id: taskId,
    agent,
    title: 'Allow this command to run?',
    options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }],
    tool_call: {},
  }
}

test('pendingForTask exposes only the active task request across task and agent switches', () => {
  const codex = { request: permissionRequest('codex-1', 'task-1', 'codex'), respond: async (): Promise<ApprovalDelivery> => ({ ok: true }) }
  const claude = { request: permissionRequest('claude-1', 'task-2', 'claude'), respond: async (): Promise<ApprovalDelivery> => ({ ok: true }) }
  const pending = [codex, claude]

  assert.equal(pendingForTask(pending, 'task-1'), codex)
  assert.equal(pendingForTask(pending, 'task-1')?.request.agent, 'codex')
  assert.equal(pendingForTask(pending, 'task-2'), claude)
  assert.equal(pendingForTask(pending, 'task-2')?.request.agent, 'claude')
  assert.equal(pendingForTask(pending, 'task-3'), null)
  assert.equal(pendingForTask(pending, null), null)
})

test('switching agents keeps each pending request bound to its own responder', async () => {
  const codexAnswers: string[] = []
  const claudeAnswers: string[] = []
  const codex: PendingPermission = {
    request: permissionRequest('codex-1', 'task-1', 'codex'),
    respond: async response => { codexAnswers.push(response?.option_id ?? 'cancel'); return { ok: true } },
  }
  const claude: PendingPermission = {
    request: permissionRequest('claude-1', 'task-1', 'claude'),
    respond: async response => { claudeAnswers.push(response?.option_id ?? 'cancel'); return { ok: true } },
  }
  let pending = [codex, claude]

  assert.equal(pendingForTask(pending, 'task-1')?.request.agent, 'codex')
  assert.deepEqual(await deliverPending(pendingForTask(pending, 'task-1')!, { option_id: 'allow' }), { ok: true })
  pending = removePending(pending, codex.request.request_id)
  assert.deepEqual(codexAnswers, ['allow'])
  assert.deepEqual(claudeAnswers, [])

  assert.equal(pendingForTask(pending, 'task-1')?.request.agent, 'claude')
  assert.deepEqual(await deliverPending(pendingForTask(pending, 'task-1')!, { option_id: 'deny' }), { ok: true })
  assert.deepEqual(claudeAnswers, ['deny'])
})

test('a re-delivered request replaces its older card without disturbing other tasks', () => {
  const first: PendingPermission = {
    request: permissionRequest('a', 'task-1', 'codex'),
    respond: async () => ({ ok: true }),
  }
  const other: PendingPermission = {
    request: permissionRequest('b', 'task-2', 'claude'),
    respond: async () => ({ ok: true }),
  }
  const redelivered: PendingPermission = {
    request: permissionRequest('a', 'task-1', 'codex'),
    respond: async () => ({ ok: false, reason: 'closed' }),
  }

  let pending = trackPending(trackPending(trackPending([], first), other), redelivered)
  assert.equal(pending.length, 2)
  assert.equal(pendingForTask(pending, 'task-1'), redelivered)
  assert.equal(pendingForTask(pending, 'task-2'), other)

  pending = removePending(pending, 'a')
  assert.deepEqual(pending, [other])
})

test('a failed delivery keeps the request pending for retry while success removes only that request', async () => {
  let attempts = 0
  const deliveries: ApprovalDelivery[] = [{ ok: false, reason: 'closed' }, { ok: true }]
  const retried: PendingPermission = {
    request: permissionRequest('a', 'task-1', 'codex'),
    respond: async () => {
      attempts++
      return deliveries.shift() ?? { ok: false, reason: 'unavailable' }
    },
  }
  const otherAgentAnswers: string[] = []
  const other: PendingPermission = {
    request: permissionRequest('b', 'task-1', 'claude'),
    respond: async response => { otherAgentAnswers.push(response?.option_id ?? 'cancel'); return { ok: true } },
  }
  let pending = [retried, other]

  assert.deepEqual(await deliverPending(retried, { option_id: 'allow' }), { ok: false, reason: 'closed' })
  assert.equal(pending.length, 2)
  assert.equal(pendingForTask(pending, 'task-1'), retried)

  assert.deepEqual(await deliverPending(retried, { option_id: 'allow' }), { ok: true })
  pending = removePending(pending, retried.request.request_id)
  assert.deepEqual(pending, [other])
  assert.equal(attempts, 2)
  assert.deepEqual(otherAgentAnswers, [])
})

test('deliverPending reports unavailable when the responder throws so the card can retry', async () => {
  const failing: PendingPermission = {
    request: permissionRequest('a', 'task-1', 'codex'),
    respond: async () => { throw new Error('ipc closed') },
  }
  assert.deepEqual(await deliverPending(failing, { option_id: 'allow' }), { ok: false, reason: 'unavailable' })
})
