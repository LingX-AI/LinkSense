import assert from 'node:assert/strict'
import test from 'node:test'
import { approvalResponseSchema, type ApprovalDelivery } from '../src/shared/local-approval.ts'
import { LocalApprovalRegistry } from '../src/main/local-approval-registry.ts'

test('an approval decision reaches only the request it answers', async () => {
  const registry = new LocalApprovalRegistry()
  const delivered: Array<[string, unknown]> = []
  registry.register('permission', 'task-a/7', result => { delivered.push(['codex on task-a', result]); return { ok: true } })
  registry.register('permission', 'task-b/8', result => { delivered.push(['claude on task-b', result]); return { ok: true } })

  assert.deepEqual(await registry.respond('permission', 'task-a/7', { option_id: 'allow' }), { ok: true })
  assert.deepEqual(delivered, [['codex on task-a', { option_id: 'allow' }]])
  assert.equal(registry.size, 1)
  assert.deepEqual(await registry.respond('permission', 'task-b/8', { option_id: 'deny' }), { ok: true })
  assert.deepEqual(delivered, [
    ['codex on task-a', { option_id: 'allow' }],
    ['claude on task-b', { option_id: 'deny' }],
  ])
  assert.equal(registry.size, 0)
})

test('switching providers closes old requests so stale decisions cannot answer the new one', async () => {
  const registry = new LocalApprovalRegistry()
  const delivered: unknown[] = []
  const unregisterOld = registry.register('permission', 'old', result => { delivered.push(['old', result]); return { ok: true } })
  // A provider or session switch tears down the old pending request and registers a new one.
  unregisterOld()
  registry.register('permission', 'new', result => { delivered.push(['new', result]); return { ok: true } })

  assert.deepEqual(await registry.respond('permission', 'old', { option_id: 'allow' }), { ok: false, reason: 'closed' })
  assert.deepEqual(delivered, [])
  assert.equal(registry.size, 1)
  assert.deepEqual(await registry.respond('permission', 'new', { option_id: 'deny' }), { ok: true })
  assert.deepEqual(delivered, [['new', { option_id: 'deny' }]])
})

test('permission and elicitation requests stay isolated even when their keys collide', async () => {
  const registry = new LocalApprovalRegistry()
  const delivered: string[] = []
  registry.register('permission', '3', () => { delivered.push('permission'); return { ok: true } })
  registry.register('elicitation', '3', () => { delivered.push('elicitation'); return { ok: true } })

  assert.deepEqual(await registry.respond('permission', '3', { option_id: 'allow' }), { ok: true })
  assert.deepEqual(delivered, ['permission'])
  assert.deepEqual(await registry.respond('elicitation', '3', { action: 'cancel' }), { ok: true })
  assert.deepEqual(delivered, ['permission', 'elicitation'])
})

test('a decision is delivered once and repeated or unknown decisions are reported closed', async () => {
  const registry = new LocalApprovalRegistry()
  let calls = 0
  const unregister = registry.register('permission', '5', () => { calls++; return { ok: true } })
  assert.deepEqual(await registry.respond('permission', '5', { option_id: 'allow' }), { ok: true })
  assert.deepEqual(await registry.respond('permission', '5', { option_id: 'allow' }), { ok: false, reason: 'closed' })
  assert.deepEqual(await registry.respond('permission', 'missing', { option_id: 'allow' }), { ok: false, reason: 'closed' })
  assert.equal(calls, 1)

  // A stale unregister after the key was reused must not remove the newer request.
  const releaseReused = registry.register('permission', '5', () => { calls++; return { ok: true } })
  unregister()
  assert.equal(registry.size, 1)
  assert.deepEqual(await registry.respond('permission', '5', { option_id: 'deny' }), { ok: true })
  assert.equal(calls, 2)
  releaseReused()
  assert.equal(registry.size, 0)
})

test('a failing responder reports unavailable instead of throwing', async () => {
  const registry = new LocalApprovalRegistry()
  registry.register('permission', '6', () => { throw new Error('core disconnected') })
  assert.deepEqual(await registry.respond('permission', '6', { option_id: 'allow' }), { ok: false, reason: 'unavailable' })
  assert.equal(registry.size, 1)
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

test('a failed transport can be retried, and two in-flight attempts cannot deliver twice', async () => {
  const registry = new LocalApprovalRegistry()
  const receipt = Promise.withResolvers<ApprovalDelivery>()
  let calls = 0
  registry.register('permission', 'retry', () => {
    calls++
    if (calls === 1) throw new Error('closed pipe before write')
    return receipt.promise
  })

  assert.deepEqual(await registry.respond('permission', 'retry', { option_id: 'allow' }),
    { ok: false, reason: 'unavailable' })
  assert.equal(registry.size, 1)
  const accepted = registry.respond('permission', 'retry', { option_id: 'allow' })
  const duplicate = registry.respond('permission', 'retry', { option_id: 'deny' })
  assert.deepEqual(await duplicate, { ok: false, reason: 'unavailable' })
  assert.equal(calls, 2)
  receipt.resolve({ ok: true })
  assert.deepEqual(await accepted, { ok: true })
  assert.deepEqual(await registry.respond('permission', 'retry', { option_id: 'allow' }),
    { ok: false, reason: 'closed' })
})

test('a request closed during a failed send is discarded without allowing another decision', async () => {
  const registry = new LocalApprovalRegistry()
  const receipt = Promise.withResolvers<ApprovalDelivery>()
  const unregister = registry.register('elicitation', 'closed', () => receipt.promise)

  const delivery = registry.respond('elicitation', 'closed', { action: 'accept' })
  unregister()
  receipt.resolve({ ok: false, reason: 'unavailable' })
  assert.deepEqual(await delivery, { ok: false, reason: 'closed' })
  assert.equal(registry.size, 0)
})
