import assert from 'node:assert/strict'
import test from 'node:test'
import { browserViewPlacement, type BrowserViewPlacementInput } from '../src/shared/browserViewPlacement.ts'

const base: BrowserViewPlacementInput = {
  selected: true, visible: false, occluded: false, hasView: true, hasError: false,
  bounds: null, lastBounds: { x: 24, y: 80, width: 720, height: 480 }, width: 1400, height: 900, zoom: 1,
}

test('collapsed browser keeps the active page attached but hidden for background automation', () => {
  assert.deepEqual(browserViewPlacement(base), {
    attached: true,
    visible: false,
    bounds: { x: 24, y: 80, width: 720, height: 480 },
  })
})

test('unselected and occluded browsers never show their view while staying available in the background', () => {
  for (const input of [
    { ...base, selected: false, visible: true, bounds: { x: 0, y: 0, width: 800, height: 600 } },
    { ...base, selected: true, visible: true, occluded: true, bounds: { x: 0, y: 0, width: 800, height: 600 } },
  ]) {
    const placement = browserViewPlacement(input)
    assert.equal(placement.attached, true)
    assert.equal(placement.visible, false)
  }
})

test('only a selected, visible and unobstructed panel reveals and positions the native view', () => {
  assert.deepEqual(browserViewPlacement({
    ...base, visible: true, bounds: { x: 100, y: 50, width: 600, height: 500 }, width: 1000, height: 800, zoom: 1,
  }), { attached: true, visible: true, bounds: { x: 100, y: 50, width: 600, height: 500 } })
  assert.deepEqual(browserViewPlacement({
    ...base, visible: true, bounds: { x: 100, y: 50, width: 600, height: 500 }, width: 1000, height: 800, zoom: 1.5,
  }), { attached: true, visible: true, bounds: { x: 150, y: 75, width: 850, height: 725 } })
})

test('missing or failed views detach, and a never-shown browser uses bounded background dimensions', () => {
  assert.deepEqual(browserViewPlacement({ ...base, hasView: false }), { attached: false, visible: false, bounds: null })
  assert.deepEqual(browserViewPlacement({ ...base, hasError: true }), { attached: false, visible: false, bounds: null })
  assert.deepEqual(browserViewPlacement({
    ...base, visible: true, bounds: null, lastBounds: null, width: 1600, height: 1200, zoom: 1,
  }), { attached: true, visible: false, bounds: { x: 0, y: 0, width: 1280, height: 900 } })
  assert.deepEqual(browserViewPlacement({
    ...base, lastBounds: null, width: 0, height: 0, zoom: 1,
  }), { attached: true, visible: false, bounds: { x: 0, y: 0, width: 1, height: 1 } })
})