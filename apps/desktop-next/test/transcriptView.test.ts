import assert from 'node:assert/strict'
import test from 'node:test'
import {
  TRANSCRIPT_VIEW_KEY,
  isTranscriptViewMode,
  nextTranscriptView,
  readTranscriptView,
  writeTranscriptView,
  isTranscriptCycleShortcut,
} from '../src/renderer/src/transcriptView.ts'

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value) },
  }
}

test('transcript view defaults to normal and validates persisted values', () => {
  assert.equal(readTranscriptView(memoryStorage()), 'normal')
  assert.equal(readTranscriptView(memoryStorage({ [TRANSCRIPT_VIEW_KEY]: 'nonsense' })), 'normal')
  assert.equal(readTranscriptView(memoryStorage({ [TRANSCRIPT_VIEW_KEY]: 'thinking' })), 'thinking')
  assert.equal(readTranscriptView(memoryStorage({ [TRANSCRIPT_VIEW_KEY]: 'verbose' })), 'verbose')
  assert.equal(isTranscriptViewMode('normal'), true)
  assert.equal(isTranscriptViewMode('other'), false)
})

test('writeTranscriptView persists valid modes and tolerates storage failures', () => {
  const storage = memoryStorage()
  writeTranscriptView('verbose', storage)
  assert.equal(storage.getItem(TRANSCRIPT_VIEW_KEY), 'verbose')
  assert.equal(readTranscriptView(storage), 'verbose')
  assert.doesNotThrow(() => writeTranscriptView('normal', { setItem() { throw new Error('quota') } }))
  assert.equal(readTranscriptView({ getItem() { throw new Error('denied') } }), 'normal')
})

test('nextTranscriptView cycles normal -> thinking -> verbose -> normal', () => {
  assert.equal(nextTranscriptView('normal'), 'thinking')
  assert.equal(nextTranscriptView('thinking'), 'verbose')
  assert.equal(nextTranscriptView('verbose'), 'normal')
})

test('Ctrl+O cycle matcher rejects chords, IME composition, and repeats of prevented events', () => {
  const base = { key: 'o', keyCode: 79, isComposing: false, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false }
  assert.equal(isTranscriptCycleShortcut(base), true)
  assert.equal(isTranscriptCycleShortcut({ ...base, key: 'O' }), true)
  assert.equal(isTranscriptCycleShortcut({ ...base, metaKey: true }), false)
  assert.equal(isTranscriptCycleShortcut({ ...base, altKey: true }), false)
  assert.equal(isTranscriptCycleShortcut({ ...base, shiftKey: true }), false)
  assert.equal(isTranscriptCycleShortcut({ ...base, isComposing: true }), false)
  assert.equal(isTranscriptCycleShortcut({ ...base, keyCode: 229 }), false)
  assert.equal(isTranscriptCycleShortcut({ ...base, defaultPrevented: true }), false)
  assert.equal(isTranscriptCycleShortcut({ ...base, key: 'p' }), false)
})
