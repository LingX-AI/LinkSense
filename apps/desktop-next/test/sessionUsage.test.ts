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

test('session usage sums assistant response time and ignores user or invalid durations', () => {
  const usage = sessionUsage([
    message({ id: 'u', role: 'user', duration_ms: 9999 }),
    message({ id: 'a1', duration_ms: 1500 }),
    message({ id: 'a2', duration_ms: 2500 }),
    message({ id: 'a3', duration_ms: null }),
    message({ id: 'a4', duration_ms: -5 }),
  ])
  assert.equal(usage.durationMs, 4000)
  assert.equal(usage.outputTokens, null)
  assert.equal(usage.inputTokens, null)
})

test('session usage prefers reported cloud token totals and rejects malformed counts', () => {
  const messages = [message({ id: 'a1', duration_ms: 1200, usage: { outputTokens: 50 } })]
  const cloud = sessionUsage(messages, { input_tokens: '1200', output_tokens: '45' })
  assert.deepEqual(cloud, { durationMs: 1200, inputTokens: 1200n, outputTokens: 45n })
  const malformed = sessionUsage(messages, { input_tokens: '-1', output_tokens: 'abc' })
  assert.equal(malformed.inputTokens, null)
  assert.equal(malformed.outputTokens, 50n)
})

test('session usage falls back to summing per-message output token readings', () => {
  const usage = sessionUsage([
    message({ id: 'a1', usage: { outputTokens: 30 } }),
    message({ id: 'a2', usage: { outputTokens: 12 } }),
    message({ id: 'a3', parts: [{ type: 'text', text: 'only characters' }] }),
    message({ id: 'u', role: 'user', usage: { outputTokens: 100 } }),
  ])
  assert.equal(usage.outputTokens, 42n)
  assert.equal(usage.durationMs, null)
  assert.equal(usage.inputTokens, null)
})
