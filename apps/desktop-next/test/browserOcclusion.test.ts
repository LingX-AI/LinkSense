import assert from 'node:assert/strict'
import test from 'node:test'
import { shouldOccludeBrowser } from '../src/renderer/src/browserOcclusion.ts'

const viewport = { x: 600, y: 120, width: 500, height: 600 }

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
