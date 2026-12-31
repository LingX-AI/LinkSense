import assert from 'node:assert/strict'
import test from 'node:test'
import { previewTabKey, tabRevealOffset, tabWheelOffset } from '../src/renderer/src/previewNavigation.ts'

test('manual cloud tab navigation moves focus without starting a new preview request', () => {
  assert.deepEqual(previewTabKey('ArrowRight', 1, 3, true), { type: 'focus', index: 2 })
  assert.deepEqual(previewTabKey('ArrowLeft', 0, 3, true), { type: 'focus', index: 2 })
  assert.deepEqual(previewTabKey('Home', 1, 3, true), { type: 'focus', index: 0 })
  assert.equal(previewTabKey('Enter', 1, 3, true), null)
})

test('local navigation wraps and deletion respects focus boundaries', () => {
  assert.deepEqual(previewTabKey('ArrowRight', 2, 3, false), { type: 'select', index: 0 })
  assert.deepEqual(previewTabKey('End', 1, 3, false), { type: 'select', index: 2 })
  assert.deepEqual(previewTabKey('Delete', 1, 3, false), { type: 'close', index: 1 })
  assert.deepEqual(previewTabKey('Delete', 0, 1, true), { type: 'close', index: 0 })
  assert.equal(previewTabKey('Delete', -1, 3, true), null)
  assert.equal(previewTabKey('ArrowRight', 0, 0, false), null)
})

test('overflowing tabs accept vertical mouse wheels without intercepting horizontal scrolling or zoom', () => {
  const wheel = { ctrlKey: false, deltaX: 0, deltaY: 40, deltaMode: 0 }
  assert.equal(tabWheelOffset(wheel, 300), 40)
  assert.equal(tabWheelOffset({ ...wheel, deltaY: -2, deltaMode: 1 }, 300), -32)
  assert.equal(tabWheelOffset({ ...wheel, deltaY: 1, deltaMode: 2 }, 300), 300)
  assert.equal(tabWheelOffset({ ...wheel, deltaX: 8 }, 300), 0)
  assert.equal(tabWheelOffset({ ...wheel, ctrlKey: true }, 300), 0)
})

test('revealing the complete selected tab must not move a different close button under the pointer', () => {
  const strip = { left: 0, right: 200 }
  const active = { left: 168, right: 316 }
  assert.equal(tabRevealOffset(strip, active, true), 0)
  assert.equal(tabRevealOffset(strip, active, false), 124)
  assert.equal(tabRevealOffset(strip, { left: -60, right: 88 }, false), -68)
  assert.equal(tabRevealOffset(strip, { left: 8, right: 192 }, false), 0)
})
