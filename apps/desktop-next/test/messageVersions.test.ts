import assert from 'node:assert/strict'
import test from 'node:test'
import { archivedMessageVersion, messageVersions } from '../src/renderer/src/messageVersions.ts'
import type { Message } from '../src/shared/protocol'

function reply(id: string, text: string, revisions?: Message[]): Message {
  return {
    id, task_id: 'task', agent: 'codex', role: 'assistant',
    created_at: '2026-12-24T00:00:00Z', status: 'done',
    parts: [{ type: 'text', text }],
    ...(revisions ? { revisions } : {}),
  }
}

test('versions list older replies before the active reply', () => {
  const first = reply('first', 'one')
  const second = reply('second', 'two')
  const active = reply('active', 'three', [first, second])
  assert.deepEqual(messageVersions(active).map(message => message.id), ['first', 'second', 'active'])
  assert.deepEqual(messageVersions(first).map(message => message.id), ['first'])
})

test('archiving flattens revisions so repeated regenerates keep every reply', () => {
  const first = reply('first', 'one')
  const active = reply('second', 'two', [first])
  const snapshot = archivedMessageVersion(active)
  assert.equal('revisions' in snapshot, false)
  const next = reply('third', 'three', [first, snapshot])
  assert.deepEqual(messageVersions(next).map(message => message.id), ['first', 'second', 'third'])
})
