import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { sharedEndpointFor, type ModelProviderConfig } from '../src/shared/model-providers.ts'
import {
  applyModelProviderInput, discoverModelProviderModels, modelProvidersPath, probeModelProvider,
  resolveCodexModelConfig, resolveSharedModelConfig, saveModelProviderSettings,
} from '../src/main/model-providers.ts'
import { claudeProviderEnvironment } from '../src/main/runtime/claude.ts'
import { prepareDshSharedModel } from '../src/main/dsh-shared-model.ts'

const gateway: ModelProviderConfig = {
  id: 'custom', name: 'Custom gateway', apiKey: 'fixture-key',
  baseUrl: 'https://gateway.example/v1',
  additionalEndpoints: { 'anthropic-messages': 'https://gateway.example/anthropic' },
  defaultModel: 'test-model', models: [{ id: 'test-model', name: 'Test' }],
}

test('the same gateway supports the native protocol of each agent', () => {
  assert.equal(sharedEndpointFor('codex', gateway)?.baseUrl, gateway.baseUrl)
  assert.equal(sharedEndpointFor('claude', gateway)?.baseUrl, gateway.additionalEndpoints?.['anthropic-messages'])
  assert.equal(sharedEndpointFor('pi', gateway)?.protocol, 'responses')
  assert.equal(sharedEndpointFor('claude', { ...gateway, additionalEndpoints: undefined }), undefined)
  const messages = { ...gateway, protocol: 'anthropic-messages' as const, additionalEndpoints: undefined }
  assert.equal(sharedEndpointFor('dsh', messages), undefined)
  assert.equal(sharedEndpointFor('dsh', { ...messages, anthropicAuth: 'api-key' })?.protocol, 'anthropic-messages')
})

test('shared routes use the selected provider, its saved credential and catalog', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-shared-models-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const other = { ...gateway, id: 'other', apiKey: 'other-key' }
  await saveModelProviderSettings(dataDir, { activeId: other.id, followServerModel: false, providers: [gateway, other] })
  const config = await resolveSharedModelConfig(dataDir, 'claude', gateway.id)
  assert.equal(config?.providerId, gateway.id)
  assert.equal(config?.apiKey, gateway.apiKey)
  assert.equal(config?.baseUrl, gateway.additionalEndpoints?.['anthropic-messages'])
  assert.deepEqual(config?.models, gateway.models)
  assert.equal(await resolveSharedModelConfig(dataDir, 'claude', ''), null)
  assert.equal((await resolveCodexModelConfig(dataDir, {}, undefined, undefined, gateway.id)).apiKey, gateway.apiKey)
  const saved = await readFile(modelProvidersPath(dataDir), 'utf8')
  assert.ok(!saved.includes(gateway.apiKey))
  await writeFile(modelProvidersPath(dataDir), saved.replace('/anthropic', '/different'))
  await assert.rejects(resolveSharedModelConfig(dataDir, 'claude', gateway.id), /MODEL_PROVIDER_KEY_UNAVAILABLE/)
})

test('Anthropic and Chat Completions discovery and streaming probes use their own API contracts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'linksense-shared-probe-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const auth = { baseUrl: 'https://fixture.example/anthropic', protocol: 'anthropic-messages' as const,
    anthropicAuth: 'api-key' as const, apiKey: 'test-secret' }
  await discoverModelProviderModels(dir, auth, async (url, options) => {
    assert.equal(url, auth.baseUrl + '/v1/models')
    assert.equal(new Headers(options?.headers).get('x-api-key'), auth.apiKey)
    return Response.json({ data: [{ id: 'test-model' }] })
  })
  const messages = [
    { type: 'content_block_delta', delta: { type: 'text_delta', text: 'OK' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    { type: 'message_stop' },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('')
  const result = await probeModelProvider(dir, { ...auth, model: 'test-model' }, async (url, options) => {
    assert.equal(url, auth.baseUrl + '/v1/messages')
    assert.equal(new Headers(options?.headers).get('x-api-key'), auth.apiKey)
    return new Response(messages, { headers: { 'Content-Type': 'text/event-stream' } })
  })
  assert.equal(result, 'success')
  const chat = [{ delta: { content: 'OK' }, finish_reason: null }, { delta: {}, finish_reason: 'stop' }]
    .map(choice => `data: ${JSON.stringify({ choices: [choice] })}\n\n`).join('') + 'data: [DONE]\n\n'
  assert.equal(await probeModelProvider(dir, { baseUrl: gateway.baseUrl, protocol: 'chat-completions', model: 'test-model' },
    async url => {
      assert.equal(url, gateway.baseUrl + '/chat/completions')
      return new Response(chat, { headers: { 'Content-Type': 'text/event-stream' } })
    }), 'success')
})

test('Claude receives only the selected route credential and DSH writes credential references', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-shared-runtime-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  await saveModelProviderSettings(dataDir, { activeId: gateway.id, followServerModel: false, providers: [gateway] })
  const claude = await resolveSharedModelConfig(dataDir, 'claude', gateway.id)
  assert.ok(claude)
  const env = claudeProviderEnvironment(claude, claude.defaultModel, {
    ANTHROPIC_API_KEY: 'native-secret', ANTHROPIC_BASE_URL: 'https://different.example', CLAUDE_CODE_USE_BEDROCK: '1',
  })
  assert.equal(env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST, '1')
  assert.equal(env.ANTHROPIC_BASE_URL, claude.baseUrl)
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, gateway.apiKey)
  assert.equal(env.ANTHROPIC_API_KEY, '')
  assert.equal(env.CLAUDE_CODE_USE_BEDROCK, '')
  const anonymous = claudeProviderEnvironment({ ...claude, apiKey: '' }, claude.defaultModel, {
    ANTHROPIC_AUTH_TOKEN: 'native-secret',
  })
  assert.equal(anonymous.ANTHROPIC_AUTH_TOKEN, 'linksense-local')
  const dsh = await resolveSharedModelConfig(dataDir, 'dsh', gateway.id)
  assert.ok(dsh)
  const launch = await prepareDshSharedModel(dataDir, 'isolated-task', dsh)
  const patch = await readFile(launch.patchPath, 'utf8')
  assert.ok(!patch.includes(gateway.apiKey))
  assert.match(patch, /LINKSENSE_SHARED_MODEL_KEY/)
  assert.match(patch, /linksense-custom/)
})

test('adding a new protocol endpoint cannot reuse a previously saved secret without consent', () => {
  const existing = { activeId: gateway.id, followServerModel: false, providers: [{ ...gateway, additionalEndpoints: undefined }] }
  assert.throws(() => applyModelProviderInput(existing, {
    activeId: gateway.id, providers: [{ ...gateway, apiKey: undefined }],
  }), /MODEL_PROVIDER_ENDPOINT_CHANGED/)
})
