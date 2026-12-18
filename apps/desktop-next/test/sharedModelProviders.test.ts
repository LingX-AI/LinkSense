import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import type { ModelProviderConfig, ModelGatewayRoute } from '../src/shared/model-providers.ts'
import {
  applyModelProviderInput, discoverModelProviderModels, loadModelProviderSettings,
  modelProvidersPath, probeModelProvider, resolveCodexModelConfig,
  resolveModelProviderForGateway, resolveSharedModelConfig, resolveSharedRuntimeModelRequest, saveModelProviderSettings,
  summarizeModelProviders,
} from '../src/main/model-providers.ts'
import { DesktopCredentialStore } from '../src/main/local-credentials.ts'
import { claudeProviderEnvironment } from '../src/main/runtime/claude.ts'
import { prepareDshSharedModel } from '../src/main/dsh-shared-model.ts'

const gateway: ModelProviderConfig = {
  id: 'custom',
  name: 'Custom gateway',
  apiKey: 'fixture-key',
  baseUrl: 'https://gateway.example/v1',
  protocol: 'chat-completions',
  defaultModel: 'test-model',
  models: [{ id: 'test-model', name: 'Test', contextWindow: 64_000 }],
}

const route: ModelGatewayRoute = {
  url: 'http://127.0.0.1:4321/v1',
  issueToken: providerId => `gateway-token-${providerId}`,
}

test('every local agent uses the same provider through the local gateway regardless of upstream protocol', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-shared-models-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  await saveModelProviderSettings(dataDir, {
    activeId: gateway.id,
    providers: [gateway],
  })

  for (const agent of ['claude', 'pi', 'dsh'] as const) {
    const config = await resolveSharedModelConfig(dataDir, agent, gateway.id, route)
    assert.equal(config?.providerId, gateway.id)
    assert.equal(config?.baseUrl, route.url)
    assert.equal(config?.apiKey, 'gateway-token-custom')
    assert.equal(config?.protocol, agent === 'claude' ? 'anthropic-messages' : 'responses')
    assert.equal(config?.apiKey, route.issueToken(gateway.id))
    assert.equal(JSON.stringify(config).includes(gateway.apiKey), false)
  }
  await assert.rejects(resolveSharedModelConfig(dataDir, 'claude', '', route), /MODEL_PROVIDER_SELECTION_REQUIRED/)

  const codex = await resolveCodexModelConfig(
    dataDir,
    route,
    gateway.id,
  )
  assert.equal(codex.apiKey, 'gateway-token-custom')
  assert.match(codex.args.join('\n'), /base_url="http:\/\/127\.0\.0\.1:4321\/v1"/)
  assert.match(codex.args.join('\n'), /env_key="LINKSENSE_MODEL_API_KEY"/)
  assert.ok(codex.args.includes('web_search="disabled"'))
  assert.equal(codex.args.join(' ').includes(gateway.apiKey), false)

  const upstream = await resolveModelProviderForGateway(dataDir, gateway.id)
  assert.equal(upstream?.apiKey, gateway.apiKey)
  assert.equal('encryptedApiKey' in (upstream ?? {}), false)
})

test('an unavailable gateway never exposes an upstream key or activates a personal model', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'linksense-shared-unavailable-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await saveModelProviderSettings(dir, {
    activeId: gateway.id, providers: [{ ...gateway, protocol: 'responses' }],
  })
  await assert.rejects(resolveCodexModelConfig(dir, null), /MODEL_PROVIDER_INCOMPATIBLE/)
  await assert.rejects(resolveCodexModelConfig(dir, null, gateway.id), /MODEL_PROVIDER_INCOMPATIBLE/)
  await assert.rejects(resolveCodexModelConfig(dir, null, ''), /MODEL_PROVIDER_SELECTION_REQUIRED/)
  for (const agent of ['claude', 'pi', 'dsh']) {
    const request = { request_id: 'req', task_id: 'task', agent }
    await assert.rejects(resolveSharedRuntimeModelRequest(dir, 'req', request, null), /MODEL_PROVIDER_INCOMPATIBLE/)
    await assert.rejects(resolveSharedRuntimeModelRequest(dir, 'req', { ...request, provider_id: '' }, null), /MODEL_PROVIDER_SELECTION_REQUIRED/)
  }
})

