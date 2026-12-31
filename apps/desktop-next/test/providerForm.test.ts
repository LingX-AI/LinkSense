import assert from 'node:assert/strict'
import test from 'node:test'
import { applyModelProviderInput } from '../src/main/model-providers.ts'
import {
  cleanSettingsUrl, instanceFailure, draftForProvider, endpointFor, hasProviderChanges, providerFailure,
  providerItem, updateProviderUrl, credentialRequired, saveProviderDraft, providerSelection, discoveryFailure, providerNameFor,
} from '../src/renderer/src/providerForm.ts'

const provider = {
  id: 'example', name: 'Example', baseUrl: 'https://api.example.com/v1',
  apiKeyConfigured: true, defaultModel: 'sample', models: [{ id: 'sample', name: 'Example model' }],
}

test('server addresses accept friendly input while provider endpoints stay strict', () => {
  for (const input of ['ftp://example.com', 'https://user@example.com']) {
    assert.equal(cleanSettingsUrl(input, 'server'), null)
    assert.equal(cleanSettingsUrl(input, 'provider'), null)
  }
  for (const input of ['https://example.com?x=1', 'api.example.com', 'https://example.com#foo',
    'https://example.com/?', 'https://example.com/#']) {
    assert.equal(cleanSettingsUrl(input, 'provider'), null)
  }
  assert.equal(cleanSettingsUrl(provider.baseUrl, 'server'), 'https://api.example.com')
  assert.equal(cleanSettingsUrl('https://example.com?x=1', 'server'), 'https://example.com')
  assert.equal(cleanSettingsUrl('api.example.com', 'server'), 'https://api.example.com')
  assert.equal(cleanSettingsUrl('https://example.com#foo', 'server'), 'https://example.com')
  assert.equal(cleanSettingsUrl('https://example.com/?', 'server'), 'https://example.com')
  assert.equal(cleanSettingsUrl('https://example.com/#', 'server'), 'https://example.com')
  assert.equal(cleanSettingsUrl('  http://localhost:8642/  ', 'server'), 'http://localhost:8642')
  assert.equal(cleanSettingsUrl(provider.baseUrl + '//', 'provider'), provider.baseUrl)
})

test('local Magpie survives edits and unrelated saves without reusing a key or a provider ID', () => {
  const local = { ...provider, source: 'magpie' as const, baseUrl: 'http://127.0.0.1:3425/v1', apiKeyConfigured: false }
  const draft = draftForProvider(local)
  assert.deepEqual(endpointFor(draft), { baseUrl: local.baseUrl, source: 'magpie' })
  assert.equal(saveProviderDraft({ providers: [local], activeId: null }, draft).providers[0].source, 'magpie')
  assert.equal(saveProviderDraft({ providers: [local], activeId: null }, draftForProvider()).providers[0].source, 'magpie')
})

test('editing or refreshing a provider without changing its values is clean and retains its stored key', () => {
  const initial = draftForProvider(provider)
  assert.equal(initial.apiKey, '', 'the reveal control must never receive the stored key')
  const draft = updateProviderUrl(initial, provider.baseUrl + '/')
  assert.equal(draft.defaultModel, provider.defaultModel)
  assert.equal(hasProviderChanges({ ...draft, models: structuredClone(provider.models) }), false)
  assert.equal(hasProviderChanges({ ...draft, name: 'Other' }), true)
  assert.equal(hasProviderChanges({ ...draft, models: [] }), true)
  assert.equal(endpointFor(draft).providerId, provider.id)
  assert.equal(Object.hasOwn(providerItem(draft), 'apiKey'), false)
  assert.equal(hasProviderChanges(draftForProvider()), false)
})

