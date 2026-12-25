import assert from 'node:assert/strict'
import test from 'node:test'
import { navigatePromptHistory, promptHistoryFromMessages } from '../src/renderer/src/promptHistory.ts'

const message = (id: string, role: 'user' | 'assistant', text: string) => ({
  id, task_id: 'task', role, agent: null, created_at: id, status: 'done' as const,
  parts: [{ type: 'text' as const, text }],
})

test('prompt history keeps user text in chronological order and skips empty entries', () => {
  assert.deepEqual(promptHistoryFromMessages([
    message('1', 'user', 'first'),
    message('2', 'assistant', 'answer'),
    message('3', 'user', ' second '),
    message('4', 'user', '  '),
  ], 'task'), ['first', ' second '])
  assert.deepEqual(promptHistoryFromMessages([message('1', 'user', 'other')], null), [])
})

test('prompt history moves up and down and restores the draft after the newest entry', () => {
  const history = ['first', 'second', 'third']
  const clean = { index: null, draft: '' as string }
  const newest = navigatePromptHistory(history, '', clean, 'up')
  assert.deepEqual(newest, { value: 'third', cursor: { index: 2, draft: '' } })
  const older = navigatePromptHistory(history, 'third', newest!.cursor, 'up')
  assert.deepEqual(older, { value: 'second', cursor: { index: 1, draft: '' } })
  const next = navigatePromptHistory(history, 'second', older!.cursor, 'down')
  assert.deepEqual(next, { value: 'third', cursor: { index: 2, draft: '' } })
  assert.deepEqual(navigatePromptHistory(history, 'third', next!.cursor, 'down'), {
    value: '', cursor: { index: null, draft: '' },
  })
})

test('prompt history only starts from an empty draft and clamps at the oldest entry', () => {
  const history = ['first', 'second']
  assert.equal(navigatePromptHistory(history, 'typed', { index: null, draft: '' }, 'up'), null)
  const oldest = { index: 0, draft: '' }
  assert.deepEqual(navigatePromptHistory(history, 'first', oldest, 'up'), {
    value: 'first', cursor: oldest,
  })
})
