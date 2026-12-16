import assert from 'node:assert/strict'
import test from 'node:test'
import { promptWithQuotes, readPromptQuotes } from '../src/renderer/src/promptQuotes.ts'

test('quoted lines stay distinct from the note and question when sent or read back', () => {
  const text = promptWithQuotes([
    { text: 'One\n\n> nested', note: 'Check the wording.' },
    { text: 'Two', note: '' },
  ], 'What changed?')
  assert.deepEqual(readPromptQuotes(text), {
    quotes: ['One\n\n> nested', 'Two'],
    body: 'Check the wording.\n\nWhat changed?',
  })
})

test('ordinary messages, including a later blockquote, retain the original body', () => {
  assert.deepEqual(readPromptQuotes('Before\n\n> quote\n\nAfter'), {
    quotes: [], body: 'Before\n\n> quote\n\nAfter',
  })
})
