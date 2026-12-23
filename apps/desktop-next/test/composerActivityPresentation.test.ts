import assert from 'node:assert/strict'
import test from 'node:test'

import type { Part } from '../src/shared/protocol.ts'
import { composerBackgroundActivity } from '../src/renderer/src/composerActivityPresentation.ts'

function devServer(id: string, status: 'running' | 'stopped' | 'failed' | 'completed'): Part {
  return {
    type: 'event', kind: 'dev_server',
    data: { schema_version: 1, id, title: `Server ${id}`, command: 'npm run dev', status, url: `http://localhost:${id.length}000` },
  }
}

function agent(id: string, status: string, name = id): Part {
  return { type: 'event', kind: 'agent.updated', data: { id, name, status, model: 'test-model' } }
}

test('keeps only the latest running development servers above the composer', () => {
  const parts: Part[] = [
    devServer('api', 'running'),
    devServer('web', 'running'),
    devServer('web', 'stopped'),
    { type: 'event', kind: 'dev_server', data: { schema_version: 1, id: 'bad' } },
  ]
  const activity = composerBackgroundActivity(parts, true)
  assert.deepEqual(activity.devServers.map(server => server.id), ['api'])
  assert.equal(activity.agents.length, 0)
})

test('surfaces live child agents and attention states while the task is busy', () => {
  const parts: Part[] = [
    agent('done', 'completed', 'Done agent'),
    agent('running', 'running', 'Running agent'),
    agent('pending', 'pending', 'Queued agent'),
    agent('failed', 'failed', 'Failed agent'),
  ]
  const running = composerBackgroundActivity(parts, true)
  assert.deepEqual(running.agents.map(item => [item.name, item.state]), [
    ['Failed agent', 'failed'],
    ['Running agent', 'inProgress'],
    ['Queued agent', 'pending'],
  ])
  assert.equal(running.attentionCount, 1)
  assert.equal(running.runningCount, 1)

  const settled = composerBackgroundActivity(parts, false)
  assert.deepEqual(settled.agents.map(item => item.name), ['Running agent', 'Queued agent'])
  assert.equal(settled.attentionCount, 0)
})

test('updates an agent in place when later events report a new status', () => {
  const parts: Part[] = [
    agent('child', 'running', 'Writer'),
    agent('child', 'failed', 'Writer'),
  ]
  const busy = composerBackgroundActivity(parts, true)
  assert.equal(busy.agents.length, 1)
  assert.equal(busy.agents[0].state, 'failed')
  assert.equal(busy.runningCount, 0)
  assert.equal(busy.attentionCount, 1)
})