import assert from 'node:assert/strict'
import test from 'node:test'
import { modelPreferenceSchema, modelPreferenceForAlternativeHarness } from '@linksense/shared'

import { LinkSenseModelsClient } from '../src/main/linksense-models.ts'
import { linkSenseAccountScope } from '../src/main/linksense-auth.ts'
import { cloudModelSelection, cloudModelTarget } from '../src/renderer/src/useCloudModelPreference.ts'

const status = {
  signedIn: true, origin: 'https://server.example', bootstrap: null,
  instance: { id: 'instance', displayName: 'Test', minimumDesktopVersion: '0.1.0' },
  user: { id: 'user-one', role: 'user' as const, name: 'Test user', email: 'user@example.test' },
}
const accountScope = linkSenseAccountScope(status)!
const conversationId = '10000000-0000-4000-8000-000000000001'
const draft = { accountScope, conversationId: null }
const task = { accountScope, conversationId }
const selection = { selected_model: 'alternate', selected_reasoning_effort: 'max' as const }
const target = { ...task, selection }
const selectable = {
  id: 'configured', enabled: true, display_name: 'Configured',
  supported_reasoning_efforts: ['high', 'minimal', 'medium'],
  default_reasoning_effort: 'medium',
  context_window: 128_000,
}
const preference = modelPreferenceSchema.parse({
  configured: true, default_model: 'configured', selected_model: 'configured',
  selected_reasoning_effort: 'high',
  models: [
    selectable,
    { ...selectable, id: 'disabled', enabled: false },
    { ...selectable, id: 'same-profile' },
    { ...selectable, id: 'alternate', default_reasoning_effort: 'max', supported_reasoning_efforts: ['ultra', 'max'] },
  ],
})
const data = (value: unknown) => Response.json({ data: value })

test('Pi and DSH expose the same usable models and effort as Web without changing Codex preferences', () => {
  const saved = modelPreferenceSchema.parse({
    ...preference, selected_model: 'alternate', selected_reasoning_effort: 'ultra',
    models: [...preference.models, { ...selectable, id: 'ultra-only',
      default_reasoning_effort: 'ultra', supported_reasoning_efforts: ['ultra'] }],
  })
  const effective = modelPreferenceForAlternativeHarness(saved)
  assert.deepEqual(effective.models.map(model => model.id), ['configured', 'same-profile', 'alternate'])
  assert.equal(effective.selected_reasoning_effort, 'max')
  assert.equal(cloudModelSelection(effective, 'alternate', 'ultra'), null)
  assert.equal(modelPreferenceForAlternativeHarness({ ...saved, selected_model: 'ultra-only' }).selected_model, 'configured')
  assert.equal(saved.selected_reasoning_effort, 'ultra')
})

test('new tasks read the account and existing tasks read only their own model preference without setting defaults', async () => {
  const paths: string[] = []
  const client = new LinkSenseModelsClient({
    status: () => status,
    async authorizedRequest(path, init, scope) {
      paths.push(path)
      assert.equal(scope, accountScope)
      assert.ok(init?.signal)
      assert.equal(init.method ?? 'GET', 'GET')
      assert.equal(init.body, undefined)
      return data(preference)
    },
  })
  for (const scope of [draft, task]) {
    const result = await client.cloudPreference(scope)
    assert.ok(result.ok)
    assert.deepEqual(result.preference.models.map(item => item.id), ['configured', 'same-profile', 'alternate'])
    assert.equal(result.preference.models[0]?.context_window, 128_000)
    assert.deepEqual(result.preference.models[0]?.supported_reasoning_efforts, ['minimal', 'medium', 'high'])
    assert.deepEqual(result.preference.models[2]?.supported_reasoning_efforts, ['max', 'ultra'])
    assert.equal(result.preference.selected_reasoning_effort, 'high')
  }
  assert.deepEqual(paths, ['/api/v1/me/model-preference', `/api/v1/conversations/${conversationId}/model-preference`])
})

test('model changes preserve supported effort or use the new model default and skip no-op or unsupported selections', () => {
  assert.deepEqual(cloudModelSelection(preference, 'same-profile'), {
    selected_model: 'same-profile', selected_reasoning_effort: 'high',
  })
  assert.deepEqual(cloudModelSelection(preference, 'alternate'), selection)
  assert.deepEqual(cloudModelSelection(preference, 'configured', 'minimal'), {
    selected_model: 'configured', selected_reasoning_effort: 'minimal',
  })
  assert.equal(cloudModelSelection(preference, 'configured', 'high'), null)
  assert.equal(cloudModelSelection(preference, 'configured', 'max'), null)
  assert.equal(cloudModelSelection(preference, 'disabled'), null)
  assert.equal(cloudModelSelection(preference, 'missing'), null)
  assert.equal(cloudModelSelection({ ...preference, configured: false }, 'alternate'), null)
  assert.equal(cloudModelSelection(null, 'alternate'), null)
})

