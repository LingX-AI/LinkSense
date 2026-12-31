import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentStatus } from '../src/shared/protocol.ts'
import type { ModelProviderSummary } from '../src/shared/model-providers.ts'
import { agentConnectionIssue, agentSettingsIssue, composerAgentNotice } from '../src/renderer/src/localAgentPresentation.ts'

const codex: Agent = { id: 'codex', name: 'Codex', command: 'codex', available: true }
const dsh: Agent = { id: 'dsh', name: 'DeepSeek Harness', command: 'dsh', available: true }
const shared: ModelProviderSummary = {
  id: 'team', name: 'Team gateway', baseUrl: 'https://gateway.example/v1',
  defaultModel: 'team-model', models: [{ id: 'team-model', name: 'Team model' }], apiKeyConfigured: true,
}
const status = (agent: Agent, state: AgentStatus['state'], detail?: string): AgentStatus =>
  ({ task_id: 'draft', agent: agent.id, state, detail })

test('normal worker exits, absent sessions and successful sessions are not agent settings issues', () => {
  for (const agent of [codex, dsh]) {
    for (const state of ['starting', 'ready', 'exited'] as const) {
      assert.equal(agentSettingsIssue(agent, true, status(agent, state), null), null)
    }
    assert.equal(agentSettingsIssue(agent, true, null, null), null)
    assert.equal(agentSettingsIssue(agent, true, status(agent, 'exited', '   '), null), null)
    assert.equal(agentSettingsIssue(agent, false, status(agent, 'exited', 'DSH_UNAVAILABLE'), null), null)
  }
})

test('a connection failure preserves the actual reason and identifies a recovery action', () => {
  assert.deepEqual(agentConnectionIssue(status(dsh, 'exited', 'MODEL_PROVIDER_SELECTION_REQUIRED')), {
    scope: 'conversation', messageKey: 'models.selectForHistory', actions: ['models'],
  })
  assert.deepEqual(agentConnectionIssue(status(dsh, 'exited', 'MODEL_PROVIDER_INCOMPATIBLE')), {
    scope: 'conversation', messageKey: 'models.sharedIncompatible', actions: ['models'],
  })
  assert.deepEqual(agentConnectionIssue(status(dsh, 'exited', 'MODEL_PROVIDER_SETTINGS_UNREADABLE')), {
    scope: 'conversation', messageKey: 'models.unreadable', actions: ['models'],
  })
  assert.deepEqual(agentConnectionIssue(status(codex, 'exited', 'MODEL_PROVIDER_REQUIRED')), {
    scope: 'conversation', messageKey: 'models.required', actions: ['models'],
  })
  assert.deepEqual(agentConnectionIssue(status(codex, 'exited', 'MODEL_PROVIDER_RATE_LIMITED')), {
    scope: 'conversation', messageKey: 'models.rateLimited', actions: ['models'],
  })
  assert.deepEqual(agentConnectionIssue(status(codex, 'exited', 'native runtime startup timed out')), {
    scope: 'conversation', messageKey: 'settings.localProviders.connectionTimeout', actions: ['retry'],
  })
  assert.deepEqual(agentConnectionIssue(status(codex, 'exited', 'upstream fixture diagnostic')), {
    scope: 'conversation', messageKey: 'settings.localProviders.connectionFailed', reason: 'upstream fixture diagnostic', actions: ['retry'],
  })
})

test('agent settings only inspect the shared provider and runtime status', () => {
  const invalid = { ...codex, cliModel: { unreadable: true } }
  assert.equal(agentSettingsIssue(invalid, true, null, null), null)
  assert.equal(agentSettingsIssue(invalid, true, null, undefined), null, 'wait for the shared provider catalog')
  assert.equal(agentSettingsIssue(invalid, true, null, shared), null)
  assert.deepEqual(agentSettingsIssue(invalid, true, null, { ...shared, apiKeyNeedsReentry: true }), {
    scope: 'device', messageKey: 'models.keyUnavailable', actions: ['models'],
  })
  const chatOnly = { ...shared, protocol: 'chat-completions' as const }
  assert.equal(agentSettingsIssue(invalid, true, null, chatOnly), null)
  assert.equal(agentSettingsIssue(invalid, false, null, null), null)
  assert.equal(agentSettingsIssue({ ...invalid, available: false }, true, null, null), null)
  assert.equal(agentSettingsIssue(invalid, true, status(codex, 'exited', 'MODEL_PROVIDER_REQUIRED'), shared)?.actions[0], 'models')
})

test('composer notices distinguish graceful disconnects from genuine failures', () => {
  assert.equal(composerAgentNotice(null), null)
  assert.equal(composerAgentNotice(status(codex, 'starting')), null)
  assert.equal(composerAgentNotice(status(codex, 'ready')), null)
  assert.deepEqual(composerAgentNotice(status(codex, 'exited', '   ')), {
    kind: 'idle',
    issue: {
      scope: 'conversation',
      messageKey: 'settings.localProviders.connectionIdle',
      actions: ['retry'],
    },
  })
  assert.deepEqual(composerAgentNotice(status(codex, 'exited', 'upstream fixture diagnostic')), {
    kind: 'error',
    issue: {
      scope: 'conversation',
      messageKey: 'settings.localProviders.connectionFailed',
      reason: 'upstream fixture diagnostic',
      actions: ['retry'],
    },
  })
})

test('an old failed turn with a provider rejection points to settings and never suggests reconnecting', () => {
  const issue = agentConnectionIssue(status(codex, 'exited', 'HARNESS_TURN_FAILED\n403 Forbidden: project not enabled'))
  assert.equal(issue?.reason, '403 Forbidden: project not enabled')
  assert.deepEqual(issue?.actions, ['models'])
})
