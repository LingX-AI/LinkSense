import assert from 'node:assert/strict'
import test from 'node:test'
import { activitySummary, childAgents } from '../src/renderer/src/runtimePresentation.ts'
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
