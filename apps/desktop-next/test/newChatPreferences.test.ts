import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentConfigOption } from '../src/shared/protocol.ts'
import {
  configPreferenceToApply,
  readAgentConfigPreference,
  readPreferredProjectId,
  saveAgentConfigPreference,
  savePreferredProjectId,
} from '../src/renderer/src/newChatPreferences.ts'

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  }
}

const configOptions = (category: 'model' | 'mode', current: string, disabled = false): AgentConfigOption[] => [{
  id: category,
  name: category,
  category,
  type: 'select',
  current_value: current,
  options: [
    { value: 'first', name: 'First' },
    { value: current, name: 'Current' },
    { value: 'saved', name: 'Saved', disabled },
  ],
}]

test('new-chat config preferences are stored independently by agent and category', () => {
  const storage = memoryStorage()
  saveAgentConfigPreference(storage, 'codex', 'model', 'gpt-5')
  saveAgentConfigPreference(storage, 'codex', 'mode', 'full-access')
  saveAgentConfigPreference(storage, 'claude', 'model', 'opus')
  assert.equal(readAgentConfigPreference(storage, 'codex', 'model'), 'gpt-5')
  assert.equal(readAgentConfigPreference(storage, 'codex', 'mode'), 'full-access')
  assert.equal(readAgentConfigPreference(storage, 'claude', 'model'), 'opus')
  assert.equal(readAgentConfigPreference(storage, 'pi', 'model'), null)
})

test('malformed new-chat config preferences are ignored', () => {
  const storage = memoryStorage()
  storage.setItem('linksense.new-chat.agent-config', '{not-json')
  assert.equal(readAgentConfigPreference(storage, 'codex', 'model'), null)
  storage.setItem('linksense.new-chat.agent-config', JSON.stringify({ codex: { model: false } }))
  assert.equal(readAgentConfigPreference(storage, 'codex', 'model'), null)
})

test('new drafts apply only offered, enabled config values different from current values', () => {
  assert.deepEqual(
    configPreferenceToApply(configOptions('mode', 'auto'), 'mode', 'saved'),
    { configId: 'mode', value: 'saved' },
  )
  assert.equal(configPreferenceToApply(configOptions('mode', 'saved'), 'mode', 'saved'), null)
  assert.equal(configPreferenceToApply(configOptions('mode', 'auto', true), 'mode', 'saved'), null)
  assert.equal(configPreferenceToApply(configOptions('mode', 'auto'), 'mode', 'unsupported'), null)
  assert.equal(configPreferenceToApply(undefined, 'model', 'saved'), null)
})

test('the preferred new-chat project can be stored and explicitly cleared', () => {
  const storage = memoryStorage()
  assert.equal(readPreferredProjectId(storage), null)
  savePreferredProjectId(storage, 'project-1')
  assert.equal(readPreferredProjectId(storage), 'project-1')
  savePreferredProjectId(storage, null)
  assert.equal(readPreferredProjectId(storage), null)
})
