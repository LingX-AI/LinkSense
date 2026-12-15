import assert from 'node:assert/strict'
import test from 'node:test'
import type { Message, Part } from '../src/shared/protocol.ts'
import { sessionReview } from '../src/renderer/src/sessionReviewData.ts'
import { workspaceMode } from '../src/renderer/src/taskStart.ts'

const assistant = (id: string, parts: Part[], task = 'one'): Message => ({
  id, task_id: task, status: 'done', role: 'assistant', agent: 'codex',
  parts, created_at: '', duration_ms: null, stop_reason: null, usage: null,
})
const output = (path: string, id: string): Part => ({
  type: 'event', kind: 'file.output', data: { schema_version: 1, tool_call_id: id, files: [{ path }] },
})
const edit = (id: string, path: string): Extract<Part, { type: 'tool_call' }> => ({
  type: 'tool_call', id, status: 'completed', title: 'Edit', kind: 'edit',
  content: [{ type: 'diff', path, oldText: 'before', newText: 'after' }],
})

test('the view preference is independent of runtime, location and legacy drafts', () => {
  for (const stored of [null, 'cloud', 'codex', 'local', 'work']) assert.equal(workspaceMode(stored), 'work')
  assert.equal(workspaceMode('code'), 'code')
})

test('review is scoped to this task, pairs exact successful edits and keeps only the latest version', () => {
  const messages = [
    assistant('foreign', [output('private.md', 'x')], 'other'),
    assistant('first', [edit('a', 'a.ts'), output('a.ts', 'a'), output('b.ts', 'b')]),
    assistant('next', [edit('c', 'a.ts'), output('a.ts', 'c')]),
  ]
  const result = sessionReview(messages, 'one', 'local')
  assert.deepEqual(result.files.map(item => item.name), ['a.ts', 'b.ts'])
  assert.deepEqual(result.files[0].change, { path: 'a.ts', before: 'before', after: 'after' })
  assert.equal(result.files[1].change, undefined)
  assert.equal(sessionReview([...messages, assistant('final', [output('a.ts', 'd')])], 'one', 'local').files[0].change, undefined)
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

test('failed, unmatched, raw or invented changes cannot become a review preview', () => {
  const result = sessionReview([assistant('a', [
    { type: 'text', text: 'Wrote private.ts' }, edit('x', 'different.ts'),
    { ...edit('y', 'failed.ts'), status: 'failed' },
    { type: 'event', kind: 'file_change.completed', data: { files: [{ path: 'fake.ts' }] } },
    output('a.ts', 'x'), output('failed.ts', 'y'),
  ])], 'one', 'local')
  assert.equal(result.files.length, 2)
  assert.ok(result.files.every(item => !item.change))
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

test('only a one-to-one structured edit can supply a unified patch', () => {
  const part = { type: 'tool_call', id: 'c', kind: 'edit', status: 'completed', title: 'Change',
    locations: [{ path: 'a.ts' }], content: [{ type: 'content', content: { type: 'text', text: '@@ -1 +1 @@\n-x\n+y' } }] } as const
  const review = sessionReview([assistant('one', [
    { ...part, locations: [...part.locations], content: [...part.content] }, output('a.ts', 'c'),
  ])], 'one', 'local')
  assert.equal(review.files[0].change?.diff, '@@ -1 +1 @@\n-x\n+y')
})

test('a sparse streaming transcript still shows confirmed files and does not replay stale running states', () => {
  const parts: Part[] = []
  parts[2] = output('notes.md', 'file')
  parts[3] = { type: 'tool_call', id: 'pending', kind: 'read', status: 'in_progress', title: 'Read' }
  const result = sessionReview([assistant('a', parts)], 'one', 'local')
  assert.equal(result.files[0].name, 'notes.md')
  assert.equal(result.tools[0].status, 'interrupted')
})
