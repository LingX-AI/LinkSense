import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentStatus } from '../src/shared/protocol.ts'
import type { ModelProviderSummary } from '../src/shared/model-providers.ts'
import { agentConnectionIssue, agentSettingsIssue } from '../src/renderer/src/localAgentPresentation.ts'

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

test('a genuine connection failure identifies a recovery action without displaying a raw upstream error', () => {
  assert.deepEqual(agentConnectionIssue(status(dsh, 'exited', 'DSH_ACCOUNT_REQUIRED')), {
    scope: 'conversation', messageKey: 'models.dshLogin', actions: ['login-guide', 'retry'],
  })
  assert.deepEqual(agentConnectionIssue(status(dsh, 'exited', 'MODEL_PROVIDER_INCOMPATIBLE')), {
    scope: 'conversation', messageKey: 'models.sharedIncompatible', actions: ['models'],
  })
  assert.deepEqual(agentConnectionIssue(status(dsh, 'exited', 'MODEL_PROVIDER_SETTINGS_UNREADABLE')), {
    scope: 'conversation', messageKey: 'models.unreadable', actions: ['models'],
  })
  assert.deepEqual(agentConnectionIssue(status(codex, 'exited', 'CLI_MODEL_CONFIG_INVALID')), {
    scope: 'conversation', messageKey: 'settings.localProviders.configInvalid', actions: ['config', 'retry'],
  })
  assert.deepEqual(agentConnectionIssue(status(codex, 'exited', 'native runtime startup timed out')), {
    scope: 'conversation', messageKey: 'settings.localProviders.connectionTimeout', actions: ['retry'],
  })
  assert.deepEqual(agentConnectionIssue(status(codex, 'exited', 'upstream fixture diagnostic')), {
    scope: 'conversation', messageKey: 'settings.localProviders.connectionFailed', actions: ['retry'],
  })
})

test('native configuration warnings appear only when the agent relies on its own model configuration', () => {
  const invalid = { ...codex, cliModel: { unreadable: true } }
  assert.deepEqual(agentSettingsIssue(invalid, true, null, null), {
    scope: 'device', messageKey: 'settings.localProviders.configInvalid', actions: ['config'],
  })
  assert.equal(agentSettingsIssue(invalid, true, null, undefined), null, 'wait for the shared provider catalog')
  assert.equal(agentSettingsIssue(invalid, true, null, shared), null)
  assert.deepEqual(agentSettingsIssue(invalid, true, null, { ...shared, apiKeyNeedsReentry: true }), {
    scope: 'device', messageKey: 'models.keyUnavailable', actions: ['models'],
  })
  const chatOnly = { ...shared, protocol: 'chat-completions' as const }
  assert.equal(agentSettingsIssue(invalid, true, null, chatOnly)?.actions[0], 'config')
  assert.equal(agentSettingsIssue(invalid, false, null, null), null)
  assert.equal(agentSettingsIssue({ ...invalid, available: false }, true, null, null), null)
  assert.equal(agentSettingsIssue(invalid, true, status(codex, 'exited', 'CLI_MODEL_CONFIG_INVALID'), shared)?.actions[0], 'config')
})
