import assert from 'node:assert/strict'
import test from 'node:test'
import {
  destinationKey, emptyAppHistory, findAppHistoryStep, pushAppHistory, replaceAppHistory,
  type AppHistoryDestination,
} from '../src/renderer/src/appHistory.ts'

const localTask = (taskId: string): AppHistoryDestination => ({ kind: 'local-task', taskId })
const localNew = (projectId: string | null): AppHistoryDestination => ({ kind: 'local-new', projectId })

test('navigation entries ignore duplicates and keep distinct destinations apart', () => {
  assert.equal(destinationKey({ kind: 'cloud', conversationId: null }), 'cloud:')
  assert.notEqual(destinationKey(localTask('a')), destinationKey(localNew('a')))
  const first = pushAppHistory(emptyAppHistory, localNew(null))
  assert.equal(pushAppHistory(first, localNew(null)), first)
  const second = pushAppHistory(first, localTask('task-a'))
  assert.deepEqual(second.entries, [localNew(null), localTask('task-a')])
  assert.equal(second.index, 1)
})

test('stepping back then navigating forward truncates the old forward path', () => {
  let history = pushAppHistory(emptyAppHistory, localNew(null))
  history = pushAppHistory(history, localTask('a'))
  history = pushAppHistory(history, { kind: 'settings' })
  const back = findAppHistoryStep(history, -1)
  assert.ok(back)
  assert.deepEqual(back.destination, localTask('a'))
  history = pushAppHistory(back.history, { kind: 'page', view: 'knowledge' })
  assert.deepEqual(history.entries.map(destinationKey), ['local-new:', 'local-task:a', 'page:knowledge'])
  assert.equal(findAppHistoryStep(history, 1), null)
})

test('replacing a new chat with its created conversation preserves the previous entry', () => {
  let history = pushAppHistory(emptyAppHistory, localTask('previous'))
  history = pushAppHistory(history, localNew(null))
  history = pushAppHistory(history, { kind: 'settings' })
  const back = findAppHistoryStep(history, -1)
  assert.ok(back)
  const replaced = replaceAppHistory(back.history, localTask('created'))
  assert.deepEqual(replaced.entries, [localTask('previous'), localTask('created')])
  assert.equal(replaced.index, 1)
  assert.deepEqual(findAppHistoryStep(replaced, -1)?.destination, localTask('previous'))
})

test('history skips destinations whose resources are no longer available', () => {
  let history = pushAppHistory(emptyAppHistory, localTask('kept'))
  history = pushAppHistory(history, localTask('deleted'))
  history = pushAppHistory(history, { kind: 'settings' })
  const step = findAppHistoryStep(history, -1, destination =>
    destination.kind !== 'local-task' || destination.taskId !== 'deleted')
  assert.ok(step)
  assert.deepEqual(step.destination, localTask('kept'))
  assert.equal(step.history.index, 0)
})

test('returning from a related task restores the selected resource tab for that visit', () => {
  const page = { kind: 'page', view: 'capabilities' } as const
  const sites = { ...page, tab: 'sites' } as const
  let history = replaceAppHistory(pushAppHistory(emptyAppHistory, page), sites)
  history = pushAppHistory(history, { kind: 'cloud', conversationId: 'site-task' })
  history = pushAppHistory(history, page)
  const task = findAppHistoryStep(history, -1)
  assert.ok(task)
  assert.deepEqual(findAppHistoryStep(task.history, -1)?.destination, sites)
  assert.deepEqual(findAppHistoryStep(task.history, 1)?.destination, page)
  assert.equal(destinationKey(page), destinationKey({ ...page, tab: 'applications' }))
})
