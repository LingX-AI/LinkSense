import assert from 'node:assert/strict'
import test from 'node:test'
import type { Message, Part } from '../src/shared/protocol.ts'
import { readMessageOutput } from '../src/renderer/src/messageOutput.ts'

function reply(agent: Message['agent'], parts: Part[], usage?: unknown): Message {
  return { id: 'reply', task_id: 'task', role: 'assistant', agent, status: 'streaming', created_at: '', parts, usage }
}

const event = (kind: string, data: unknown): Part => ({ type: 'event', kind, data })
const codexUsage = (turnId: string, total: number, last: number) =>
  event('usage.updated', {
    threadId: 'native-thread', turnId,
    tokenUsage: { total: { outputTokens: total }, last: { outputTokens: last } },
  })

test('the first streamed text reports received characters until actual output tokens arrive', () => {
  const message = reply('codex', [])
  assert.equal(readMessageOutput(message), null)
  message.parts.push({ type: 'text', text: '你好🚀' }, { type: 'thought', text: 'Internal reasoning' })
  assert.deepEqual(readMessageOutput(message), { kind: 'characters', count: 3 })
  message.parts.push(event('model.output.tokens', { outputTokens: 7 }))
  assert.deepEqual(readMessageOutput(message), { kind: 'tokens', count: 7n })
})

test('a persisted Codex reply excludes the earlier thread and repeated usage snapshots', () => {
  const parts = [codexUsage('turn', 125, 25), codexUsage('turn', 125, 25), codexUsage('turn', 165, 40),
    codexUsage('turn', 125, 25), codexUsage('other-turn', 500, 335)]
  const message = reply('codex', parts)
  assert.deepEqual(readMessageOutput(message), { kind: 'tokens', count: 65n })
  parts.push(event('model.output.tokens', { outputTokens: 70 }))
  assert.deepEqual(readMessageOutput(message), { kind: 'tokens', count: 70n })
})

test('Claude uses the latest live count and settles to the provider total for that reply', () => {
  const parts = [event('model.output.tokens', { outputTokens: 12 }), event('model.output.tokens', { outputTokens: 40 })]
  const message = reply('claude', parts)
  assert.deepEqual(readMessageOutput(message), { kind: 'tokens', count: 40n })
  parts.push(event('usage.updated', { usage: { output_tokens: 53 }, modelUsage: { sonnet: { outputTokens: 2000 } } }))
  assert.deepEqual(readMessageOutput({ ...message, status: 'done' }), { kind: 'tokens', count: 53n })
})

test('a native thinking estimate appears only during its thinking block', () => {
  const message = reply('claude', [event('model.thinking.tokens', { estimatedTokens: 123 })])
  assert.deepEqual(readMessageOutput(message), { kind: 'thinking', count: 123 })
  assert.equal(readMessageOutput({ ...message, status: 'cancelled' }), null)
  message.parts.push({ type: 'text', text: 'Answer' })
  assert.deepEqual(readMessageOutput(message), { kind: 'characters', count: 6 })
  message.parts.push(event('model.output.tokens', { outputTokens: 134 }))
  assert.deepEqual(readMessageOutput(message), { kind: 'tokens', count: 134n })
})

test('ACP output and settled cloud measurements never use the context size as a token count', () => {
  const parts = [event('usage_update', { used: 6000, size: 100000 }), { type: 'text', text: 'Hi' } satisfies Part]
  assert.deepEqual(readMessageOutput(reply('dsh', parts)), { kind: 'characters', count: 2 })
  assert.deepEqual(readMessageOutput(reply('pi', parts, { outputTokens: 16 })), { kind: 'tokens', count: 16n })
  assert.deepEqual(readMessageOutput(reply('claude', parts), 93n), { kind: 'tokens', count: 93n })
})
