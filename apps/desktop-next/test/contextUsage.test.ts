import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentEvent, AgentId, Message, Part } from '../src/shared/protocol'
import {
  contextPanelRows, contextUsageCapacity, isContextUsageEvent, selectLocalCompaction, selectLocalContextUsage, selectStandaloneCompactions,
} from '../src/renderer/src/contextUsage.ts'
import { applyUpdates, collectUpdate, mergeLoadedHistory, type UpdateFrame } from '../src/renderer/src/transcriptUpdates.ts'
import { normalizeClaudeContext } from '../src/main/runtime/claude-context.ts'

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

test('request usage follows the measured model across a selection change and reopen', () => {
  const data = {
    model: 'model-a', request: true as const, measurementMethod: 'provider' as const, usedTokens: 52_000,
    modelContextWindow: null, breakdown: {
      inputTokens: 40_000, cachedInputTokens: 10_000, outputTokens: 12_000, reasoningOutputTokens: 2_000,
    },
  }
  const catalog = [
    { id: 'model-b', display_name: 'Model B', context_window: 32_000 },
    { id: 'model-a', display_name: 'Model A', context_window: 200_000 },
  ]
  for (const agent of ['codex', 'pi', 'claude', 'ai-sdk'] as const) {
    const latest = reply(agent, [{ type: 'event', kind: 'context.usage', data }])
    const usage = selectLocalContextUsage([latest], [], taskId, agent)
    assert.deepEqual(usage, data)
  }
  assert.deepEqual(contextUsageCapacity(data, catalog), { modelName: 'Model A', total: 200_000 })
  assert.deepEqual(contextUsageCapacity(data, catalog.slice(0, 1)), { modelName: 'model-a', total: null })
  assert.deepEqual(contextUsageCapacity({ ...data, model: undefined }, catalog), { modelName: undefined, total: null })
  assert.deepEqual(contextPanelRows(data, null).map(row => [row.id, row.tokens]), [
    ['input', 30_000], ['cached', 10_000], ['output', 12_000], ['reasoning', 2_000],
  ])
})

test('Claude usage keeps native category totals and expandable attribution after reopening the task', () => {
  const data = normalizeClaudeContext({
    totalTokens: 25_000, rawMaxTokens: 200_000, autoCompactThreshold: 167_000, isAutoCompactEnabled: true,
    categories: [
      { id: 'messages', name: 'Messages', tokens: 20_000, kind: 'used' },
      { name: 'Memory files', tokens: 300 },
      { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 41_000, isDeferred: true },
      { id: 'free_space', tokens: 175_000, kind: 'free' },
      { id: 'skills', tokens: -10 },
    ],
    memoryFiles: [{ path: '/private/local/project/CLAUDE.md', type: 'Project', tokens: 300 }],
    mcpTools: [
      { name: 'lookup', serverName: 'notes', tokens: 130, isLoaded: true },
      { name: 'summarize', serverName: 'notes', tokens: 41_000, isLoaded: false },
    ],
    skills: { totalSkills: 12, includedSkills: 1, skillFrontmatter: [
      { name: 'summaries', source: 'project', path: '/private/local/skill/SKILL.md', tokens: 90 },
    ] },
    apiUsage: { input_tokens: 800_000 },
  })
  assert.ok(data)
  assert.equal(data.usedTokens, 25_000)
  assert.deepEqual(data.details?.categories, [
    { id: 'messages', kind: 'used', tokens: 20_000 },
    { id: 'memory_files', kind: 'used', tokens: 300 },
    { id: 'mcp_tools_deferred', kind: 'deferred', tokens: 41_000 },
    { id: 'free_space', kind: 'free', tokens: 175_000 },
  ])
  assert.deepEqual(data.details?.autoCompact, { enabled: true, thresholdTokens: 167_000 })
  assert.deepEqual(data.details?.groups.find(group => group.id === 'mcp_tools_deferred')?.items,
    [{ name: 'summarize', source: 'notes', tokens: 41_000 }])
  assert.deepEqual(data.details?.groups.find(group => group.id === 'memory_files')?.items,
    [{ name: 'CLAUDE.md', source: 'Project', tokens: 300 }])
  assert.equal(data.details?.groups.find(group => group.id === 'skills')?.count, 12)
  assert.doesNotMatch(JSON.stringify(data), /\/private\/local|apiUsage/)
  const restored = selectLocalContextUsage([], [event('claude', 'context.usage', data)], taskId, 'claude')
  assert.deepEqual(restored?.details, data.details)
})

