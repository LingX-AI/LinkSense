import assert from 'node:assert/strict'
import test from 'node:test'
import { activitySummary, agentActivities, childAgents, latestPlan } from '../src/renderer/src/runtimePresentation.ts'
import type { Part } from '../src/shared/protocol'

test('the UI summarizes only known status and counts, never raw tool arguments or internal IDs', () => {
  const parts: Part[] = [
    { type: 'event', kind: 'provider.unknown', data: { private: 'unrecognized' } },
    { type: 'event', kind: 'runtime.error', data: { message: 'provider_payload' } },
    { type: 'event', kind: 'agent.updated', data: { id: 'internal_id', status: 'inProgress', activity: { text: 'details' } } },
    { type: 'event', kind: 'agent.updated', data: { id: 'other', name: 'Reviewer', status: 'novel' } },
  ]
  const view = activitySummary(parts)
  assert.deepEqual(view.agents.map(a => [a.label, a.state]), [[null, 'inProgress'], ['Reviewer', 'unknown']])
  assert.equal(view.running, 1)
  assert.equal(view.errors, 1)
  assert.equal(view.additional, 1)
  assert.doesNotMatch(JSON.stringify({ ...view, agents: view.agents.map(({ label, state, model }) => ({ label, state, model })) }), /internal_id|unrecognized|provider_payload|details|novel/)
  assert.equal(childAgents(parts)[0].activities.length, 1)
})

test('subagent details expose only normalized lifecycle entries and preserve tree order', () => {
  const parts: Part[] = [
    { type: 'event', kind: 'agent.updated', data: { id: 'parent', name: 'Planner', status: 'running', activity: { kind: 'started', text: 'private prompt' } } },
    { type: 'event', kind: 'agent.updated', data: { id: 'child', parentId: 'parent', name: 'Worker', status: 'completed', activity: { status: 'completed' } } },
    { type: 'event', kind: 'agent.updated', data: { id: 'orphan', parentId: 'missing', status: 'failed', activity: { kind: 'error' } } },
  ]
  const view = activitySummary(parts)
  assert.deepEqual(view.agents.map(({ label, depth, activities }) => ({
    label, depth, activities: activities.map(activity => activity.kind),
  })), [
    { label: 'Planner', depth: 0, activities: ['started'] },
    { label: 'Worker', depth: 1, activities: ['completed'] },
    { label: null, depth: 0, activities: ['failed'] },
  ])
  assert.deepEqual(agentActivities([{ text: 'raw provider prose' }, { kind: 'interacted' }, { kind: 'unknown' }]), [
    { kind: 'updated' },
  ])
  assert.doesNotMatch(JSON.stringify(view.agents), /private prompt|raw provider prose/)
})

test('task plans use the latest complete snapshot and clear on an explicit empty snapshot', () => {
  const local: Part = {
    type: 'event', kind: 'plan',
    data: {
      sessionUpdate: 'plan',
      entries: [
        { content: 'Inspect layout', status: 'completed', priority: 'high' },
        { content: 'Implement   panel', status: 'in_progress', priority: 'high' },
      ],
    },
  }
  assert.deepEqual(latestPlan([local]), {
    entries: [
      { text: 'Inspect layout', status: 'completed' },
      { text: 'Implement panel', status: 'inProgress' },
    ],
    completed: 1,
    total: 2,
  })
  const cloud: Part = {
    type: 'event', kind: 'plan',
    data: { id: 'cloud-plan', entries: [{ step: 'One', status: 'pending' }, { step: 'Two', status: 'completed' }] },
  }
  assert.deepEqual(latestPlan([local, cloud]), {
    entries: [
      { text: 'One', status: 'pending' },
      { text: 'Two', status: 'completed' },
    ],
    completed: 1,
    total: 2,
  })
  assert.equal(latestPlan([local, cloud, { type: 'event', kind: 'plan', data: { entries: [] } }]), null)
})
