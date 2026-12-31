import assert from 'node:assert/strict'
import test from 'node:test'
import type { Message, Part } from '../src/shared/protocol.ts'
import { sessionReview } from '../src/renderer/src/sessionReviewData.ts'

const assistant = (id: string, parts: Part[], task = 'one'): Message => ({
  id, task_id: task, status: 'done', role: 'assistant', agent: 'codex',
  parts, created_at: '', duration_ms: null, stop_reason: null, usage: null,
})
const output = (path: string, id: string): Part => ({
  type: 'event', kind: 'file.output', data: { schema_version: 1, tool_call_id: id, files: [{ path }] },
})
const change = (id: string, files: object[]): Part => ({
  type: 'event', kind: 'file.change', data: { schema_version: 1, tool_call_id: id, files },
})
const edit = (id: string, path: string): Extract<Part, { type: 'tool_call' }> => ({
  type: 'tool_call', id, status: 'completed', title: 'Edit', kind: 'edit',
  content: [{ type: 'diff', path, oldText: 'before', newText: 'after' }],
})

test('task review keeps distinct previewable outputs and the recorded edits to a file, across replies', () => {
  const messages = [
    assistant('foreign', [output('private.md', 'x'), change('x', [{ path: 'private.md', operation: 'write' }])], 'other'),
    assistant('first', [change('a', [{ path: 'a.ts', operation: 'update', before: 'before', after: 'after' }]), output('a.ts', 'a'), output('b.ts', 'b')]),
    assistant('next', [change('c', [{ path: 'a.ts', operation: 'update', before: 'after', after: 'again' }]), output('a.ts', 'c')]),
  ]
  const result = sessionReview(messages, 'one', 'local')
  assert.deepEqual(result.files.map(item => item.name), ['a.ts', 'b.ts'])
  assert.deepEqual(result.changes.map(item => item.path), ['a.ts'])
  assert.equal(result.changes[0].edits.length, 2)
  assert.equal(result.changes[0].latest.diff?.added, 1)
})

test('streamed text reuses earlier reviews, while edited history and source changes recompute them', () => {
  const first = assistant('first', [edit('x', 'a.ts'), output('a.ts', 'x')])
  const reply = assistant('second', [{ type: 'text', text: 'a' }])
  const original = sessionReview([first, reply], 'one', 'local')
  const next = sessionReview([first, assistant('second', [{ type: 'text', text: 'ab' }])], 'one', 'local')
  assert.equal(next.files[0], original.files[0])
  assert.deepEqual(sessionReview([first], 'one', 'cloud').files, [])
  assert.deepEqual(sessionReview([first], 'other', 'local').files, [])
  const changed = assistant('first', [output('b.ts', 'y')])
  assert.equal(sessionReview([changed, reply], 'one', 'local').files[0].name, 'b.ts')
})

test('opening file changes for a previous reply shows only that version in the selected task', () => {
  const previous = assistant('previous', [
    change('old', [{ path: 'old.ts', operation: 'add', after: 'previous reply\n' }]),
  ])
  const current = {
    ...assistant('current', [change('new', [{ path: 'new.ts', operation: 'add', after: 'current reply\n' }])]),
    revisions: [previous, assistant('foreign', previous.parts, 'other')],
  }

  assert.deepEqual(sessionReview([current], 'one', 'local').changes.map(file => file.path), ['new.ts'])
  assert.deepEqual(sessionReview([current], 'one', 'local', 'previous').changes.map(file => file.path), ['old.ts'])
  assert.deepEqual(sessionReview([current], 'one', 'local', 'foreign').changes, [])
})

test('failed, unmatched, raw or invented changes cannot become a review preview', () => {
  const result = sessionReview([assistant('a', [
    { type: 'text', text: 'Wrote private.ts' }, edit('x', 'different.ts'),
    { ...edit('y', 'failed.ts'), status: 'failed' },
    { type: 'event', kind: 'file_change.completed', data: { files: [{ path: 'fake.ts' }] } },
    output('a.ts', 'x'), output('failed.ts', 'y'),
  ])], 'one', 'local')
  assert.equal(result.files.length, 2)
  assert.deepEqual(result.changes, [])
  assert.equal(result.tools.filter(tool => tool.status === 'failed').length, 1)
})

test('cloud review only accepts output artifacts belonging to the selected conversation', () => {
  const file = { id: 'cloud-file', conversation_id: 'one', filename: 'answer.ts', kind: 'artifact', size_bytes: 15 }
  const messages = [assistant('a', [
    output('local.ts', 'local'),
    { type: 'event', kind: 'cloud.artifact', data: { file: { ...file, conversation_id: 'other', id: 'bad' } } },
    { type: 'event', kind: 'cloud.attachment', data: { file: { ...file, kind: 'attachment' } } },
    { type: 'event', kind: 'cloud.artifact', data: { file } },
  ])]
  assert.deepEqual(sessionReview(messages, 'one', 'cloud').files.map(item => item.name), ['answer.ts'])
  assert.deepEqual(sessionReview(messages, 'one', 'local').files.map(item => item.name), ['local.ts'])
})

test('a confirmed deletion is reviewable without becoming a source file preview', () => {
  const review = sessionReview([assistant('one', [change('c', [
    { path: 'a.ts', operation: 'delete', before: 'removed\n' },
  ])])], 'one', 'local')
  assert.deepEqual(review.files, [])
  assert.equal(review.changes[0].latest.diff?.removed, 1)
})

test('a created deliverable is both an output and a change until the assistant removes it', () => {
  const creation = assistant('one', [
    output('report.md', 'a'), change('a', [{ path: 'report.md', operation: 'add', after: 'Report\n' }]),
  ])
  const created = sessionReview([creation], 'one', 'local')
  assert.deepEqual(created.files.map(file => file.name), ['report.md'])
  assert.equal(created.changes[0].latest.diff?.added, 1)
  const removed = sessionReview([creation, assistant('two', [
    change('b', [{ path: 'report.md', operation: 'delete', before: 'Report\n' }]),
  ])], 'one', 'local')
  assert.deepEqual(removed.files, [])
  assert.equal(removed.changes[0].latest.operation, 'delete')
})

test('a sparse streaming transcript still shows confirmed files and does not replay stale running states', () => {
  const parts: Part[] = []
  parts[2] = output('notes.md', 'file')
  parts[3] = { type: 'tool_call', id: 'pending', kind: 'read', status: 'in_progress', title: 'Read' }
  const result = sessionReview([assistant('a', parts)], 'one', 'local')
  assert.equal(result.files[0].name, 'notes.md')
  assert.equal(result.tools[0].status, 'interrupted')
})
