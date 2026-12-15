import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentEvent, AgentId, Message, Part } from '../src/shared/protocol'
import { isContextUsageEvent, selectLocalContextUsage } from '../src/renderer/src/contextUsage.ts'

const taskId = 'selected-task'
const breakdown = { inputTokens: 9_000, cachedInputTokens: 2_000, outputTokens: 1000, reasoningOutputTokens: 500 }
const codex = {
  threadId: 'thread-native',
  turnId: 'turn-native',
  tokenUsage: {
    total: { totalTokens: 65_000, inputTokens: 59_000, cachedInputTokens: 3000, outputTokens: 6000, reasoningOutputTokens: 1000 },
    last: { totalTokens: 10_000, ...breakdown },
    modelContextWindow: 100_000,
  },
}

function reply(agent: AgentId, parts: Part[], created_at = '2026-12-16T01:01:00.000Z'): Message {
  return { id: 'reply', agent, role: 'assistant', task_id: taskId, status: 'done', created_at, parts }
}

function event(agent: AgentId, kind: string, data: unknown, created_at = '2026-12-16T01:01:01.000Z'): AgentEvent {
  return { id: 'event', agent, task_id: taskId, kind, data, created_at }
}

test('local Codex uses the latest native request occupancy in stored and streamed replies', () => {
  const previous = reply('codex', [{ type: 'event', kind: 'usage.updated', data: { tokenUsage: { last: { totalTokens: 5000 } } } }])
  const latest = {
    ...reply('codex', [
      { type: 'event', kind: 'usage.updated', data: codex },
      { type: 'text', text: 'Hello' },
    ], '2026-12-16T01:02:00.000Z'),
    status: 'streaming' as const,
  }
  const unrelated = { ...reply('codex', [{ type: 'event', kind: 'usage.updated', data: codex }]), task_id: 'other-task' }
  assert.deepEqual(selectLocalContextUsage([previous, latest, unrelated], [], taskId, 'codex'), {
    usedTokens: 10_000, modelContextWindow: 100_000, breakdown,
  })
  assert.equal(selectLocalContextUsage([latest], [], taskId, 'claude'), null)
  assert.equal(selectLocalContextUsage([latest], [], null, 'codex'), null)
})

test('ACP occupancy can be reported outside a reply and may fall to zero after compaction', () => {
  const previous = reply('pi', [{ type: 'event', kind: 'usage_update', data: { sessionUpdate: 'usage_update', used: 4000, size: 20_000 } }])
  const stale = event('pi', 'usage_update', { used: 500, size: 20_000 }, '2026-12-16T01:00:00.000Z')
  const empty = event('pi', 'usage_update', { used: 0, size: 20_000 }, '2026-12-16T01:02:00.000Z')
  const foreign = { ...event('pi', 'usage_update', { used: 6000, size: 20_000 }), task_id: 'other-task' }
  assert.equal(selectLocalContextUsage([previous], [stale, foreign], taskId, 'pi')?.usedTokens, 4000)
  assert.deepEqual(selectLocalContextUsage([previous], [stale, empty, foreign], taskId, 'pi'), {
    usedTokens: 0, modelContextWindow: 20_000, breakdown: null,
  })
})

test('invalid counters and providers billing totals never become context usage', () => {
  const broken = [
    { type: 'event' as const, kind: 'usage.updated', data: { tokenUsage: { total: { totalTokens: 1000 } } } },
    { type: 'event' as const, kind: 'usage.updated', data: { tokenUsage: { last: { totalTokens: -1 }, modelContextWindow: 0 } } },
    { type: 'event' as const, kind: 'usage_update', data: { used: 1, size: -1000 } },
    { type: 'event' as const, kind: 'usage_update', data: { used: Number.MAX_SAFE_INTEGER + 1, size: 2000 } },
    { type: 'event' as const, kind: 'usage_update', data: { used: '1', size: 2000 } },
  ]
  assert.equal(selectLocalContextUsage([reply('codex', broken)], [], taskId, 'codex'), null)
  assert.equal(selectLocalContextUsage([reply('claude', [{
    type: 'event', kind: 'usage.updated', data: {
      usage: { input_tokens: 50, output_tokens: 10 },
      modelUsage: { sonnet: { inputTokens: 50, outputTokens: 10, contextWindow: 200_000 } },
    },
  }])], [], taskId, 'claude'), null)
  const incomplete = reply('codex', [{ type: 'event', kind: 'usage.updated', data: {
    tokenUsage: { last: { totalTokens: 20, inputTokens: 10, cachedInputTokens: 11, outputTokens: 10, reasoningOutputTokens: 5 }, modelContextWindow: null },
  } }])
  assert.deepEqual(selectLocalContextUsage([incomplete], [], taskId, 'codex'), {
    usedTokens: 20, modelContextWindow: null, breakdown: null,
  })
})

test('only the dedicated Claude context event produces a meter, including after reopen', () => {
  const claudeUsage = event('claude', 'context.usage', { usedTokens: 5000, modelContextWindow: 200_000 })
  assert.deepEqual(selectLocalContextUsage([], [claudeUsage], taskId, 'claude'), {
    usedTokens: 5000, modelContextWindow: 200_000, breakdown: null,
  })
  assert.equal(selectLocalContextUsage([], [claudeUsage], taskId, 'codex'), null)
  assert.equal(isContextUsageEvent(claudeUsage.kind), true)
  assert.equal(isContextUsageEvent('provider.raw'), false)
})
