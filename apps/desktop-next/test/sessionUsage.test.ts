import assert from 'node:assert/strict'
import test from 'node:test'
import type { Message } from '../src/shared/protocol.ts'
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
