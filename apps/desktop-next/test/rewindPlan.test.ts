import assert from 'node:assert/strict'
import test from 'node:test'
import type { Message, Part } from '../src/shared/protocol.ts'
import {
  IMPORT_MAX_TEXT_CHARS,
  IMPORT_MAX_TOTAL_CHARS,
  IMPORT_TITLE_MAX,
  branchAgentFor,
  branchTaskTitle,
  buildForkEntries,
  buildRewindPlan,
  inheritBranchModelSource,
  listRewindOptions,
  plainMessageText,
  priorHistoryMessageIds,
} from '../src/renderer/src/rewindPlan.ts'

function msg(id: string, role: 'user' | 'assistant' | 'system', parts: Part[], createdAt = '2026-12-24T08:00:00.000Z'): Message {
  return {
    id,
    task_id: 'task-1',
    role,
    parts,
    status: 'done',
    created_at: createdAt,
    agent: 'ai-sdk',
    token_usage: null,
  } as unknown as Message
}

const sample: Message[] = [
  msg('u1', 'user', [{ type: 'text', text: 'First question\nwith detail' }]),
  msg('a1', 'assistant', [
    { type: 'thought', text: 'private chain' },
    { type: 'text', text: 'First answer' },
    { type: 'tool_call', id: 't1', title: 'bash', kind: 'execute', status: 'completed' } as Part,
  ]),
  msg('u2', 'user', [{ type: 'text', text: 'Second question' }]),
  msg('a2', 'assistant', [{ type: 'text', text: 'Second answer' }]),
  msg('u3', 'user', [{ type: 'text', text: 'Third question' }]),
  msg('a3', 'assistant', [{ type: 'text', text: 'Third answer' }]),
]

test('listRewindOptions lists non-empty user prompts with previews and counters', () => {
  const options = listRewindOptions(sample)
  assert.deepEqual(options.map(option => option.messageId), ['u1', 'u2', 'u3'])
  assert.equal(options[0].userIndex, 1)
  assert.equal(options[0].preview, 'First question')
  assert.equal(options[0].remainingAfterUser, 2)
  assert.equal(options[2].remainingAfterUser, 0)
})

test('plainMessageText extracts only user-visible text, never thoughts or tool outputs', () => {
  assert.equal(plainMessageText(sample[1]), 'First answer')
})

test('priorHistoryMessageIds marks only user messages that have non-empty prior turns', () => {
  const ids = priorHistoryMessageIds(sample)
  assert.equal(ids.has('u1'), false)
  assert.equal(ids.has('u2'), true)
  assert.equal(ids.has('u3'), true)
})

test("buildRewindPlan 'before' keeps earlier turns and prefills original prompt", () => {
  const plan = buildRewindPlan(sample, 'u2', 'before')!
  assert.equal(plan.mode, 'before')
  assert.equal(plan.prefillText, 'Second question')
  assert.deepEqual(plan.messages.map(entry => entry.role), ['user', 'assistant'])
  assert.deepEqual(plan.messages.map(entry => entry.text), ['First question\nwith detail', 'First answer'])
  assert.equal(plan.messages[0].created_at, '2026-12-24T08:00:00.000Z')
})

test("buildRewindPlan 'before' on the first turn yields empty import history (new draft path)", () => {
  const plan = buildRewindPlan(sample, 'u1', 'before')!
  assert.equal(plan.prefillText, 'First question\nwith detail')
  assert.deepEqual(plan.messages, [])
})

test("buildRewindPlan 'after' includes the target turn up to the next user prompt and leaves input empty", () => {
  const mid = buildRewindPlan(sample, 'u2', 'after')!
  assert.equal(mid.prefillText, '')
  assert.deepEqual(mid.messages.map(entry => entry.text), [
    'First question\nwith detail', 'First answer', 'Second question', 'Second answer',
  ])
  const last = buildRewindPlan(sample, 'u3', 'after')!
  assert.equal(last.messages.at(-1)?.text, 'Third answer')
})

