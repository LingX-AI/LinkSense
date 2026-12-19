import assert from 'node:assert/strict'
import test from 'node:test'

import { createPowerLifecycle } from '../src/main/power-core.ts'

test('one app-suspension blocker covers concurrent local tasks', () => {
  let starts = 0
  const stopped: number[] = []
  const lifecycle = createPowerLifecycle(
    () => {
      starts += 1
      return starts
    },
    id => stopped.push(id),
  )

  lifecycle.taskStarted('a')
  lifecycle.taskStarted('b')
  assert.equal(lifecycle.hasActiveTasks, true)
  assert.equal(starts, 1)
  lifecycle.taskFinished('a')
  assert.equal(lifecycle.hasActiveTasks, true)
  assert.deepEqual(stopped, [])
  lifecycle.taskFinished('b')
  assert.equal(lifecycle.hasActiveTasks, false)
  assert.deepEqual(stopped, [1])
})

test('a repeated completion does not stop another task blocker', () => {
  let starts = 0
  const stopped: number[] = []
  const lifecycle = createPowerLifecycle(
    () => ++starts,
    id => stopped.push(id),
  )
  lifecycle.taskStarted('a')
  lifecycle.taskFinished('a')
  lifecycle.taskFinished('a')
  assert.deepEqual(stopped, [1])
})

test('closeAll releases the blocker once', () => {
  let starts = 0
  const stopped: number[] = []
  const lifecycle = createPowerLifecycle(
    () => ++starts,
    id => stopped.push(id),
  )
  lifecycle.taskStarted('a')
  lifecycle.taskStarted('b')
  lifecycle.closeAll()
  lifecycle.closeAll()
  assert.equal(lifecycle.hasActiveTasks, false)
  assert.deepEqual(stopped, [1])
})