test('a cached server preference cannot select an unconfigured model on an older manual provider', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'linksense-shared-manual-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await saveModelProviderSettings(dir, {
    activeId: gateway.id, providers: [{ ...gateway, models: [] }],
  })
  await writeFile(join(dir, 'server-model.json'), JSON.stringify({ model: 'unconfigured' }))
  const codex = await resolveCodexModelConfig(dir, route)
  assert.ok(codex.args.includes('model="test-model"'))
  assert.deepEqual(codex.catalog, [{ id: gateway.defaultModel, name: gateway.defaultModel }])
})

test('a saved Magpie port must still identify as Magpie before forwarding a task', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'linksense-shared-magpie-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await saveModelProviderSettings(dir, {
    activeId: gateway.id,
    providers: [{ ...gateway, protocol: 'responses', source: 'magpie', apiKey: '', baseUrl: route.url }],
  })
  let listener = 'magpie'
  const probe = t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    assert.equal(url, 'http://127.0.0.1:4321/api/hello')
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.headers, undefined)
    return Response.json({ name: listener })
  })
  assert.equal((await resolveModelProviderForGateway(dir, gateway.id))?.apiKey, 'magpie-linksense')
  listener = 'other'
  await assert.rejects(resolveModelProviderForGateway(dir, gateway.id), /MAGPIE_UNAVAILABLE/)
  assert.equal(probe.mock.callCount(), 2)
})

test('all upstream protocols are valid for Codex and Claude without per-agent endpoint fields', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-shared-protocols-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  for (const protocol of ['responses', 'chat-completions', 'anthropic-messages'] as const) {
    const current = { ...gateway, id: protocol, protocol }
    await saveModelProviderSettings(dataDir, {
      activeId: current.id,
      providers: [current],
    })
    const codex = await resolveCodexModelConfig(dataDir, route, current.id)
    assert.equal(codex.apiKey, `gateway-token-${protocol}`)
    assert.match(codex.args.join('\n'), /base_url="http:\/\/127\.0\.0\.1:4321\/v1"/)
    const claude = await resolveSharedModelConfig(dataDir, 'claude', current.id, route)
    assert.equal(claude?.protocol, 'anthropic-messages')
    assert.equal(claude?.baseUrl, route.url)
  }
})

test('Claude receives the gateway token and the selected model context window', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-shared-runtime-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  await saveModelProviderSettings(dataDir, {
    activeId: gateway.id,
    providers: [gateway],
  })
  const claude = await resolveSharedModelConfig(dataDir, 'claude', gateway.id, route)
  assert.ok(claude)
  const env = claudeProviderEnvironment(claude, claude.defaultModel, {
    ANTHROPIC_API_KEY: 'native-secret',
    ANTHROPIC_BASE_URL: 'https://different.example',
    ANTHROPIC_AUTH_TOKEN: 'native-token',
    CLAUDE_CODE_USE_BEDROCK: '1',
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: '999999',
  })
  assert.equal(env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST, '1')
  assert.equal(env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:4321')
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'gateway-token-custom')
  assert.equal(env.ANTHROPIC_API_KEY, '')
  assert.equal(env.CLAUDE_CODE_USE_BEDROCK, '')
  assert.equal(env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '64000')
})

test('DSH receives a Responses gateway route and never stores the upstream key', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-shared-dsh-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  await saveModelProviderSettings(dataDir, {
    activeId: gateway.id,
    providers: [gateway],
  })
  const dsh = await resolveSharedModelConfig(dataDir, 'dsh', gateway.id, route)
  assert.ok(dsh)
  const launch = await prepareDshSharedModel(dataDir, 'isolated-task', dsh)
  const patch = await readFile(launch.patchPath, 'utf8')
  assert.ok(!patch.includes(gateway.apiKey))
  assert.match(patch, /LINKSENSE_SHARED_MODEL_KEY/)
  assert.match(patch, /"api":"openai-responses"/)
  assert.match(patch, /"baseURL":"http:\/\/127\.0\.0\.1:4321\/v1"/)
})

