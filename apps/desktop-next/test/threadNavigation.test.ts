import assert from 'node:assert/strict'
import test from 'node:test'
import { adjacentUserMessageIndex } from '../src/renderer/src/threadNavigation.ts'

const messages = [
  { role: 'user' as const },
  { role: 'assistant' as const },
  { role: 'user' as const },
  { role: 'assistant' as const },
  { role: 'assistant' as const },
  { role: 'user' as const },
  { role: 'assistant' as const },
]

test('adjacent user navigation moves between user turns in both directions', () => {
  assert.equal(adjacentUserMessageIndex(messages, 0, 1), 2)
  assert.equal(adjacentUserMessageIndex(messages, 2, 1), 5)
  assert.equal(adjacentUserMessageIndex(messages, 5, 1), null)
  assert.equal(adjacentUserMessageIndex(messages, 6, -1), 5)
  assert.equal(adjacentUserMessageIndex(messages, 5, -1), 2)
  assert.equal(adjacentUserMessageIndex(messages, 2, -1), 0)
  assert.equal(adjacentUserMessageIndex(messages, 0, -1), null)
})

test('adjacent user navigation skips assistant-only gaps and handles empty transcripts', () => {
  assert.equal(adjacentUserMessageIndex(messages, 1, 1), 2)
  assert.equal(adjacentUserMessageIndex(messages, 4, -1), 2)
  assert.equal(adjacentUserMessageIndex([], 0, 1), null)
  assert.equal(adjacentUserMessageIndex([], 0, -1), null)
})
