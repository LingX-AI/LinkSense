import assert from 'node:assert/strict'
import test from 'node:test'
import type { Message } from '../src/shared/protocol.ts'
import { findNewMessageBoundary, snapshotMessages } from '../src/renderer/src/newMessageBoundary.ts'

function message(id: string, text: string, status: Message['status'] = 'done'): Message {
  return {
    id,
    task_id: 'task-1',
    role: 'assistant',
    agent: 'codex',
    parts: [{ type: 'text', text }],
    created_at: '2026-12-20T00:00:00.000Z',
    status,
  }
}

test('does not mark the initial history as new', () => {
  const history = [message('one', 'old')]
  assert.equal(findNewMessageBoundary(history, undefined), null)
})

test('finds the first appended message', () => {
  const previous = snapshotMessages([message('one', 'old')])
  assert.equal(findNewMessageBoundary([message('one', 'old'), message('two', 'new')], previous), 'two')
})

test('finds a message whose streaming content changed while away', () => {
  const previous = snapshotMessages([message('one', 'partial', 'streaming')])
  assert.equal(findNewMessageBoundary([message('one', 'complete')], previous), 'one')
})

test('prefers the first appended message when an earlier reply also finished', () => {
  const previous = snapshotMessages([message('one', 'partial', 'streaming')])
  assert.equal(findNewMessageBoundary([message('one', 'complete'), message('two', 'new')], previous), 'two')
})

test('does not mark an unchanged history or a reorder as new', () => {
  const history = [message('one', 'old'), message('two', 'new')]
  const previous = snapshotMessages(history)
  assert.equal(findNewMessageBoundary([history[1], history[0]], previous), null)
})
