import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeDrafts, type AttachmentDraft } from '../src/renderer/src/attachmentDrafts.ts'
import { composerGuideShortcut, composerShortcut } from '../src/renderer/src/useComposer.ts'

test('screenshots sharing length and PNG header remain distinct and an exact repeat is skipped', () => {
  const first: AttachmentDraft = {
    id: 'a', name: 'one.png', type: 'image', mime_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEa',
  }
  const second = { ...first, id: 'b', name: 'two.png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEb' }
  const merged = mergeDrafts([first], [second, { ...first, id: 'c', name: 'copy.png' }])
  assert.deepEqual(merged.drafts.map(file => file.id), ['a', 'b'])
  assert.deepEqual(merged.duplicateNames, ['copy.png'])
})

test('IME confirmation, held Enter and composing Escape do not submit, select or interrupt', () => {
  const event = { key: 'Enter', keyCode: 13, isComposing: false, defaultPrevented: false, repeat: false,
    metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }
  for (const change of [
    { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true },
    { repeat: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true },
    { isComposing: true, key: 'Escape' }, { repeat: true, key: 'Escape' },
    { keyCode: 229, key: 'ArrowDown' },
  ]) assert.equal(composerShortcut({ ...event, ...change }), null)
  assert.equal(composerShortcut(event), 'Enter')
  assert.equal(composerShortcut({ ...event, key: 'ArrowDown', repeat: true }), 'ArrowDown')
  assert.equal(composerShortcut({ ...event, key: 'Escape' }), 'Escape')
  assert.equal(composerGuideShortcut(event), false)
  const steer = { ...event, ctrlKey: true }
  assert.equal(composerGuideShortcut(steer), true)
  assert.equal(composerGuideShortcut({ ...steer, isComposing: true }), false)
  assert.equal(composerGuideShortcut({ ...steer, repeat: true }), false)
})