test('the last compaction comes from completed events for the selected local runtime', () => {
  const old = event('claude', 'context.compacted', { at: '2026-12-16T01:02:00.000Z' })
  const newest = reply('claude', [
    { type: 'event', kind: 'context.compacted', data: { at: '2026-12-16T01:03:00.000Z' } },
    { type: 'event', kind: 'context.compacted', data: { at: 'invalid' } },
  ])
  const unrelated = { ...event('claude', 'context.compacted', { at: '2026-12-16T01:05:00.000Z' }), task_id: 'other' }
  assert.equal(selectLocalCompaction([newest], [old, unrelated], taskId, 'claude'), '2026-12-16T01:03:00.000Z')
  assert.equal(selectLocalCompaction([newest], [old, unrelated], taskId, 'codex'), null)
})

test('returning to a streaming task reads compaction before its history arrives', () => {
  const at = '2026-12-16T01:03:00.000Z'
  const compacted = { type: 'event', kind: 'context.compacted', data: { at } } satisfies Part
  const stored = { ...reply('claude', [{ type: 'text', text: 'Earlier text' }]), status: 'streaming' as const }
  const frame: UpdateFrame = new Map()
  collectUpdate(frame, { task_id: taskId, message_id: stored.id, part_index: 1, part: compacted })
  const live = applyUpdates([], frame, taskId, 'claude')
  assert.equal(0 in live[0].parts, false)
  assert.equal(selectLocalCompaction(live, [], taskId, 'claude'), at)

  const [completed] = mergeLoadedHistory([stored], [{ ...live[0], status: 'done' }])
  assert.equal(completed.status, 'done')
  assert.deepEqual(completed.parts, [...stored.parts, compacted])
  assert.equal(selectLocalCompaction([completed], [], taskId, 'claude'), at)
})

test('standalone compactions keep their chronological place without repeating a message-part event', () => {
  const first = reply('claude', [], '2026-12-16T01:01:00.000Z')
  const followUp = { ...reply('claude', [], '2026-12-16T01:04:00.000Z'), role: 'user' as const, id: 'follow-up' }
  const completed = (id: string, at: string): AgentEvent => ({
    ...event('claude', 'context.compacted', { at }), id,
  })
  const early = completed('early', '2026-12-16T01:02:00.000Z')
  const late = completed('late', '2026-12-16T01:05:00.000Z')
  const inReply = completed('in-reply', '2026-12-16T01:03:00.000Z')
  first.parts[1] = { type: 'event', kind: inReply.kind, data: inReply.data }
  const otherTask = { ...late, id: 'elsewhere', task_id: 'other' }
  assert.deepEqual(
    selectStandaloneCompactions([first, followUp], [late, inReply, early, early, otherTask, completed('bad', 'invalid')], taskId),
    [
      { id: 'early', at: Date.parse('2026-12-16T01:02:00.000Z') },
      { id: 'late', at: Date.parse('2026-12-16T01:05:00.000Z') },
    ],
  )
})

test('context panel rows preserve category totals and account for unattributed usage', () => {
  const rows = contextPanelRows({
    usedTokens: 25_000,
    modelContextWindow: 200_000,
    breakdown: null,
    details: {
      categories: [
        { id: 'messages', kind: 'used', tokens: 20_000 },
        { id: 'memory_files', kind: 'used', tokens: 300 },
        { id: 'free_space', kind: 'free', tokens: 175_000 },
        { id: 'mcp_tools_deferred', kind: 'deferred', tokens: 41_000 },
      ],
      groups: [],
    },
  }, 200_000)
  assert.deepEqual(rows.map(row => [row.id, row.tokens]), [
    ['messages', 20_000], ['memory_files', 300], ['other', 4_700], ['free_space', 175_000],
    ['mcp_tools_deferred', 41_000],
  ])
})
