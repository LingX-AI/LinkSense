import assert from 'node:assert/strict'
import test from 'node:test'
import type { Message } from '../src/shared/protocol.ts'
import type { LinkSenseCloudTurn } from '../src/shared/linksense.ts'
import { sessionUsage } from '../src/renderer/src/sessionUsage.ts'

function message(overrides: Partial<Message>): Message {
  return {
    id: 'm', task_id: 'task', role: 'assistant', agent: 'codex', status: 'done',
    created_at: '', parts: [], ...overrides,
  }
}

const usageEvent = (data: unknown): Message['parts'][number] => ({ type: 'event', kind: 'model.usage', data })

test('session usage aggregates response time, request outcomes, and timed replies', () => {
  const usage = sessionUsage([
    message({ id: 'u', role: 'user', duration_ms: 9999 }),
    message({ id: 'a1', duration_ms: 1500, status: 'done' }),
    message({ id: 'a2', duration_ms: 2500, status: 'error' }),
    message({ id: 'a3', duration_ms: null, status: 'cancelled' }),
    message({ id: 'a4', duration_ms: -5, status: 'streaming' }),
  ])
  assert.equal(usage.durationMs, 4000)
  assert.equal(usage.timedReplies, 2)
  assert.deepEqual([usage.requests, usage.succeeded, usage.failed, usage.cancelled], [3, 1, 1, 1])
  assert.equal(usage.outputTokens, null)
  assert.equal(usage.inputTokens, null)
})

test('session usage reads the last cumulative turn usage event per reply with cache breakdown', () => {
  const usage = sessionUsage([
    message({
      id: 'a1',
      parts: [
        usageEvent({ inputTokens: 100, outputTokens: 5 }),
        usageEvent({ inputTokens: 1000, outputTokens: 20, cachedInputTokens: 900, cacheWriteTokens: 100 }),
      ],
    }),
    message({ id: 'a2', parts: [usageEvent({ inputTokens: 500, outputTokens: 30, cachedInputTokens: 450 })] }),
  ])
  assert.equal(usage.inputTokens, 1500n)
  assert.equal(usage.cachedInputTokens, 1350n)
  assert.equal(usage.cacheWriteTokens, 100n)
  assert.equal(usage.uncachedInputTokens, 50n)
  assert.equal(usage.outputTokens, 50n)
})

test('session usage can read a streaming reply with missing part indices', () => {
  const reply = message({ status: 'streaming', parts: [usageEvent({ inputTokens: 100, outputTokens: 5 })] })
  reply.parts[2] = { type: 'text', text: 'Continuing' }
  const usage = sessionUsage([reply])
  assert.equal(usage.inputTokens, 100n)
  assert.equal(usage.outputTokens, 5n)
})

test('session usage falls back to per-message output readings when no usage event exists', () => {
  const usage = sessionUsage([
    message({ id: 'a1', usage: { outputTokens: 30 } }),
    message({ id: 'a2', usage: { outputTokens: 12 } }),
    message({ id: 'a3', parts: [{ type: 'text', text: 'only characters' }] }),
    message({ id: 'u', role: 'user', usage: { outputTokens: 100 } }),
  ])
  assert.equal(usage.outputTokens, 42n)
  assert.equal(usage.inputTokens, null)
  assert.equal(usage.cachedInputTokens, null)
  assert.equal(usage.uncachedInputTokens, null)
})

test('reported cloud totals override input and output and clear the local cache breakdown', () => {
  const reply = message({
    id: 'a1', duration_ms: 1200,
    parts: [usageEvent({ inputTokens: 1000, cachedInputTokens: 900, outputTokens: 5 })],
  })
  const cloud = sessionUsage([reply], { input_tokens: '1200', output_tokens: '45' })
  assert.equal(cloud.inputTokens, 1200n)
  assert.equal(cloud.outputTokens, 45n)
  assert.equal(cloud.uncachedInputTokens, 1200n)
  assert.equal(cloud.cachedInputTokens, null)
  assert.equal(cloud.cacheWriteTokens, null)
  assert.equal(cloud.durationMs, 1200)
  assert.equal(cloud.requests, 1)
  const malformed = sessionUsage([reply], { input_tokens: '-1', output_tokens: 'abc' })
  assert.equal(malformed.inputTokens, 1000n)
  assert.equal(malformed.cachedInputTokens, 900n)
  assert.equal(malformed.outputTokens, 5n)
})

test('cloud outcomes count actual turns and output speed pairs tokens and time from the same turns', () => {
  const start = '2026-12-10T12:00:00.000Z'
  const turn = (id: string, status: LinkSenseCloudTurn['status'], completed_at: string | null): LinkSenseCloudTurn => ({
    id, status, completed_at, started_at: start, conversation_id: 'task', sequence_no: 1,
    task_kind: 'turn', error_code: null, error_message: null,
  })
  const turns = [
    turn('older', 'completed', '2026-12-10T12:01:00.000Z'),
    turn('two-replies', 'failed', '2026-12-10T12:00:02.000Z'),
    turn('no-reply', 'failed', '2026-12-10T12:00:01.000Z'),
    { ...turn('cancelled', 'interrupted', null), interrupted_at: '2026-12-10T12:00:01.000Z' },
    turn('untimed', 'completed', null),
    turn('active', 'running', null),
  ]
  const usage = sessionUsage([
    message({ id: 'first' }),
    message({ id: 'last', status: 'error' }),
  ], { input_tokens: '10000', output_tokens: '9600' }, {
    turns, turnOutputs: new Map([
      ['two-replies', 60n], ['cancelled', 0n], ['untimed', 200n], ['active', 30n], ['previous-window', 100n],
    ]),
  })
  assert.deepEqual([usage.requests, usage.succeeded, usage.failed, usage.cancelled], [5, 2, 2, 1])
  assert.equal(usage.durationMs, 64_000)
  assert.equal(usage.outputTokens, 9600n)
  assert.equal(usage.outputSpeed, 20)
  assert.equal(usage.timedReplies, 2)
  assert.equal(sessionUsage([], { input_tokens: '100', output_tokens: '20' }, { turns }).outputSpeed, null)
})
