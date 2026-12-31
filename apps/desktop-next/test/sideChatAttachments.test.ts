import assert from 'node:assert/strict'
import test from 'node:test'
import { sideChatPromptBlocks } from '../src/main/local-side-chat.ts'
import { sideChatRequestSchema } from '../src/shared/side-chat.ts'

const request = {
  location: 'local' as const,
  requestId: '00000000-0000-4000-8000-000000000001',
  taskId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  source: { messageId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', text: 'Selected answer' },
  agent: 'codex' as const,
  question: '',
  history: [],
}

test('side chat accepts an attachment-only request and rejects an empty one', () => {
  assert.equal(sideChatRequestSchema.safeParse({
    ...request,
    attachments: [{ type: 'image', name: 'screen.png', mime_type: 'image/png', data: 'QUJD' }],
  }).success, true)
  assert.equal(sideChatRequestSchema.safeParse({ ...request, attachments: [] }).success, false)
})

test('local side chat sends images and files as runtime prompt blocks', () => {
  assert.deepEqual(sideChatPromptBlocks('Inspect these', [
    { type: 'image', name: 'screen.png', mime_type: 'image/png', data: 'QUJD' },
    { type: 'file', name: 'notes.md', path: '/tmp/notes.md' },
  ]), [
    { type: 'text', text: 'Inspect these' },
    { type: 'image', mimeType: 'image/png', data: 'QUJD' },
    { type: 'resource_link', name: 'notes.md', uri: 'file:///tmp/notes.md' },
  ])
})

test('file selection offsets are limited to real ranges in a local side question', () => {
  const local = { ...request, question: ' @a.txt ', mentions: [{ from: 1, to: 7 }] }
  assert.deepEqual(sideChatRequestSchema.parse(local).question, local.question)
  for (const mentions of [[{ from: 1, to: 20 }], [{ from: 2, to: 6 }], Array(21).fill({ from: 1, to: 7 })]) {
    assert.equal(sideChatRequestSchema.safeParse({ ...local, mentions }).success, false)
  }
  const cloud = { location: 'cloud', accountScope: 'scope', question: local.question,
    requestId: request.requestId, taskId: request.requestId, source: { messageId: request.requestId, text: 'text' } }
  assert.equal(sideChatRequestSchema.safeParse(cloud).success, true)
  assert.equal(sideChatRequestSchema.safeParse({ ...cloud, mentions: local.mentions }).success, false)
})