test('buildRewindPlan enforces Core character and message budgets', () => {
  const huge: Message[] = []
  for (let index = 0; index < 30; index++) {
    huge.push(msg(`u${index}`, 'user', [{ type: 'text', text: `${index}:` + 'x'.repeat(90_000) }]))
    huge.push(msg(`a${index}`, 'assistant', [{ type: 'text', text: 'y'.repeat(90_000) }]))
  }
  const plan = buildRewindPlan(huge, 'u29', 'after')!
  assert.ok(plan.messages.length > 0)
  const total = plan.messages.reduce((sum, entry) => sum + entry.text.length, 0)
  assert.ok(total <= IMPORT_MAX_TOTAL_CHARS, `total ${total} must be <= ${IMPORT_MAX_TOTAL_CHARS}`)
  assert.ok(plan.messages.every(entry => entry.text.length > 0 && entry.text.length <= IMPORT_MAX_TEXT_CHARS))
  assert.equal(buildRewindPlan(sample, 'nonexistent', 'before'), null)
})

test('buildForkEntries copies the full conversation and drops non-text parts', () => {
  const entries = buildForkEntries(sample)
  assert.deepEqual(entries.map(entry => entry.role), ['user', 'assistant', 'user', 'assistant', 'user', 'assistant'])
  assert.deepEqual(entries.map(entry => entry.text), [
    'First question\nwith detail', 'First answer', 'Second question', 'Second answer', 'Third question', 'Third answer',
  ])
  assert.equal(entries[0].created_at, '2026-12-24T08:00:00.000Z')
  assert.deepEqual(buildForkEntries([]), [])
})

test('branchTaskTitle and branchAgentFor respect Core constraints and known local agents', () => {
  const title = branchTaskTitle('Original chat', 'Line one\nLine two', '分支', '新对话')
  assert.equal(title, 'Line one · 分支')
  assert.ok(branchTaskTitle('T'.repeat(500), '', 'Branch', 'New chat').length <= IMPORT_TITLE_MAX)
  assert.ok(branchTaskTitle('', '', 'Branch', 'Fallback title').startsWith('Fallback title'))
  assert.equal(branchAgentFor('claude', 'codex'), 'claude')
  assert.equal(branchAgentFor('unknown-agent', 'codex'), 'codex')
  assert.equal(branchAgentFor(null, null), 'ai-sdk')
})

test('inheritBranchModelSource copies source provider and model onto the branch task', async () => {
  const calls: Array<[string, Record<string, unknown>]> = []
  const ok = await inheritBranchModelSource(async (method, params) => {
    calls.push([method, params])
    if (method === 'agent.model_source') return { provider_id: 'prov-1', model_id: 'deepseek-v4.1' }
    return {}
  }, 'source-1', 'branch-1', 'ai-sdk')
  assert.equal(ok, true)
  assert.deepEqual(calls, [
    ['agent.model_source', { task_id: 'source-1', agent: 'ai-sdk' }],
    ['agent.select_model_source', {
      task_id: 'branch-1', agent: 'ai-sdk', provider_id: 'prov-1', model_id: 'deepseek-v4.1',
    }],
  ])
})

test('inheritBranchModelSource skips selecting when source has no resolved provider or model', async () => {
  for (const reply of [null, {}, { provider_id: 'p', model_id: '' }, { provider_id: '', model_id: 'm' }]) {
    const methods: string[] = []
    const ok = await inheritBranchModelSource(async method => {
      methods.push(method)
      return reply
    }, 's', 'b', 'ai-sdk')
    assert.equal(ok, false)
    assert.deepEqual(methods, ['agent.model_source'])
  }
})

test('inheritBranchModelSource returns false without throwing on model lookup failure', async () => {
  const ok = await inheritBranchModelSource(async () => {
    throw new Error('RPC offline')
  }, 's', 'b', 'codex')
  assert.equal(ok, false)
})

test('inheritBranchModelSource returns false without throwing on select_model_source failure', async () => {
  let selectCalled = false
  const ok = await inheritBranchModelSource(async method => {
    if (method === 'agent.select_model_source') {
      selectCalled = true
      throw new Error('MODEL_PROVIDER_DRAFT_ONLY')
    }
    return { provider_id: 'p', model_id: 'm' }
  }, 's', 'b', 'ai-sdk')
  assert.equal(ok, false)
  assert.equal(selectCalled, true)
})
