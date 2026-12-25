import assert from 'node:assert/strict'
import test from 'node:test'
import type { ChangedFile, RecordedEdit } from '../src/renderer/src/fileChanges.ts'
import {
  adjacentPath,
  nextUnreviewedPath,
  readReviewedFiles,
  reviewFileId,
  setFileReviewed,
} from '../src/renderer/src/reviewProgress.ts'
import type { ReviewStorage } from '../src/renderer/src/reviewProgress.ts'

function edit(path: string, line: string): RecordedEdit {
  return {
    path,
    operation: 'update',
    diff: {
      added: 1,
      removed: 0,
      hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: [' same', `+${line}`] }],
    },
  }
}

function changed(path: string, lines: readonly string[] = ['current']): ChangedFile {
  const edits = lines.map(line => edit(path, line))
  return { path, latest: edits[edits.length - 1], edits }
}

function memoryStorage(): ReviewStorage & { values: Map<string, string> } {
  const values = new Map<string, string>()
  return {
    values,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value) },
  }
}

test('review file ids are stable for the same edit and change with new content or another edit', () => {
  assert.equal(reviewFileId(changed('src/a.ts', ['one'])), reviewFileId(changed('src/a.ts', ['one'])))
  assert.notEqual(reviewFileId(changed('src/a.ts', ['one'])), reviewFileId(changed('src/a.ts', ['two'])))
  assert.notEqual(reviewFileId(changed('src/a.ts', ['one'])), reviewFileId(changed('src/a.ts', ['one', 'one'])))
  assert.notEqual(reviewFileId(changed('src/a.ts', ['one'])), reviewFileId(changed('src/b.ts', ['one'])))
})

test('reviewed files persist per scope and tolerate corrupt or unavailable storage', () => {
  const storage = memoryStorage()
  setFileReviewed(storage, 'local:task-1', 'a', true)
  setFileReviewed(storage, 'local:task-1', 'b', true)
  assert.deepEqual(readReviewedFiles(storage, 'local:task-1'), new Set(['a', 'b']))
  assert.deepEqual(readReviewedFiles(storage, 'local:task-2'), new Set())

  storage.setItem('linksense:change-review:corrupt', 'not json')
  assert.deepEqual(readReviewedFiles(storage, 'corrupt'), new Set())
  storage.setItem('linksense:change-review:object', '{"a":1}')
  assert.deepEqual(readReviewedFiles(storage, 'object'), new Set())
  storage.setItem('linksense:change-review:mixed', '["a", 2, null]')
  assert.deepEqual(readReviewedFiles(storage, 'mixed'), new Set(['a']))

  const unavailable: ReviewStorage = {
    getItem: () => { throw new Error('storage disabled') },
    setItem: () => { throw new Error('storage disabled') },
  }
  assert.deepEqual(readReviewedFiles(unavailable, 'any'), new Set())
  assert.deepEqual(setFileReviewed(unavailable, 'any', 'a', true), new Set(['a']))
})

test('marking a file reviewed advances to the next unreviewed file and wraps', () => {
  const files = [changed('a.ts'), changed('b.ts'), changed('c.ts')]
  const ids = new Map(files.map(file => [file.path, reviewFileId(file)]))
  const id = (path: string) => ids.get(path) as string

  assert.equal(nextUnreviewedPath(files, ids, 'a.ts', new Set([id('a.ts')])), 'b.ts')
  assert.equal(nextUnreviewedPath(files, ids, 'b.ts', new Set([id('a.ts'), id('b.ts')])), 'c.ts')
  assert.equal(nextUnreviewedPath(files, ids, 'c.ts', new Set([id('c.ts')])), 'a.ts')
  assert.equal(
    nextUnreviewedPath(files, ids, 'b.ts', new Set([id('a.ts'), id('b.ts'), id('c.ts')])),
    null,
  )
  assert.equal(nextUnreviewedPath([files[0]], ids, 'a.ts', new Set([id('a.ts')])), null)
})

test('file navigation moves to adjacent files and wraps around', () => {
  const files = [changed('a.ts'), changed('b.ts'), changed('c.ts')]
  assert.equal(adjacentPath(files, 'a.ts', 1), 'b.ts')
  assert.equal(adjacentPath(files, 'a.ts', -1), 'c.ts')
  assert.equal(adjacentPath(files, 'c.ts', 1), 'a.ts')
  assert.equal(adjacentPath(files, 'missing.ts', 1), null)
  assert.equal(adjacentPath([files[0]], 'a.ts', 1), null)
})

test('single-message and full-session updates preserve one another and unmark only the selected revision', () => {
  const storage = memoryStorage()
  const scope = 'local:shared'
  const a = reviewFileId(changed('a.ts'))
  const b = reviewFileId(changed('b.ts'))
  setFileReviewed(storage, scope, a, true)
  setFileReviewed(storage, scope, b, true)
  assert.deepEqual(readReviewedFiles(storage, scope), new Set([a, b]))
  setFileReviewed(storage, scope, a, false)
  assert.deepEqual(readReviewedFiles(storage, scope), new Set([b]))
  assert.deepEqual(readReviewedFiles(storage, 'local:other'), new Set())
})

test('review marks stay in memory when session storage is full', () => {
  const full = { getItem: () => null, setItem: () => { throw new Error('quota exceeded') } }
  assert.deepEqual(setFileReviewed(full, 'local:t', 'b', true, new Set(['a'])), new Set(['a', 'b']))
})
