import assert from 'node:assert/strict'
import test from 'node:test'
import { cleanErrorMessage, userErrorMessage } from '../src/renderer/src/errorPresentation.ts'

test('cleanErrorMessage strips IPC wrappers and numeric codes', () => {
  assert.equal(
    cleanErrorMessage("Error invoking remote method 'core:request': Error: unknown task_id (code -32602)"),
    'unknown task_id',
  )
  assert.equal(cleanErrorMessage("Error invoking remote method 'artifact:inspect': Error: file missing"), 'file missing')
  assert.equal(cleanErrorMessage('Error: failed (code 12)'), 'failed')
  assert.equal(cleanErrorMessage('plain failure'), 'plain failure')
})

test('userErrorMessage localizes known failures and keeps unknown detail', () => {
  const t = (key: string) => `@${key}`
  assert.equal(userErrorMessage(new Error('auto mode disabled by settings'), t), 'auto mode disabled by settings')
  assert.equal(
    userErrorMessage(new Error("Error invoking remote method 'core:request': Error: boom (code 1)"), t),
    'boom',
  )
})

test('delivery guidance keeps the actual cause and masks secrets', () => {
  const failure = new Error("Error invoking remote method 'core:request': Error: Workspace suspended. Bearer fixture-value")
  assert.equal(userErrorMessage(failure, key => key, 'Check the queue'),
    'Workspace suspended. Bearer [redacted]\nCheck the queue')
})
