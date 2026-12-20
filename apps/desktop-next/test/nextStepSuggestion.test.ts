import assert from 'node:assert/strict'
import test from 'node:test'
import { messagesThroughCloudTurn, nextStepSuggestionInputSchema } from '../src/shared/next-step-suggestion.ts'

test('next-step suggestion IPC input is bounded and rejects unknown fields', () => {
  const parsed = nextStepSuggestionInputSchema.parse({
    requestId: 'request-1', location: 'local', targetId: 'task-1', turnId: 'message-1', agent: 'codex',
  })
  assert.equal(parsed.location, 'local')
  assert.throws(() => nextStepSuggestionInputSchema.parse({
    requestId: 'request-1', location: 'local', targetId: 'task-1', turnId: 'message-1', secret: 'key',
  }))
  assert.throws(() => nextStepSuggestionInputSchema.parse({
    requestId: 'request-1', location: 'local', targetId: 'task-1', turnId: 'message-1'.repeat(100),
  }))
})

test('cloud suggestion context stops at the completed turn', () => {
  const turns = [{ id: 'first', sequence_no: 1 }, { id: 'second', sequence_no: 2 }]
  const messages = [
    { role: 'user' as const, content_text: 'first input', turn_id: 'first' },
    { role: 'assistant' as const, content_text: 'first reply', turn_id: 'first' },
    { role: 'user' as const, content_text: 'later input', turn_id: 'second' },
  ]
  assert.deepEqual(messagesThroughCloudTurn(messages, turns, 'first').map(message => message.content_text), [
    'first input', 'first reply',
  ])
})
