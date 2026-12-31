import assert from 'node:assert/strict'
import test from 'node:test'
import { blocksApprovalPointerClick } from '../src/renderer/src/usePointerArmed.ts'

test('approval cards ignore pointer clicks during the arming window but allow keyboard activation', () => {
  assert.equal(blocksApprovalPointerClick(false, 1), true)
  assert.equal(blocksApprovalPointerClick(false, 0), false)
  assert.equal(blocksApprovalPointerClick(true, 1), false)
  assert.equal(blocksApprovalPointerClick(true, 0), false)
})
