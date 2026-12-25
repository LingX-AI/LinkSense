import assert from 'node:assert/strict'
import test from 'node:test'
import type { Message } from '../src/shared/protocol.ts'
import { changeGroups, changeStats, messageFileEdits, reviewDiffRows, visibleReviewDiffHunks } from '../src/renderer/src/fileChanges.ts'

const message = (...edits: unknown[][]): Message => ({
  id: 'reply', task_id: 'task', role: 'assistant', agent: 'codex', status: 'done', created_at: '',
  parts: edits.map((files, index) => ({
    type: 'event', kind: 'file.change', data: { schema_version: 1, tool_call_id: String(index), files },
  })),
})

test('review shows line counts, context and both line numbers from a unified patch', () => {
  const [edit] = messageFileEdits(message([{
    path: 'src/app.ts', operation: 'update',
    diff: '@@ -8,3 +8,4 @@\n same\n---value\n+++value\n+extra\n same again\n',
  }]))
  const diff = edit.diff
  assert.ok(diff)
  assert.deepEqual({ added: diff.added, removed: diff.removed }, { added: 2, removed: 1 })
  assert.deepEqual(reviewDiffRows(diff.hunks[0], 10), [
    { kind: 'context', before: 8, after: 8, text: 'same' },
    { kind: 'delete', before: 9, after: null, text: '--value' },
    { kind: 'add', before: null, after: 9, text: '++value' },
    { kind: 'add', before: null, after: 10, text: 'extra' },
    { kind: 'context', before: 10, after: 11, text: 'same again' },
  ])
})

test('new and deleted files count literal text, including CRLF and an unterminated final line', () => {
  const edits = messageFileEdits(message([
    { path: 'new.txt', operation: 'add', after: '+literal\r\nline two' },
    { path: 'gone.txt', operation: 'delete', before: 'first\n\n' },
  ]))
  assert.deepEqual(changeStats(changeGroups(edits)), { added: 2, removed: 2, known: true, partial: false })
  const diff = edits[0].diff
  assert.ok(diff)
  assert.deepEqual(reviewDiffRows(diff.hunks[0], 2).map(row => row.text), ['+literal', 'line two'])
  assert.equal(reviewDiffRows(diff.hunks[0], 10).at(-1)?.kind, 'note')
})

test('structured Claude hunks retain their file offsets and a rename retains its earlier edits', () => {
  const edits = messageFileEdits(message(
    [{ path: 'one.ts', operation: 'update', hunks: [
      { oldStart: 10, oldLines: 1, newStart: 10, newLines: 2, lines: ['-old', '+first', '+second'] },
    ] }],
    [{ path: 'two.ts', previousPath: 'one.ts', operation: 'rename', diff: '' }],
  ))
  const [file] = changeGroups(edits)
  assert.equal(file.path, 'two.ts')
  assert.equal(file.edits.length, 2)
  assert.equal(file.edits[0].diff?.hunks[0].oldStart, 10)
  assert.deepEqual(changeStats([file]), { added: 2, removed: 1, known: true, partial: false })
})

test('invalid or missing patches and metadata-only cloud changes cannot produce line statistics', () => {
  const reply = message([
    { path: 'invalid.ts', operation: 'update', diff: '@@ -2,5 +2,5 @@\n-old\n+new' },
    { path: 'cloud.ts', operation: 'update' },
    { path: 'binary', operation: 'add', after: 'data\0' },
    { path: 'bad-hunk', operation: 'update', hunks: [
      { oldStart: 4, oldLines: 1, newStart: 4, newLines: 2, lines: ['-old', '+short'] },
    ] },
    { path: 'huge.ts', operation: 'update', diff: 'x'.repeat(512 * 1024 + 1) },
    { path: 'invalid\0path', operation: 'add', after: 'text' },
  ])
  const edits = messageFileEdits(reply)
  assert.equal(edits.length, 5)
  assert.ok(edits.every(edit => edit.diff === null))
  assert.deepEqual(changeStats(changeGroups(edits)), { added: 0, removed: 0, known: false, partial: true })
  assert.equal(messageFileEdits({ ...reply }).at(0), edits[0])
})

test('bounded diff rendering shares its row limit across every hunk and resumes when raised', () => {
  const [edit] = messageFileEdits(message([{
    path: 'src/multi.ts', operation: 'update', hunks: [
      { oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' one', '-two', '+TWO'] },
      { oldStart: 20, oldLines: 1, newStart: 20, newLines: 1, lines: ['-old', '+new'] },
    ],
  }]))
  const diff = edit.diff
  assert.ok(diff)
  assert.deepEqual(visibleReviewDiffHunks(diff.hunks, 2).map(part => part.rows.length), [2])
  const complete = visibleReviewDiffHunks(diff.hunks, 5)
  assert.deepEqual(complete.map(part => part.rows.length), [3, 2])
  assert.equal(complete[1].rows[1].text, 'new')
  assert.deepEqual(visibleReviewDiffHunks(diff.hunks, 0), [])
})

test('historical sensitive files retain their metadata without a diff and larger UTF-8 previews are omitted', () => {
  const reply = message([
    { path: 'workspace\\.ENV.Local', operation: 'update', before: 'old', after: 'new' },
    { path: 'configuration.txt', previousPath: 'certs/private.pem', operation: 'rename',
      diff: '@@ -1 +1 @@\n-old\n+new\n' },
    { path: 'large.txt', operation: 'update', before: '界'.repeat(100 * 1024), after: '天'.repeat(100 * 1024) },
  ])
  assert.deepEqual(messageFileEdits(reply), [
    { path: 'workspace\\.ENV.Local', previousPath: undefined, operation: 'update', diff: null },
    { path: 'configuration.txt', previousPath: 'certs/private.pem', operation: 'rename', diff: null },
    { path: 'large.txt', previousPath: undefined, operation: 'update', diff: null },
  ])
})

test('the same recorded tool result does not inflate file or line counts after replay', () => {
  const reply = message([{ path: 'new.txt', operation: 'add', after: 'new\n' }])
  reply.parts.push(reply.parts[0])
  const [file] = changeGroups(messageFileEdits(reply))
  assert.equal(file.edits.length, 1)
  assert.equal(changeStats([file]).added, 1)
})
