import assert from 'node:assert/strict'
import test from 'node:test'
import { draftQuotesSchema, promptWithQuotes, readPromptQuotes } from '../src/renderer/src/promptQuotes.ts'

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

test('saved quote drafts remain valid with or without a source anchor', () => {
  const id = '00000000-0000-4000-8000-000000000001'
  assert.deepEqual(draftQuotesSchema.parse([{ id, text: 'Quoted text', note: 'Note' }]), [
    { id, text: 'Quoted text', note: 'Note' },
  ])
  assert.deepEqual(draftQuotesSchema.parse([{
    id,
    text: 'Quoted text',
    note: '',
    source: { messageId: 'message-1', startContent: 'part-0', startOffset: 2, endContent: 'part-0', endOffset: 8 },
  }]), [{
    id,
    text: 'Quoted text',
    note: '',
    source: { messageId: 'message-1', startContent: 'part-0', startOffset: 2, endContent: 'part-0', endOffset: 8 },
  }])
})
