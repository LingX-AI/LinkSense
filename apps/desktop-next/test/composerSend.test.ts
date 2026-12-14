import assert from 'node:assert/strict'
import test from 'node:test'

import { composerCanSend } from '../src/renderer/src/useComposer.ts'

const enabled = {
  unavailable: false,
  busy: false,
  submitting: false,
  uploading: false,
  hasContent: true,
}

test('local composer allows eligible input when the current turn can be steered', () => {
  assert.equal(composerCanSend(enabled), true)
})

test('cloud composer cannot send a second turn while busy', () => {
  assert.equal(composerCanSend({ ...enabled, busy: true }), false)
})

test('shared send contract blocks empty, unavailable, uploading and in-flight sends', () => {
  assert.equal(composerCanSend({ ...enabled, hasContent: false }), false)
  assert.equal(composerCanSend({ ...enabled, unavailable: true }), false)
  assert.equal(composerCanSend({ ...enabled, uploading: true }), false)
  assert.equal(composerCanSend({ ...enabled, submitting: true }), false)
})
