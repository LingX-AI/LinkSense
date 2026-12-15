import assert from 'node:assert/strict'
import test from 'node:test'
import type { Message, Part } from '../src/shared/protocol.ts'
import { OutputTiming } from '../src/main/runtime/output-timing.ts'
import { selectSessionFooterStats } from '../src/renderer/src/session-footer-stats.ts'

function reply(id: string, agent: Message['agent'], parts: Part[], usage?: unknown): Message {
  return { id, task_id: 'selected', agent, role: 'assistant', parts, status: 'done', created_at: '2026-01-01T00:00:00Z', usage }
}

const event = (kind: string, data: unknown): Part => ({ type: 'event', kind, data })

test('decode timing begins with output and excludes pauses before and between model calls', () => {
  let now = 0
  const timing = new OutputTiming(() => now)
  assert.equal(timing.finish(100), null)
  now = 4000
  timing.output()
  now = 4500
  timing.output()
  now = 5000
  assert.deepEqual(timing.finish(80), { outputTokens: 80, decodeMs: 1000 })
  now = 20000
  assert.equal(timing.finish(80), null)
  timing.output()
  now = 20400
  assert.deepEqual(timing.finish(20), { outputTokens: 20, decodeMs: 400 })
  timing.output()
  timing.reset()
  now = 21000
  assert.equal(timing.finish(20), null)
})

test('Codex shows its cumulative thread usage once and only uses measured decode spans for speed', () => {
  const earlier = reply('earlier', 'codex', [
    event('usage.updated', { tokenUsage: { total: { inputTokens: 500, cachedInputTokens: 30, outputTokens: 50 } } }),
    event('model.output.measured', { outputTokens: 50, decodeMs: 1000 }),
  ])
  const last = reply('latest', 'codex', [
    event('usage.updated', { tokenUsage: { total: { inputTokens: 1700, cachedInputTokens: 100, outputTokens: 150 },
      last: { inputTokens: 200, outputTokens: 40 } } }),
    event('model.output.measured', { outputTokens: 20, decodeMs: 1000 }),
    event('model.output.measured', { outputTokens: 80, decodeMs: 1000 }),
    event('model.output.measured', { outputTokens: 1000, decodeMs: 0 }),
  ])
  assert.deepEqual(selectSessionFooterStats([earlier, last], 'selected', 'codex'), {
    tokens: { input: 1700n, output: 150n }, tokensPerSecond: 50,
  })
  assert.deepEqual(selectSessionFooterStats([earlier, last], 'selected', 'codex', {
    id: 'usage', task_id: 'selected', agent: 'codex', kind: 'usage.updated', created_at: '2026-01-01T00:00:02Z',
    data: { tokenUsage: { total: { inputTokens: 1800, outputTokens: 170 } } },
  }), { tokens: { input: 1800n, output: 170n }, tokensPerSecond: 50 })
})

test('Claude includes prompt cache buckets and ACP counts genuine usage without using context occupancy as spend', () => {
  const claude = reply('claude', 'claude', [
    event('usage.updated', { usage: { input_tokens: 2, cache_read_input_tokens: 25, cache_creation_input_tokens: 3, output_tokens: 4 } }),
  ])
  const dsh = reply('dsh', 'dsh', [event('usage_update', { used: 8700, size: 20000 })], {
    inputTokens: 12, outputTokens: 4, totalTokens: 16,
  })
  const other = { ...dsh, task_id: 'another' }
  assert.deepEqual(selectSessionFooterStats([claude, dsh, other], 'selected', 'claude'), {
    tokens: { input: 30n, output: 4n }, tokensPerSecond: null,
  })
  assert.deepEqual(selectSessionFooterStats([claude, dsh, other], 'selected', 'dsh'), {
    tokens: { input: 12n, output: 4n }, tokensPerSecond: null,
  })
  assert.deepEqual(selectSessionFooterStats([{ ...dsh, usage: undefined, duration_ms: 1000 }], 'selected', 'dsh'), {
    tokens: null, tokensPerSecond: null,
  })
})
