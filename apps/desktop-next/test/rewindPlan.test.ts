import assert from 'node:assert/strict'
import test from 'node:test'
import type { Message, Part } from '../src/shared/protocol.ts'
import {
  IMPORT_MAX_TEXT_CHARS,
  IMPORT_MAX_TOTAL_CHARS,
  IMPORT_TITLE_MAX,
  branchAgentFor,
  branchTaskTitle,
  buildRewindPlan,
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

test('branchTaskTitle and branchAgentFor respect Core constraints and known local agents', () => {
  const title = branchTaskTitle('Original chat', 'Line one\nLine two', '分支', '新对话')
  assert.equal(title, 'Line one · 分支')
  assert.ok(branchTaskTitle('T'.repeat(500), '', 'Branch', 'New chat').length <= IMPORT_TITLE_MAX)
  assert.ok(branchTaskTitle('', '', 'Branch', 'Fallback title').startsWith('Fallback title'))
  assert.equal(branchAgentFor('claude', 'codex'), 'claude')
  assert.equal(branchAgentFor('unknown-agent', 'codex'), 'codex')
  assert.equal(branchAgentFor(null, null), 'ai-sdk')
})
