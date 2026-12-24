import assert from 'node:assert/strict'
import test from 'node:test'
import { collectUpdate, applyUpdates, mergeLoadedHistory } from '../src/renderer/src/transcriptUpdates.ts'
import type { ChatUpdate, Message } from '../src/shared/protocol'

function update(id: string, part_index: number, text: string, task_id = 'current'): ChatUpdate {
  return { task_id, message_id: id, part_index, part: { type: 'text', text } }
}
const previous: Message = {
  id: 'first', task_id: 'current', agent: 'codex', role: 'assistant',
  created_at: '2026-12-14T00:00:00Z', status: 'done', parts: [{ type: 'text', text: 'saved' }],
}

test('one frame retains the last full snapshot of each part and skips a different task', () => {
  const frame = new Map<string, Map<number, ChatUpdate>>()
  for (let n = 0; n < 500; n++) collectUpdate(frame, update('out', 1, String(n)))
  collectUpdate(frame, update('out', 0, 'context'))
  collectUpdate(frame, update('stale', 0, 'not here', 'other'))
  assert.equal(frame.get('out')?.size, 2)
  const messages = applyUpdates([previous], frame, 'current', 'codex')
  assert.equal(messages[0], previous)
  assert.equal(messages.length, 2)
  assert.deepEqual(messages[1].parts, [{ type: 'text', text: 'context' }, { type: 'text', text: '499' }])
  const next = new Map()
  collectUpdate(next, update('out', 1, 'new'))
  const updated = applyUpdates(messages, next, 'current', 'codex')
  assert.equal(updated[1].parts[0], messages[1].parts[0])
  assert.deepEqual(messages[1].parts[1], { type: 'text', text: '499' })
  assert.deepEqual(updated[1].parts[1], { type: 'text', text: 'new' })
})

test('late history fills missing parts without reverting a new update or a terminal state', () => {
  const saved = { ...previous, status: 'streaming' as const }
  const late: Message = { ...previous, parts: [], status: 'cancelled' }
  late.parts[1] = { type: 'text', text: 'received' }
  const [merged] = mergeLoadedHistory([saved], [late])
  assert.equal(merged.status, 'cancelled')
  assert.deepEqual(merged.parts, [...saved.parts, late.parts[1]])
  assert.deepEqual(mergeLoadedHistory([previous], [{ ...previous, id: 'next' }]).map(m => m.id), ['first', 'next'])
})

test('history merge keeps archived revisions when a live retry update has none', () => {
  const revision = { ...previous, id: 'older' }
  const saved = { ...previous, status: 'streaming' as const, revisions: [revision] }
  const live = { ...previous, status: 'streaming' as const, parts: [{ type: 'text' as const, text: 'streamed' }] }
  const [merged] = mergeLoadedHistory([saved], [live])
  assert.deepEqual(merged.revisions?.map(message => message.id), ['older'])
  assert.deepEqual(merged.parts, live.parts)
})
