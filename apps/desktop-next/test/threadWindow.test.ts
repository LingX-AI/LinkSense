import assert from 'node:assert/strict'
import test from 'node:test'
import { buildThreadWindow, mapWindow, messageAtHeight, threadPageSize } from '../src/renderer/src/threadWindow.ts'

const history = (count: number) => Array.from({ length: count }, (_, index) => ({
  id: 'm' + index,
  role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
}))

test('empty and short threads have no trigger, long threads retain the latest live message and all turn targets', () => {
  assert.deepEqual(buildThreadWindow([], new Set()), { rows: [], turns: [] })
  const short = buildThreadWindow(history(7), new Set())
  assert.deepEqual(short.rows.map(row => row.index), [0, 1, 2, 3, 4, 5, 6])
  assert.equal(short.rows[0].gap, undefined)
  const count = 100 * threadPageSize + 2
  const { rows, turns } = buildThreadWindow(history(count), new Set())
  assert.equal(rows.length, threadPageSize + 2)
  assert.equal(rows.at(-1)?.index, count - 1)
  assert.equal(rows.at(-1)?.turn, turns.length - 1)
  assert.equal(turns.length, count / 2)
  assert.equal(turns[0], 0)
  assert.equal(turns.at(-1), count - 2)
  assert.equal(rows[0].gap?.remaining, count - rows.length)
})

test('jumping to a remote turn renders just its page, and reaching each gap reveals every message exactly once', () => {
  const messages = history(18 * threadPageSize + 1)
  const ids = new Set(['m4'])
  let view = buildThreadWindow(messages, ids)
  assert.equal(view.rows.length, 2 * threadPageSize + 1)
  assert.equal(view.rows[4].index, 4)
  assert.equal(view.rows[4].turn, 2)
  assert.equal(view.rows.at(-1)?.index, messages.length - 1)
  for (let pass = 0; pass < 18; pass++) {
    const next = view.rows.find(row => row.gap)?.gap
    if (!next) break
    ids.add(next.loadId)
    view = buildThreadWindow(messages, ids)
  }
  assert.deepEqual(view.rows.map(row => row.index), messages.map((_, i) => i))
  assert.equal(view.rows.some(row => row.gap), false)
})

test('previous-page reveal and restore use stable IDs even after a prepend, deletion, or interrupted reply', () => {
  const messages = history(10 * threadPageSize)
  const { rows } = buildThreadWindow(messages, new Set())
  const earlier = buildThreadWindow(messages, new Set([rows[0].gap?.loadId ?? '']))
  assert.equal(earlier.rows.length, 2 * threadPageSize)
  const saved = new Set([messages[earlier.rows[0].index].id, messages[earlier.rows[39].index].id])
  const shifted = [{ id: 'prelude', role: 'assistant' as const }, ...messages]
  const restored = buildThreadWindow(shifted, saved)
  for (const id of saved) assert.ok(restored.rows.some(row => shifted[row.index].id === id))
  const shortened = buildThreadWindow(shifted.slice(0, 3), saved)
  assert.deepEqual(shortened.rows.map(row => row.turn), [-1, 0, 0])
  assert.equal(shortened.rows.at(-1)?.index, 2)
})

test('a long thread locates the reading anchor and minimap probe in logarithmic layout reads', () => {
  let reads = 0
  const measure = (index: number) => { reads += 1; return index * 10 - 520 }
  assert.equal(messageAtHeight(0, 0, measure), -1)
  assert.equal(messageAtHeight(10_000, 0, measure), 52)
  assert.ok(reads <= 15)
  assert.equal(messageAtHeight(10_000, 119, measure), 63)
  assert.equal(messageAtHeight(6, 0, measure), 5)
  assert.equal(messageAtHeight(10, -700, measure), 0)
})

test('map scrolling keeps a bounded set of marks while retaining the keyboard target and active turn', () => {
  assert.deepEqual(mapWindow(3, 0, 0, null), [0, 1, 2])
  assert.deepEqual(mapWindow(0, 0, 0, null), [])
  const marks = mapWindow(10_000, 3_000, 9_500, 140)
  assert.ok(marks.length <= 52)
  for (const index of [0, 140, 3_000, 3_035, 9_500, 9_999]) assert.ok(marks.includes(index))
  assert.deepEqual(mapWindow(3, 4_000, 3_000, 5_000), [0, 1, 2])
})
