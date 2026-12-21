import assert from 'node:assert/strict'
import test from 'node:test'
import { approvalResponseSchema } from '../src/shared/local-approval.ts'
import { LocalApprovalRegistry } from '../src/main/local-approval-registry.ts'

test('an approval decision reaches only the request it answers', () => {
  const registry = new LocalApprovalRegistry()
  const delivered: Array<[string, unknown]> = []
  registry.register('permission', 'task-a/7', result => delivered.push(['codex on task-a', result]))
  registry.register('permission', 'task-b/8', result => delivered.push(['claude on task-b', result]))

  assert.deepEqual(registry.respond('permission', 'task-a/7', { option_id: 'allow' }), { ok: true })
  assert.deepEqual(delivered, [['codex on task-a', { option_id: 'allow' }]])
  assert.equal(registry.size, 1)
  assert.deepEqual(registry.respond('permission', 'task-b/8', { option_id: 'deny' }), { ok: true })
  assert.deepEqual(delivered, [
    ['codex on task-a', { option_id: 'allow' }],
    ['claude on task-b', { option_id: 'deny' }],
  ])
  assert.equal(registry.size, 0)
})

test('switching providers closes old requests so stale decisions cannot answer the new one', () => {
  const registry = new LocalApprovalRegistry()
  const delivered: unknown[] = []
  const unregisterOld = registry.register('permission', 'old', result => delivered.push(['old', result]))
  // A provider or session switch tears down the old pending request and registers a new one.
  unregisterOld()
  registry.register('permission', 'new', result => delivered.push(['new', result]))

  assert.deepEqual(registry.respond('permission', 'old', { option_id: 'allow' }), { ok: false, reason: 'closed' })
  assert.deepEqual(delivered, [])
  assert.equal(registry.size, 1)
  assert.deepEqual(registry.respond('permission', 'new', { option_id: 'deny' }), { ok: true })
  assert.deepEqual(delivered, [['new', { option_id: 'deny' }]])
})

test('permission and elicitation requests stay isolated even when their keys collide', () => {
  const registry = new LocalApprovalRegistry()
  const delivered: string[] = []
  registry.register('permission', '3', () => delivered.push('permission'))
  registry.register('elicitation', '3', () => delivered.push('elicitation'))

  assert.deepEqual(registry.respond('permission', '3', { option_id: 'allow' }), { ok: true })
  assert.deepEqual(delivered, ['permission'])
  assert.deepEqual(registry.respond('elicitation', '3', { action: 'cancel' }), { ok: true })
  assert.deepEqual(delivered, ['permission', 'elicitation'])
})

test('a decision is delivered once and repeated or unknown decisions are reported closed', () => {
  const registry = new LocalApprovalRegistry()
  let calls = 0
  const unregister = registry.register('permission', '5', () => { calls++ })
  assert.deepEqual(registry.respond('permission', '5', { option_id: 'allow' }), { ok: true })
  assert.deepEqual(registry.respond('permission', '5', { option_id: 'allow' }), { ok: false, reason: 'closed' })
  assert.deepEqual(registry.respond('permission', 'missing', { option_id: 'allow' }), { ok: false, reason: 'closed' })
  assert.equal(calls, 1)

  // A stale unregister after the key was reused must not remove the newer request.
  const releaseReused = registry.register('permission', '5', () => { calls++ })
  unregister()
  assert.equal(registry.size, 1)
  assert.deepEqual(registry.respond('permission', '5', { option_id: 'deny' }), { ok: true })
  assert.equal(calls, 2)
  releaseReused()
  assert.equal(registry.size, 0)
})

test('a failing responder reports unavailable instead of throwing', () => {
  const registry = new LocalApprovalRegistry()
  registry.register('permission', '6', () => { throw new Error('core disconnected') })
  assert.deepEqual(registry.respond('permission', '6', { option_id: 'allow' }), { ok: false, reason: 'unavailable' })
  assert.equal(registry.size, 0)
})

test('approval response payloads require a known kind and a non-empty request key', () => {
  assert.equal(approvalResponseSchema.safeParse({
    kind: 'permission', key: '7', result: { option_id: 'allow' },
  }).success, true)
  assert.equal(approvalResponseSchema.safeParse({
    kind: 'elicitation', key: '8', result: { action: 'cancel' },
  }).success, true)
  assert.equal(approvalResponseSchema.safeParse({ kind: 'other', key: '7', result: null }).success, false)
  assert.equal(approvalResponseSchema.safeParse({ kind: 'permission', key: '', result: null }).success, false)
  assert.equal(approvalResponseSchema.safeParse({ kind: 'permission', result: null }).success, false)
  assert.equal(approvalResponseSchema.safeParse(null).success, false)
})