test('changing an endpoint drops the typed key and old catalog, and requires explicit handling of the stored key', () => {
  const draft = updateProviderUrl({ ...draftForProvider(provider), apiKey: 'placeholder' }, 'https://other.example.com')
  assert.equal(draft.apiKey, '')
  assert.deepEqual(draft.models, [])
  assert.equal(draft.defaultModel, '')
  assert.equal(credentialRequired(draft), true)
  assert.equal(credentialRequired({ ...draft, apiKey: 'replacement' }), false)
  assert.equal(credentialRequired({ ...draft, clearKey: true }), false)
  assert.deepEqual(endpointFor({ ...draft, clearKey: true }), { baseUrl: draft.baseUrl, apiKey: '' })
  assert.equal(credentialRequired(updateProviderUrl(draftForProvider({ ...provider, apiKeyConfigured: false }), draft.baseUrl)), false)
  const settings = { activeId: provider.id, providers: [{ ...provider, apiKey: 'placeholder' }] }
  const update = (clearKey: boolean) => applyModelProviderInput(settings, {
    activeId: provider.id, providers: [providerItem({ ...draft, clearKey })],
  })
  assert.throws(() => update(false), /MODEL_PROVIDER_ENDPOINT_CHANGED/u)
  assert.equal(update(true).providers[0]?.apiKey, '')
})

test('changing the upstream protocol requires the stored key to be entered again', () => {
  const draft = draftForProvider({ ...provider, protocol: 'responses' })
  assert.equal(credentialRequired({ ...draft, protocol: 'chat-completions' }), true)
  assert.equal(credentialRequired({ ...draft, protocol: 'chat-completions', apiKey: 'replacement' }), false)
})

test('errors map to localized actions and never relay provider payloads or IPC messages', () => {
  assert.equal(providerFailure(new Error('Model discovery failed (HTTP 401)'), 'discover'), 'modelProbe.unauthorized')
  assert.equal(providerFailure(new Error('MODEL_PROVIDER_KEY_UNAVAILABLE'), 'save'), 'models.keyUnavailable')
  assert.equal(providerFailure(new Error('The server returned no models'), 'discover'), 'providerForm.noModels')
  assert.equal(providerFailure(new Error('unexpected local path'), 'save'), 'providerForm.saveFailed')
})

test('a provider key from older storage must be replaced or cleared before reuse', () => {
  const draft = draftForProvider({ ...provider, apiKeyNeedsReentry: true })
  assert.equal(credentialRequired(draft), true)
  assert.equal(credentialRequired({ ...draft, apiKey: 'replacement' }), false)
  assert.equal(credentialRequired({ ...draft, clearKey: true }), false)
  assert.deepEqual(draft.models, provider.models)
})

test('instance failures expose localized recovery information, never untrusted response content', () => {
  assert.deepEqual(instanceFailure(new Error('LinkSense requires desktop 1.2.3 or newer (current 1.0.1)')), { key: 'providerForm.upgrade', version: '1.2.3' })
  assert.deepEqual(instanceFailure(new Error('LinkSense instance check timed out')), { key: 'providerForm.timeout' })
  assert.deepEqual(instanceFailure(new Error('Unexpected endpoint response')), { key: 'providerForm.checkFailed' })
})

test('editing a provider does not select it when the user has no default, or reorder existing entries', () => {
  const other = { ...provider, id: 'other', name: 'Other' }
  const settings = { providers: [provider, other], activeId: null, followServerModel: false }
  const edit = saveProviderDraft(settings, { ...draftForProvider(provider), name: 'Updated' })
  assert.equal(edit.activeId, null)
  assert.equal('followServerModel' in edit, false)
  assert.deepEqual(edit.providers.map(item => item.name), ['Updated', 'Other'])
  assert.equal(Object.hasOwn(edit.providers[0], 'apiKey'), false)
  assert.equal(Object.hasOwn(edit.providers[1], 'apiKey'), false)
  const addition = { ...draftForProvider(), name: 'New', baseUrl: provider.baseUrl }
  assert.equal(saveProviderDraft(settings, addition).activeId, addition.id)
  assert.equal(saveProviderDraft({ ...settings, activeId: other.id }, addition).activeId, other.id)
})