test('hidden, signed-out and locked views have no preference target and never fall back to a draft', () => {
  const view = { ...task, enabled: true, locked: false }
  assert.deepEqual(cloudModelTarget(view), task)
  assert.deepEqual(cloudModelTarget({ ...view, conversationId: null }), draft)
  assert.equal(cloudModelTarget({ ...view, enabled: false }), null)
  assert.equal(cloudModelTarget({ ...view, locked: true }), null)
  assert.deepEqual(cloudModelTarget({ ...view, locked: true, readContextWindow: true }), task)
  assert.equal(cloudModelTarget({ ...view, conversationId: null, locked: true, readContextWindow: true }), null)
  assert.equal(cloudModelTarget({ ...view, accountScope: null }), null)
})

test('only explicit updates send the selected pair to the intended scope', async () => {
  const requests: string[] = []
  const client = new LinkSenseModelsClient({
    status: () => status,
    async authorizedRequest(path, init, scope) {
      assert.equal(scope, accountScope)
      assert.equal(init?.method, 'PUT')
      assert.equal(new Headers(init?.headers).get('content-type'), 'application/json')
      assert.deepEqual(JSON.parse(String(init?.body)), selection)
      requests.push(path)
      return data({ ...preference, ...selection })
    },
  })
  for (const scope of [draft, task]) {
    const result = await client.setCloudPreference({ ...scope, selection })
    assert.ok(result.ok)
    assert.equal(result.preference.selected_model, 'alternate')
    assert.equal(result.preference.selected_reasoning_effort, 'max')
  }
  assert.deepEqual(requests, ['/api/v1/me/model-preference', `/api/v1/conversations/${conversationId}/model-preference`])
})

test('stale scopes and invalid IPC requests cannot contact the server', async () => {
  let calls = 0
  const client = new LinkSenseModelsClient({ status: () => status,
    async authorizedRequest() { ++calls; return data(preference) } })
  for (const invalid of [
    { accountScope }, { ...task, conversationId: '../../me' }, { ...task, accountScope: 'old' },
    { ...task, sender: 'admin' }, { ...task, conversationId: '' },
  ]) {
    assert.equal((await client.cloudPreference(invalid)).ok, false)
    assert.equal((await client.setCloudPreference({ ...invalid, selection })).ok, false)
  }
  for (const invalid of [null, { ...selection, selected_reasoning_effort: 'future' }, { ...selection, debug: true }]) {
    assert.equal((await client.setCloudPreference({ ...task, selection: invalid })).ok, false)
  }
  assert.equal(calls, 0)
})

test('reply from a previous user, instance or origin is discarded even for the same conversation id', async () => {
  for (const change of [
    { origin: 'https://second.example' }, { user: { ...status.user, id: 'user-two' } },
    { instance: { ...status.instance, id: 'second' } },
  ]) {
    let current = status
    const client = new LinkSenseModelsClient({
      status: () => current,
      async authorizedRequest() {
        current = { ...status, ...change }
        return data({ ...preference, ...selection })
      },
    })
    assert.deepEqual(await client.cloudPreference(task), { ok: false, error: 'denied' })
    current = status
    assert.deepEqual(await client.setCloudPreference(target), { ok: false, error: 'denied' })
  }
})

test('forbidden writes never fall back to the account endpoint and upstream errors are redacted', async () => {
  for (const response of [
    () => Response.json({ message: 'private' }, { status: 403 }),
    () => Response.json({ message: 'private' }, { status: 500 }),
    () => { throw new Error('private') },
    () => data({ ...preference, unknown: 'private' }),
    () => data(preference),
  ]) {
    const calls: string[] = []
    const client = new LinkSenseModelsClient({ status: () => status,
      async authorizedRequest(path) { calls.push(path); return response() } })
    const result = await client.setCloudPreference(target)
    assert.equal(result.ok, false)
    assert.ok(!JSON.stringify(result).includes('private'))
    assert.deepEqual(calls, [`/api/v1/conversations/${conversationId}/model-preference`])
  }
})

test('does not invent a selected model or reasoning effort when the server selection cannot be resolved', async () => {
  for (const fields of [
    { configured: false }, { selected_model: 'missing' }, { selected_model: 'disabled' },
    { selected_model: null }, { selected_reasoning_effort: 'ultra' }, { selected_reasoning_effort: null },
  ]) {
    const client = new LinkSenseModelsClient({ status: () => status,
      async authorizedRequest() { return data({ ...preference, ...fields }) } })
    const result = await client.cloudPreference(task)
    assert.ok(result.ok)
    assert.equal(result.preference.selected_model, null)
    assert.equal(result.preference.selected_reasoning_effort, null)
    assert.ok(!result.preference.models.some(item => item.id === 'missing' || !item.enabled))
  }
})

test('duplicate writes are rejected while another task waits for the same account’s committed model', async () => {
  const first = Promise.withResolvers<Response>()
  const calls: string[] = []
  const client = new LinkSenseModelsClient({ status: () => status,
    async authorizedRequest(path, init) {
      calls.push(path)
      return init?.method === 'PUT' ? first.promise : data({ ...preference, ...selection })
    },
  })
  const save = client.setCloudPreference(target)
  assert.equal((await client.setCloudPreference(target)).ok, false)
  const next = client.cloudPreference(draft)
  assert.deepEqual(calls, [`/api/v1/conversations/${conversationId}/model-preference`])
  first.resolve(data({ ...preference, ...selection }))
  assert.ok((await save).ok)
  assert.ok((await next).ok)
  assert.equal(calls.at(-1), '/api/v1/me/model-preference')
})
