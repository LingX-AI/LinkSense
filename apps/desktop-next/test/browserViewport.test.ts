import assert from 'node:assert/strict'
import test from 'node:test'
import { browserViewportCommands } from '../src/renderer/src/browserViewport.ts'

const bounds = { x: 665, y: 156, width: 535, height: 644 }
const initial = { bounds, occluded: false }

test('reactivating a browser reasserts its position and visibility even when the previous panel was hidden', () => {
  assert.deepEqual(browserViewportCommands(null, initial), [
    { type: 'bounds', bounds },
    { type: 'occlude', occluded: false },
  ])
  assert.deepEqual(browserViewportCommands(null, { bounds, occluded: true }), [
    { type: 'occlude', occluded: true },
    { type: 'bounds', bounds },
  ])
})

test('a fixed-size browser follows horizontal and vertical moves without resending an unchanged layout', () => {
  for (const moved of [{ ...bounds, x: 785 }, { ...bounds, y: 192 }]) {
    const next = { bounds: moved, occluded: false }
    assert.deepEqual(browserViewportCommands(initial, next), [{ type: 'bounds', bounds: moved }])
    assert.deepEqual(browserViewportCommands(next, { ...next, bounds: { ...moved } }), [])
  }
})

test('a browser moving under an overlay is hidden first and only revealed after positioning', () => {
  const covered = { bounds: { ...bounds, x: 520 }, occluded: true }
  assert.deepEqual(browserViewportCommands(initial, covered), [
    { type: 'occlude', occluded: true },
    { type: 'bounds', bounds: covered.bounds },
  ])
  assert.deepEqual(browserViewportCommands(covered, initial), [
    { type: 'bounds', bounds },
    { type: 'occlude', occluded: false },
  ])
})