test('legacy per-protocol endpoints stay hidden but preserve existing encrypted credentials', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-shared-legacy-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const legacy: ModelProviderConfig = {
    ...gateway,
    protocol: 'responses',
    baseUrl: 'https://gateway.example/v1',
    additionalEndpoints: { 'anthropic-messages': 'https://gateway.example/anthropic' },
  }
  const context = JSON.stringify(['linksense-desktop-provider-v2', legacy.id, [
    ['responses', legacy.baseUrl], ['chat-completions', null], ['anthropic-messages', 'https://gateway.example/anthropic'],
  ]])
  const encryptedApiKey = 'linksense-local:' + await new DesktopCredentialStore(dataDir).seal(legacy.apiKey, context)
  await writeFile(modelProvidersPath(dataDir), JSON.stringify({
    activeId: legacy.id,
    providers: [{ ...legacy, apiKey: undefined, encryptedApiKey }],
  }))
  const loaded = loadModelProviderSettings(dataDir)
  assert.deepEqual(loaded.providers[0]?.additionalEndpoints, legacy.additionalEndpoints)
  const summary = summarizeModelProviders(loaded)
  assert.equal('additionalEndpoints' in (summary.providers[0] ?? {}), false)
  assert.equal((await resolveModelProviderForGateway(dataDir, legacy.id))?.apiKey, legacy.apiKey)

  const renamed = applyModelProviderInput(loaded, {
    activeId: legacy.id,
    providers: [{ ...summary.providers[0], name: 'Renamed' }],
  })
  assert.deepEqual(renamed.providers[0]?.additionalEndpoints, legacy.additionalEndpoints)
  await saveModelProviderSettings(dataDir, renamed)
  assert.equal((await resolveModelProviderForGateway(dataDir, legacy.id))?.apiKey, legacy.apiKey)

  assert.throws(() => applyModelProviderInput(loaded, {
    activeId: legacy.id,
    providers: [{ ...summary.providers[0], protocol: 'chat-completions' }],
  }), /MODEL_PROVIDER_ENDPOINT_CHANGED/)

  const changed = applyModelProviderInput(loaded, {
    activeId: legacy.id,
    providers: [{
      ...summary.providers[0],
      protocol: 'chat-completions',
      apiKey: 'replacement-key',
    }],
  })
  assert.equal(changed.providers[0]?.additionalEndpoints, undefined)
})

test('Anthropic and Chat Completions discovery and streaming probes use their own API contracts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'linksense-shared-probe-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const auth = {
    baseUrl: 'https://fixture.example/anthropic',
    protocol: 'anthropic-messages' as const,
    anthropicAuth: 'api-key' as const,
    apiKey: 'test-secret',
  }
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
  const chat = [
    { delta: { content: 'OK' }, finish_reason: null },
    { delta: {}, finish_reason: 'stop' },
  ].map(choice => `data: ${JSON.stringify({ choices: [choice] })}\n\n`).join('') + 'data: [DONE]\n\n'
  assert.equal(await probeModelProvider(
    dir,
    { baseUrl: gateway.baseUrl, protocol: 'chat-completions', model: 'test-model' },
    async url => {
      assert.equal(url, gateway.baseUrl + '/chat/completions')
      return new Response(chat, { headers: { 'Content-Type': 'text/event-stream' } })
    },
  ), 'success')
})

test('changing a saved provider endpoint or protocol cannot reuse its stored key', async () => {
  const existing = {
    activeId: gateway.id,
    providers: [{ ...gateway, protocol: 'responses' as const }],
  }
  assert.throws(() => applyModelProviderInput(existing, {
    activeId: gateway.id,
    providers: [{ ...gateway, protocol: 'chat-completions', apiKey: undefined }],
  }), /MODEL_PROVIDER_ENDPOINT_CHANGED/)
  assert.throws(() => applyModelProviderInput(existing, {
    activeId: gateway.id,
    providers: [{ ...gateway, protocol: 'responses', baseUrl: 'https://other.example/v1', apiKey: undefined }],
  }), /MODEL_PROVIDER_ENDPOINT_CHANGED/)
  assert.equal(applyModelProviderInput(existing, {
    activeId: gateway.id,
    providers: [{ ...gateway, protocol: 'chat-completions', apiKey: '' }],
  }).providers[0]?.apiKey, '')
})

test('four agents require a provider and never fall back to personal models, including a legacy native chat', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'linksense-provider-required-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const agent of ['codex', 'claude', 'pi', 'dsh'] as const) {
    await assert.rejects(resolveSharedModelConfig(dir, agent, undefined, route), /MODEL_PROVIDER_REQUIRED/)
  }
  await saveModelProviderSettings(dir, { activeId: null, providers: [gateway] })
  for (const agent of ['codex', 'claude', 'pi', 'dsh'] as const) {
    assert.equal((await resolveSharedModelConfig(dir, agent, undefined, route)).providerId, gateway.id)
    await assert.rejects(resolveSharedModelConfig(dir, agent, '', route), /MODEL_PROVIDER_SELECTION_REQUIRED/)
    await assert.rejects(resolveSharedModelConfig(dir, agent, 'deleted', route), /MODEL_PROVIDER_INCOMPATIBLE/)
  }
})
