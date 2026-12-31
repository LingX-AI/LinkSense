import assert from 'node:assert/strict'
import test from 'node:test'
import { EditorState } from '@codemirror/state'
import { history, redo, undo } from '@codemirror/commands'
import {
  completeMention, findMentionTrigger, mentionSpans, setMentionSpans, validMentions,
} from '../src/renderer/src/ComposerMentionPresentation.ts'

test('opens file mentions only at a word boundary and keeps surrounding text', () => {
  assert.deepEqual(findMentionTrigger('@qq.com', 7, 7), { start: 0, end: 7, query: 'qq.com' })
  assert.deepEqual(findMentionTrigger('Review @src/app', 15, 15), { start: 7, end: 15, query: 'src/app' })
  assert.equal(findMentionTrigger('user@example.com', 16, 16), null)
  assert.equal(findMentionTrigger('@src/app', 3, 8), null)
  assert.deepEqual(completeMention('Review @src/app now', { start: 7, end: 15, query: 'src/app' }, {
    name: 'index.ts', path: 'src/index.ts', directory: false,
  }), { text: 'Review @src/index.ts now', caret: 21 })
})

test('a folder path stays editable while browsing, including spaces, without swallowing nearby text', () => {
  const query = 'design preview/图片 assets/lo'
  const text = 'Review @' + query
  assert.deepEqual(findMentionTrigger(text + ' later', text.length, text.length), { start: 7, end: text.length, query })
  assert.equal(findMentionTrigger('@src/ done', 10, 10), null)
  assert.equal(findMentionTrigger('ask @me /', 9, 9), null)
  assert.equal(findMentionTrigger('@src/@scope/', 12, 12)?.query, 'src/@scope/')
  assert.deepEqual(findMentionTrigger('@src/ @ui/', 10, 10), { start: 6, end: 10, query: 'ui/' })
})

test('completing folders and files leaves a space outside each reference', () => {
  const folder = completeMention('@mi', { start: 0, end: 3, query: 'mi' }, {
    name: 'misc', path: 'misc', directory: true,
  })
  assert.deepEqual(folder, { text: '@misc/ ', caret: 7 })
  const file = completeMention(folder.text + '@tx', { start: 7, end: 10, query: 'tx' }, {
    name: '小波爱小琦-完整版.txt', path: 'temp/小波爱小琦-完整版.txt', directory: false,
  })
  const text = '@misc/ @temp/小波爱小琦-完整版.txt '
  assert.deepEqual(file, { text, caret: text.length })
})

test('two picked references move with edits and deleting one is reversible without touching plain text', () => {
  const doc = '@misc/ @src/a b.ts end'
  const spans = [{ from: 0, to: 6 }, { from: 7, to: 18 }]
  let state = EditorState.create({ doc, extensions: [mentionSpans, history()] })
  const dispatch = (transaction: ReturnType<EditorState['update']>) => { state = transaction.state }
  dispatch(state.update({ effects: setMentionSpans.of(spans) }))
  dispatch(state.update({ changes: { from: 0, insert: '📝' } }))
  assert.deepEqual(state.field(mentionSpans), [{ from: 2, to: 8 }, { from: 9, to: 20 }])
  dispatch(state.update({ changes: { from: 9, to: 20 } }))
  assert.deepEqual(state.field(mentionSpans), [{ from: 2, to: 8 }])
  assert.equal(state.doc.toString(), '📝@misc/  end')
  assert.ok(undo({ state, dispatch }))
  assert.equal(state.doc.toString(), '📝' + doc)
  assert.deepEqual(state.field(mentionSpans), [{ from: 2, to: 8 }, { from: 9, to: 20 }])
  assert.ok(redo({ state, dispatch }))
  assert.deepEqual(state.field(mentionSpans), [{ from: 2, to: 8 }])
})

test('restoring a draft ignores invalid, out-of-bounds or overlapping spans without changing ordinary text', () => {
  assert.deepEqual(validMentions('@src/test.ts hi @plain', [
    { from: 0, to: 12 }, { from: 0, to: 15 }, { from: 13, to: 15 }, { from: 16, to: 99 },
  ]), [{ from: 0, to: 12 }])
  assert.deepEqual(validMentions('@plain', []), [])
})

test('typing or pasting a replacement path of the same length removes authorization to attach it', () => {
  const doc = 'Read @a.md @b.md'
  const state = EditorState.create({ doc, extensions: [
    mentionSpans.init(() => [{ from: 5, to: 10 }, { from: 11, to: 16 }]),
  ] })
  for (const change of [{ from: 5, to: 10, insert: '@c.md' }, { from: 6, to: 7, insert: 'c' }]) {
    const update = state.update({ changes: change })
    assert.equal(update.newDoc.toString(), 'Read @c.md @b.md')
    assert.deepEqual(update.state.field(mentionSpans), [{ from: 11, to: 16 }])
  }
})