test('refresh enriches only chosen models and keeps missing models, defaults, and manually filled gaps', () => {
  const selected = [
    { id: 'one', name: 'One', supportsImageInput: true, contextWindow: 8192, maxOutputTokens: 4000 },
    { id: 'private', name: 'Custom' },
  ]
  const fresh = [
    { id: 'two', name: 'Two' },
    { id: 'one', name: 'One v2', contextWindow: 20480, supportsImageInput: false },
  ]
  const draft = draftForProvider({ ...provider, models: selected, defaultModel: 'private' })
  assert.deepEqual(providerSelection(draft, fresh), [
    { id: 'one', name: 'One v2', supportsImageInput: false, contextWindow: 20480, maxOutputTokens: 4000 },
    { id: 'private', name: 'Custom' },
  ])
  assert.equal(hasProviderChanges(draft), false)
  assert.equal(hasProviderChanges({ ...draft, models: [{ ...selected[0], supportsImageInput: false }, selected[1]] }), true)
  assert.equal(hasProviderChanges({ ...draft, models: [{ ...selected[0], contextWindow: 1024 }, selected[1]] }), true)
  assert.equal(hasProviderChanges({ ...draft, models: [{ ...selected[0], maxOutputTokens: 1024 }, selected[1]] }), true)
  assert.deepEqual(providerSelection(draftForProvider(), fresh), [])
})

test('editing a provider with an older manual default keeps it available without dirtying the form', () => {
  const draft = draftForProvider({ ...provider, defaultModel: 'old-manual' })
  assert.equal(hasProviderChanges(draft), false)
  assert.ok(draft.models.some(model => model.id === 'old-manual'))
  assert.equal(providerItem(draft).defaultModel, 'old-manual')
})

test('unsupported discovery permits manual entry but a rejected key never masquerades as missing models', () => {
  for (const status of [404, 405, 501]) {
    assert.equal(discoveryFailure(new Error('Model discovery failed (HTTP ' + status + ')')).manual, true)
  }
  for (const status of [401, 403]) {
    assert.deepEqual(discoveryFailure(new Error('Model discovery failed (HTTP ' + status + ')')),
      { key: 'modelProbe.unauthorized', manual: false })
  }
  assert.equal(discoveryFailure(new Error('The server returned no models')).manual, true)
  assert.equal(discoveryFailure(new Error('MODEL_PROVIDER_DISCOVERY_TIMEOUT')).key, 'modelDiscovery.timeout')
  assert.equal(discoveryFailure(new Error('MODEL_PROVIDER_DISCOVERY_TOO_LARGE')).key, 'modelDiscovery.tooLarge')
  assert.equal(discoveryFailure(new Error('MODEL_PROVIDER_ENDPOINT_CHANGED')).manual, false)
  assert.equal(discoveryFailure(new Error('Model discovery failed (HTTP 503)')).manual, false)
})

test('provider label falls back to a valid host and never derives from path or credentials', () => {
  assert.equal(providerNameFor({ ...draftForProvider(), baseUrl: 'https://example.org/v1' }), 'example.org')
  assert.equal(providerNameFor({ ...draftForProvider(), baseUrl: 'https://name@example.org/v1' }), '')
  assert.equal(providerNameFor({ ...draftForProvider(provider), name: '  Partner  ' }), 'Partner')
})

test('saving custom providers never serializes the managed LinkSense entry', () => {
  const server = { ...provider, id: 'managed', name: 'LinkSense', source: 'linksense' as const }
  const saved = saveProviderDraft({ activeId: server.id, providers: [server, provider] }, draftForProvider(provider))
  assert.equal(saved.activeId, server.id)
  assert.deepEqual(saved.providers.map(item => item.id), [provider.id])
})

test('discovery keeps the server reason separate from the HTTP recovery hint', () => {
  const failure = discoveryFailure(new Error("Error invoking remote method 'models': Error: Model discovery failed (HTTP 403)\nNo project access"))
  assert.deepEqual(failure, { key: 'modelProbe.unauthorized', manual: false, reason: 'No project access' })
  assert.equal(discoveryFailure(new Error('Model discovery failed\nUpstream unreachable')).reason, 'Upstream unreachable')
})
