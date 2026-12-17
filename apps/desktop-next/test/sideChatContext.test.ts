import assert from 'node:assert/strict'
import test from 'node:test'
import { sideChatPrompt } from '../src/shared/side-chat-context.ts'
import { sideChatMessageForMain } from '../src/renderer/src/sideChatMessage.ts'

function historyMessage(id: string, role: 'user' | 'assistant', text: string) {
  return { id, task_id: 'task-1', role, parts: [{ type: 'text', text }] }
}

test('local side chat receives the latest main-chat snapshot on every turn', () => {
  const history = [
    historyMessage('m1', 'user', 'selected question'),
    historyMessage('m2', 'assistant', 'first answer'),
    historyMessage('m3', 'user', 'latest question'),
    historyMessage('m4', 'assistant', 'latest main answer'),
  ]
  const prompt = sideChatPrompt(history, {
    location: 'local',
    requestId: '00000000-0000-4000-8000-000000000001',
    taskId: 'task-1',
    source: { messageId: 'm1', text: 'selected question' },
    agent: 'codex',
    question: 'Did you see the latest answer?',
    history: [{ role: 'user', text: 'Earlier side question' }],
  })
  const context = JSON.parse(prompt.split('\n')[1] ?? '{}')
  assert.deepEqual(context.sourceContext, [])
  assert.deepEqual(context.mainChat, [
    { role: 'user', text: 'selected question' },
    { role: 'assistant', text: 'first answer' },
    { role: 'user', text: 'latest question' },
    { role: 'assistant', text: 'latest main answer' },
  ])
  assert.deepEqual(context.sideChat, [{ role: 'user', text: 'Earlier side question' }])
  assert.equal(context.references, undefined)
  assert.match(prompt, /latest snapshot of the main conversation/)
})

test('local side chat keeps source context and caps the latest snapshot', () => {
  const history = [
    historyMessage('before', 'user', 'source context'),
    historyMessage('source', 'assistant', 'selected answer'),
    ...Array.from({ length: 12 }, (_, index) =>
      historyMessage(`later-${index}`, index % 2 ? 'assistant' : 'user', `message ${index}`)),
  ]
  const prompt = sideChatPrompt(history, {
    location: 'local',
    requestId: '00000000-0000-4000-8000-000000000001',
    taskId: 'task-1',
    source: { messageId: 'source', text: 'selected answer' },
    agent: 'claude',
    question: 'What changed?',
    history: [],
  }, [{ path: 'file.txt', text: 'quoted\ncontent', truncated: false }])
  assert.deepEqual(JSON.parse(prompt.split('\n')[1]).references, [
    { path: 'file.txt', text: 'quoted\ncontent', truncated: false },
  ])
  const context = JSON.parse(prompt.split('\n')[1] ?? '{}')
  assert.deepEqual(context.sourceContext, [{ role: 'user', text: 'source context' }])
  assert.equal(context.mainChat.length, 8)
  assert.deepEqual(context.mainChat.at(-1), { role: 'assistant', text: 'message 11' })
})

test('messages brought or sent from side chat carry an origin description', () => {
  assert.equal(sideChatMessageForMain('From side chat', '  Report ready  '), 'From side chat\nReport ready')
  assert.equal(sideChatMessageForMain('From side chat', '   '), '')
})
