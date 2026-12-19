import assert from 'node:assert/strict'
import test from 'node:test'
import { buttonTooltipPosition, shouldOccludeBrowser } from '../src/renderer/src/browserOcclusion.ts'

const viewport = { x: 600, y: 120, width: 500, height: 600 }

test('a button tooltip only shifts left when it would overlap the docked page', () => {
  const anchor = { x: 560, y: 180, width: 28, height: 28 }
  const normal = buttonTooltipPosition(anchor, 160, 32, 1100, null)
  assert.deepEqual(normal, { left: 494, top: 139, side: 'top' })
  assert.deepEqual(buttonTooltipPosition(anchor, 160, 32, 1100, viewport),
    { ...normal, left: 432 })
  const header = { ...anchor, y: 86 }
  assert.deepEqual(buttonTooltipPosition(header, 160, 32, 1100, viewport),
    buttonTooltipPosition(header, 160, 32, 1100, null))
})

test('a full-width page leaves tooltips beside either end of the toolbar without covering the button', () => {
  const page = { x: 0, y: 72, width: 760, height: 488 }
  for (const x of [7, 725]) {
    const anchor = { x, y: 39, width: 28, height: 28 }
    const { left, top } = buttonTooltipPosition(anchor, 180, 48, 760, page)
    assert.ok(left >= 0 && left + 180 <= page.width)
    assert.ok(left + 180 <= x || left >= x + anchor.width)
    assert.ok(top >= 0 && top + 48 <= page.y)
  }
})

test('a modal overlay occludes the browser whenever a browser viewport exists', () => {
  assert.equal(shouldOccludeBrowser(viewport, [{ modal: true, bounds: { x: 20, y: 20, width: 100, height: 80 } }]), true)
  assert.equal(shouldOccludeBrowser(null, [{ modal: true, bounds: { x: 20, y: 20, width: 100, height: 80 } }]), false)
  assert.equal(shouldOccludeBrowser({ ...viewport, width: 0 }, [{ modal: true, bounds: viewport }]), false)
})

test('non-modal overlays occlude the browser only when their visible boxes intersect', () => {
  assert.equal(shouldOccludeBrowser(viewport, [
    { modal: false, bounds: { x: 590, y: 110, width: 20, height: 20 } },
  ]), true)
  assert.equal(shouldOccludeBrowser(viewport, [
    { modal: false, bounds: { x: 599, y: 120, width: 1, height: 600 } },
  ]), false)
  assert.equal(shouldOccludeBrowser(viewport, [
    { modal: false, bounds: { x: 100, y: 100, width: 200, height: 200 } },
  ]), false)
})
