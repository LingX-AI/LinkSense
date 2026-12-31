import assert from 'node:assert/strict'
import test from 'node:test'
import type { Message } from '../src/shared/protocol.ts'
import {
  classifySendFailure,
  findDeliveredUserMessage,
  userPartsSignature,
} from '../src/renderer/src/localSendOutcome.ts'

function message(id: string, role: Message['role'], parts: Message['parts']): Message {
  return {
    id,
    task_id: 'task-a',
    role,
    agent: role === 'assistant' ? 'codex' : null,
    parts,
    created_at: '2026-12-22T00:00:00.000Z',
    status: 'done',
  }
}

test('explicit core rejections and main guards are classified as rejected', () => {
  assert.equal(classifySendFailure(new Error(
    "Error invoking remote method 'core:request': Error: queue is busy (code 15)",
  )), 'rejected')
  assert.equal(classifySendFailure(new Error(
    "Error invoking remote method 'core:request': Error: HARNESS_WINDOWS_BASH_REQUIRED",
  )), 'rejected')
  assert.equal(classifySendFailure(new Error(
    "Error invoking remote method 'core:request': Error: core is not running",
  )), 'rejected')
  assert.equal(classifySendFailure(new Error(
    "Error invoking remote method 'core:request': Error: core session changed",
  )), 'rejected')
})

test('lost replies and exits mid-request are classified as unknown', () => {
  assert.equal(classifySendFailure(new Error(
    "Error invoking remote method 'core:request': Error: core exited (code 1, signal null)",
  )), 'unknown')
  assert.equal(classifySendFailure(new Error('Render frame was disposed before WebFrameMain could be accessed')), 'unknown')
  assert.equal(classifySendFailure(new Error("No handler registered for 'core:request'")), 'unknown')
  assert.equal(classifySendFailure('EPIPE'), 'unknown')
})

test('history reconciliation only matches new user turns with the same payload', () => {
  const parts: Message['parts'] = [
    { type: 'text', text: 'check the failing test' },
    { type: 'file', path: '/project/logs/test.log', name: 'test.log' },
  ]
  const known = new Set(['old-user'])
  const history: Message[] = [
    message('old-user', 'user', parts),
    message('assistant-1', 'assistant', [{ type: 'text', text: 'done' }]),
  ]
  assert.equal(findDeliveredUserMessage(history, known, parts), null)

  const delivered = message('new-user', 'user', parts)
  assert.equal(findDeliveredUserMessage([...history, delivered], known, parts), delivered)

  const different = message('other-user', 'user', [{ type: 'text', text: 'something else' }])
  assert.equal(findDeliveredUserMessage([...history, different], known, parts), null)
})

test('payload signatures are order-insensitive for attachments but not for text', () => {
  const first: Message['parts'] = [
    { type: 'file', path: '/a.txt', name: 'a.txt' },
    { type: 'file', path: '/b.txt', name: 'b.txt' },
  ]
  const second: Message['parts'] = [
    { type: 'file', path: '/b.txt', name: 'b.txt' },
    { type: 'file', path: '/a.txt', name: 'a.txt' },
  ]
  assert.equal(userPartsSignature(first), userPartsSignature(second))
  assert.notEqual(
    userPartsSignature([{ type: 'text', text: 'one' }]),
    userPartsSignature([{ type: 'text', text: 'two' }]),
  )
})