import assert from 'node:assert/strict'
import test from 'node:test'
import { boundedHandoffText, handoffSnapshot, type HandoffHistory } from '../src/main/handoff-history.ts'

test('reports a pending approval while exposing only a bounded list of visible messages', () => {
  const history: HandoffHistory = {
    title: 'Sort invoices',
    message_count: 5,
    history_truncated: false,
    messages: [
      { id: 'empty', role: 'assistant', text: '', status: 'done', agent: 'codex' },
      ...['first', 'second', 'third'].map(id => ({
        id, role: 'user' as const, text: 'x'.repeat(80_000), agent: 'codex', status: 'done' as const,
      })),
      { id: 'waiting', role: 'assistant', text: '', status: 'streaming', agent: 'codex' },
    ],
  }
  const snapshot = handoffSnapshot(history, true)
  assert.equal(snapshot.status, 'waiting_for_approval')
  assert.equal(snapshot.history_truncated, true)
  assert.deepEqual(snapshot.messages.map(message => [message.id, message.text.length]), [
    ['first', 32_000], ['second', 64_000], ['third', 64_000],
  ])
  assert.deepEqual(Object.keys(snapshot.messages[0]), ['id', 'role', 'text'])
  assert.equal(handoffSnapshot(history, false).status, 'running')
})

test('title and message limits do not publish broken UTF-16 characters', () => {
  assert.equal(boundedHandoffText('x😀z', 2), 'x')
  assert.equal(boundedHandoffText('x😀z', 3), 'x😀')
})
