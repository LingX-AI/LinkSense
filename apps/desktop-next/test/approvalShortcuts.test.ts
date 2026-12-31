import assert from 'node:assert/strict'
import test from 'node:test'
import { approvalSubmitShortcut } from '../src/renderer/src/approvalShortcuts.ts'

test('approval cards submit on plain Enter only', () => {
  const enter = {
    key: 'Enter', keyCode: 13, isComposing: false, defaultPrevented: false, repeat: false,
    metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
  }
  assert.equal(approvalSubmitShortcut(enter), true)
  for (const change of [
    { key: 'Escape' },
    { keyCode: 229 },
    { isComposing: true },
    { defaultPrevented: true },
    { repeat: true },
    { altKey: true },
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true },
  ]) assert.equal(approvalSubmitShortcut({ ...enter, ...change }), false)
})
