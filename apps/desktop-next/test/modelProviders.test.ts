import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

import {
  applyModelProviderInput,
  codexModelOverrides,
  codexModelConfigSchema,
  codexModelEnvironment,
  resolveRuntimeModelRequest,
  discoverModelProviderModels,
  localMagpieUrl,
  loadModelProviderSettings,
  modelProvidersPath,
  resolveCodexModelConfig,
  saveModelProviderSettings,
  summarizeModelProviders,
} from '../src/main/model-providers.ts'
import {
  relayTransitionRequiresCoreRestart,
  saveServerModel,
} from '../src/main/server-model.ts'
import { checkForUpdate, compareVersions } from '../src/main/updates.ts'

const provider = {
  id: 'magpie',
  name: 'Magpie',
  baseUrl: 'http://10.0.0.1:3425/v1',
  apiKey: 'sk-secret',
  defaultModel: 'workbuddy-ai/deepseek-v4.1-flash',
  models: [{ id: 'workbuddy-ai/deepseek-v4.1-flash', name: 'DeepSeek' }],
}

async function isolatedSettings(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'linksense-providers-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

function fakeStorage() {
  const entries = new Map<string, string>()
  return {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    async encryptStringAsync(value: string) {
      const handle = randomBytes(32)
      entries.set(handle.toString('hex'), value)
      return handle
    },
    async decryptStringAsync(handle: Buffer) {
      const result = entries.get(handle.toString('hex'))
      if (!result) throw new Error('Unavailable')
      return { result, shouldReEncrypt: false }
    },
  }
}

test('model discovery and saved providers never reuse an omitted key for a different endpoint', async t => {
  const dataDir = await isolatedSettings(t)
  const existing = { activeId: provider.id, followServerModel: false, providers: [provider] }
  await writeFile(modelProvidersPath(dataDir), JSON.stringify(existing))
  for (const baseUrl of ['https://other.example/v1', provider.baseUrl + '/other']) {
    let contacted = false
    await assert.rejects(discoverModelProviderModels(dataDir, { baseUrl, providerId: provider.id }, async () => {
      contacted = true
      return Response.json({ data: [{ id: 'irrelevant' }] })
    }), /MODEL_PROVIDER_ENDPOINT_CHANGED/)
    assert.equal(contacted, false)
    assert.throws(() => applyModelProviderInput(existing, {
      activeId: provider.id,
      providers: [{ ...provider, apiKey: undefined, baseUrl }],
    }), /MODEL_PROVIDER_ENDPOINT_CHANGED/)
    const next = applyModelProviderInput(existing, {
      activeId: provider.id,
      providers: [{ ...provider, baseUrl, apiKey: '' }],
    })
    assert.equal(next.providers[0]?.apiKey, '')
  }
})

test('legacy keys stay usable and a normal save protects them with the provider and endpoint bound', async t => {
  const dataDir = await isolatedSettings(t)
  const storage = fakeStorage()
  const file = modelProvidersPath(dataDir)
  await writeFile(file, JSON.stringify({ activeId: provider.id, providers: [provider] }))
  assert.equal((await resolveCodexModelConfig(dataDir, {}, storage)).apiKey, provider.apiKey)
  const initial = loadModelProviderSettings(dataDir)
  const next = applyModelProviderInput(initial, {
    activeId: provider.id, providers: [{ ...provider, apiKey: undefined }],
  })
  await saveModelProviderSettings(dataDir, next, storage)
  const saved = await readFile(file, 'utf8')
  assert.ok(!saved.includes(provider.apiKey))
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  const details = loadModelProviderSettings(dataDir)
  const summary = summarizeModelProviders(details)
  assert.equal(summary.providers[0]?.apiKeyConfigured, true)
  assert.equal('encryptedApiKey' in summary.providers[0], false)
  const config = await resolveCodexModelConfig(dataDir, {}, storage)
  assert.equal(config.apiKey, provider.apiKey)
  assert.ok(!config.args.join(' ').includes(provider.apiKey))
  assert.ok(config.args.join(' ').includes('LINKSENSE_MODEL_API_KEY'))
  const normalizedUrl = provider.baseUrl + '/'
  const models = await discoverModelProviderModels(dataDir, { providerId: provider.id, baseUrl: normalizedUrl }, async (url, options) => {
    assert.equal(url, provider.baseUrl + '/models')
    assert.equal(options?.redirect, 'error')
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer ' + provider.apiKey)
    return Response.json({ data: [{ id: 'test-model' }] })
  }, storage)
  assert.equal(models[0].id, 'test-model')
  await saveModelProviderSettings(dataDir, applyModelProviderInput(details, {
    activeId: provider.id, providers: [{ ...provider, apiKey: undefined, name: 'Renamed' }],
  }), storage)
  assert.equal((await resolveCodexModelConfig(dataDir, {}, storage)).apiKey, provider.apiKey)
  await writeFile(file, saved.replace(provider.baseUrl, 'https://different.example/v1'))
  await assert.rejects(resolveCodexModelConfig(dataDir, {}, storage), /MODEL_PROVIDER_KEY_UNAVAILABLE/)
})

test('a locked keychain cannot erase the last usable settings or leak provider errors', async t => {
  const dataDir = await isolatedSettings(t)
  const file = modelProvidersPath(dataDir)
  const settings = { activeId: provider.id, followServerModel: false, providers: [provider] }
  const storage = fakeStorage()
  await saveModelProviderSettings(dataDir, settings, storage)
  const before = await readFile(file, 'utf8')
  const locked = { ...storage, isAsyncEncryptionAvailable: async () => false }
  await assert.rejects(saveModelProviderSettings(dataDir, settings, locked), /MODEL_PROVIDER_KEY_UNAVAILABLE/)
  await assert.rejects(resolveCodexModelConfig(dataDir, {}, locked), /MODEL_PROVIDER_KEY_UNAVAILABLE/)
  await assert.rejects(resolveCodexModelConfig(dataDir, {}, {
    ...storage,
    decryptStringAsync: async () => { throw new Error('private OS detail') },
  }), { message: 'MODEL_PROVIDER_KEY_UNAVAILABLE' })
  assert.equal(await readFile(file, 'utf8'), before)
})

test('Core only resolves credentials for a matching Codex worker and the worker isolates its child environment', async t => {
  const dataDir = await isolatedSettings(t)
  const storage = fakeStorage()
  await saveModelProviderSettings(dataDir, {
    activeId: provider.id, followServerModel: true, providers: [provider],
  }, storage)
  const request = { agent: 'codex', task_id: 'task', request_id: 'message' }
  for (const params of [
    { ...request, agent: 'claude' }, { ...request, task_id: '' },
    { ...request, request_id: 'other' }, { ...request, baseUrl: 'https://different.example' },
  ]) {
    await assert.rejects(resolveRuntimeModelRequest(dataDir, 'message', params, null, storage), /Invalid model/)
  }
  const env = { LINKSENSE_MODEL_RELAY_TOKEN: 'old', LINKSENSE_MODEL_API_KEY: 'old' }
  const local = await resolveRuntimeModelRequest(dataDir, 'message', request, null, storage)
  assert.deepEqual(local.catalog, provider.models)
  assert.deepEqual(codexModelEnvironment(local, env), { LINKSENSE_MODEL_API_KEY: provider.apiKey })
  assert.equal(env.LINKSENSE_MODEL_API_KEY, 'old')
  const relay = { url: 'http://127.0.0.1:3210/v1', token: 'relay-token' }
  saveServerModel(dataDir, 'server-model')
  const server = await resolveRuntimeModelRequest(dataDir, 'message', request, relay, {
    ...storage, isAsyncEncryptionAvailable: async () => false,
  })
  assert.deepEqual(server.catalog, [{ id: 'server-model', name: 'server-model' }])
  const models = [{ id: 'server-model', name: 'Team model' }, { id: 'another', name: 'Other' }]
  const session = await resolveRuntimeModelRequest(dataDir, 'message', request, relay, storage, models)
  assert.deepEqual(session.catalog, models)
  assert.deepEqual(codexModelEnvironment(server, env), { LINKSENSE_MODEL_RELAY_TOKEN: relay.token })
  assert.equal(server.args.join(' ').includes(relay.token), false)
})

test('unreadable provider settings cannot be silently replaced by empty settings', async t => {
  const dataDir = await isolatedSettings(t)
  const file = modelProvidersPath(dataDir)
  await writeFile(file, '{')
  assert.throws(() => loadModelProviderSettings(dataDir), /MODEL_PROVIDER_SETTINGS_UNREADABLE/)
  assert.equal(await readFile(file, 'utf8'), '{')
})

test('codexModelOverrides selects the provider, model and env key', () => {
  assert.deepEqual(codexModelOverrides(provider), [
    'model_provider="magpie"',
    'model_providers.magpie={name="Magpie",base_url="http://10.0.0.1:3425/v1",wire_api="responses",requires_openai_auth=false,env_key="LINKSENSE_MODEL_API_KEY"}',
    'model="workbuddy-ai/deepseek-v4.1-flash"',
  ])
})

test('codexModelOverrides omits the env key and model when unset', () => {
  const args = codexModelOverrides({ ...provider, apiKey: '', defaultModel: '' })
  assert.ok(!args.join('\n').includes('env_key'))
  assert.ok(!args.some((arg) => arg.startsWith('model=')))
})

test('summarizeModelProviders never exposes the API key', () => {
  const summary = summarizeModelProviders({ activeId: 'magpie', providers: [provider] })
  assert.equal(summary.providers[0]?.apiKeyConfigured, true)
  assert.ok(!('apiKey' in (summary.providers[0] as object)))
})

test('applyModelProviderInput keeps a stored key when the caller omits it', () => {
  const next = applyModelProviderInput(
    { activeId: 'magpie', providers: [provider] },
    {
      activeId: 'magpie',
      providers: [
        {
          id: 'magpie',
          name: 'Magpie',
          baseUrl: 'http://10.0.0.1:3425/v1',
          defaultModel: provider.defaultModel,
          models: provider.models,
        },
      ],
    },
  )
  assert.equal(next.providers[0]?.apiKey, 'sk-secret')
})

test('applyModelProviderInput rejects invalid provider ids and URLs', () => {
  const base = { activeId: null, providers: [] }
  assert.throws(
    () =>
      applyModelProviderInput(base, {
        activeId: null,
        providers: [{ id: 'bad.id', name: 'x', baseUrl: 'https://x.test/v1', defaultModel: '', models: [] }],
      }),
    /provider id/,
  )
  assert.throws(
    () =>
      applyModelProviderInput(base, {
        activeId: null,
        providers: [{ id: 'ok', name: 'x', baseUrl: 'ftp://x.test', defaultModel: '', models: [] }],
      }),
    /http/,
  )
})

test('settings round-trip to disk with owner-only permissions', async t => {
  const dataDir = await isolatedSettings(t)
  const storage = fakeStorage()
  await saveModelProviderSettings(dataDir, {
    activeId: 'magpie',
    followServerModel: false,
    providers: [provider],
  }, storage)
  const raw = await readFile(modelProvidersPath(dataDir), 'utf8')
  assert.match(raw, /workbuddy-ai\/deepseek-v4\.1-flash/)
  const loaded = loadModelProviderSettings(dataDir)
  assert.equal(loaded.activeId, 'magpie')
  assert.equal(loaded.followServerModel, false)
})

test('older settings default to following the server model', async t => {
  const dataDir = await isolatedSettings(t)
  await writeFile(
    modelProvidersPath(dataDir),
    JSON.stringify({ activeId: 'magpie', providers: [provider] }),
  )
  assert.equal(loadModelProviderSettings(dataDir).followServerModel, true)
})

test('followServerModel is explicit in the summary and input merge', () => {
  const kept = applyModelProviderInput(
    { activeId: 'magpie', followServerModel: true, providers: [provider] },
    { activeId: 'magpie', providers: [] },
  )
  assert.equal(kept.followServerModel, true)
  const changed = applyModelProviderInput(
    { activeId: 'magpie', followServerModel: true, providers: [provider] },
    { activeId: 'magpie', followServerModel: false, providers: [] },
  )
  assert.equal(changed.followServerModel, false)
  assert.equal(
    summarizeModelProviders(changed).followServerModel,
    false,
  )
})

test('resolveCodexModelConfig follows the cached server model and falls back when unserved', async t => {
  const dataDir = await isolatedSettings(t)
  const storage = fakeStorage()
  await saveModelProviderSettings(dataDir, {
    activeId: 'magpie',
    followServerModel: true,
    providers: [
      {
        ...provider,
        models: [
          { id: 'workbuddy-ai/deepseek-v4.1-flash', name: 'DeepSeek' },
          { id: 'server-model', name: 'Server Model' },
        ],
      },
    ],
  }, storage)
  saveServerModel(dataDir, 'server-model')
  assert.ok(
    (await resolveCodexModelConfig(dataDir, {}, storage)).args.includes('model="server-model"'),
  )

  saveServerModel(dataDir, 'not-served')
  assert.ok(
    (await resolveCodexModelConfig(dataDir, {}, storage)).args.includes(
      'model="workbuddy-ai/deepseek-v4.1-flash"',
    ),
  )
})

test('resolveCodexModelConfig honors the provider override and no-provider server model', async t => {
  const dataDir = await isolatedSettings(t)
  const storage = fakeStorage()
  await saveModelProviderSettings(dataDir, {
    activeId: 'magpie',
    followServerModel: false,
    providers: [provider],
  }, storage)
  saveServerModel(dataDir, 'server-model')
  assert.ok(
    (await resolveCodexModelConfig(dataDir, {}, storage)).args.includes(
      'model="workbuddy-ai/deepseek-v4.1-flash"',
    ),
  )

  await saveModelProviderSettings(dataDir, {
    activeId: null,
    followServerModel: true,
    providers: [],
  }, storage)
  assert.deepEqual(await resolveCodexModelConfig(dataDir), {
    args: ['model="server-model"'],
    apiKey: null,
  })
})

test('resolveCodexModelConfig prefers the local relay for a server model', async t => {
  const dataDir = await isolatedSettings(t)
  const storage = fakeStorage()
  await saveModelProviderSettings(dataDir, {
    activeId: 'magpie',
    followServerModel: true,
    providers: [provider],
  }, storage)
  saveServerModel(dataDir, 'server-model')
  const result = await resolveCodexModelConfig(dataDir, {
    LINKSENSE_MODEL_RELAY_URL: 'http://127.0.0.1:3210/v1',
    LINKSENSE_MODEL_RELAY_TOKEN: 'relay-token',
  }, storage)
  assert.equal(result.apiKey, null)
  assert.equal(result.relayToken, 'relay-token')
  assert.deepEqual(result.args, [
    'model_provider="linksense_server"',
    'model_providers.linksense_server={name="LinkSense",base_url="http://127.0.0.1:3210/v1",wire_api="responses",requires_openai_auth=false,env_key="LINKSENSE_MODEL_RELAY_TOKEN"}',
    'model="server-model"',
    'web_search="disabled"',
  ])
})

test('resolveCodexModelConfig ignores the relay when the provider override is off', async t => {
  const dataDir = await isolatedSettings(t)
  const storage = fakeStorage()
  await saveModelProviderSettings(dataDir, {
    activeId: 'magpie',
    followServerModel: false,
    providers: [provider],
  }, storage)
  saveServerModel(dataDir, 'server-model')
  const result = await resolveCodexModelConfig(dataDir, {
    LINKSENSE_MODEL_RELAY_URL: 'http://127.0.0.1:3210/v1',
    LINKSENSE_MODEL_RELAY_TOKEN: 'relay-token',
  }, storage)
  assert.equal(result.apiKey, 'sk-secret')
  assert.ok(result.args.includes('model="workbuddy-ai/deepseek-v4.1-flash"'))
})

test('relay transitions restart the local core, while pure-local tasks do not', () => {
  assert.equal(relayTransitionRequiresCoreRestart(false, false), false)
  assert.equal(relayTransitionRequiresCoreRestart(true, false), true)
  assert.equal(relayTransitionRequiresCoreRestart(false, true), true)
  assert.equal(relayTransitionRequiresCoreRestart(true, true), true)
})

test('discoverModelProviderModels maps an OpenAI-compatible model list', async t => {
  const dataDir = await isolatedSettings(t)
  const models = await discoverModelProviderModels(
    dataDir,
    { baseUrl: 'https://api.example.com/v1', apiKey: 'k' },
    async () => Response.json({
      data: [
        { id: 'model-a', name: 'Model A' },
        { id: 'model-b' },
        { id: 'model-a', name: 'Duplicate' },
      ],
    }),
  )
  assert.deepEqual(models, [
    { id: 'model-a', name: 'Model A' },
    { id: 'model-b', name: 'model-b' },
  ])
})

test('discoverModelProviderModels surfaces HTTP and empty-list failures', async t => {
  const dataDir = await isolatedSettings(t)
  await assert.rejects(
    discoverModelProviderModels(
      dataDir,
      { baseUrl: 'https://api.example.com/v1' },
      async () => new Response(null, { status: 401 }),
    ),
    /401/,
  )
  await assert.rejects(
    discoverModelProviderModels(
      dataDir,
      { baseUrl: 'https://api.example.com/v1' },
      async () => Response.json({ data: [] }),
    ),
    /no models/,
  )
})

test('compareVersions orders semantic versions', () => {
  assert.ok(compareVersions('0.2.0', '0.1.9') > 0)
  assert.equal(compareVersions('v0.1.0', '0.1.0'), 0)
  assert.ok(compareVersions('0.1.0', '0.1.1') < 0)
})

const mac = { platform: 'darwin', arch: 'arm64' } as const
function release(version: string, name = `LinkSense-${version}-arm64.dmg`) {
  return {
    tag_name: `desktop-v${version}`,
    draft: false,
    prerelease: false,
    published_at: '2026-11-30T00:00:00Z',
    html_url: 'https://invalid.example/redirect',
    assets: [{ name, state: 'uploaded', size: 1024 }],
  }
}

test('checkForUpdate chooses the highest published compatible desktop release and pins its page', async () => {
  const requests: string[] = []
  const result = await checkForUpdate('0.1.0', async (url, options) => {
    requests.push(String(url))
    assert.equal(options?.redirect, 'error')
    assert.ok(options?.signal)
    if (requests.length === 1) return Response.json([
      { ...release('99.0.0'), tag_name: 'v99.0.0' },
      release('0.1.9'),
    ], { headers: { Link: '<https://invalid.example/page>; rel="next"' } })
    return Response.json([release('0.2.0', 'LinkSense-0.2.0-arm64.zip'), release('0.1.10')])
  }, mac)
  assert.deepEqual(requests, [1, 2].map(page =>
    `https://api.github.com/repos/LingX-AI/linksense/releases?per_page=100&page=${page}`))
  assert.equal(result.available, true)
  assert.equal(result.latestVersion, '0.2.0')
  assert.equal(result.releaseUrl, 'https://github.com/LingX-AI/linksense/releases/tag/desktop-v0.2.0')
  assert.equal(result.error, null)
})

test('Web, prerelease, draft, unpublished, malformed and missing or incompatible assets are not updates', async () => {
  const candidate = release('0.3.0')
  const result = await checkForUpdate('0.1.0', async () => Response.json([
    { ...candidate, tag_name: 'v0.3.0' },
    { ...candidate, draft: true },
    { ...candidate, prerelease: true },
    { ...candidate, published_at: null },
    { ...candidate, assets: [] },
    { ...candidate, assets: [{ ...candidate.assets[0], state: 'open' }] },
    { ...candidate, assets: [{ ...candidate.assets[0], size: 0 }] },
    release('0.3.0', 'LinkSense-0.3.0-x64.dmg'),
    release('0.3.0', 'LinkSense-0.2.0-arm64.dmg'),
    release('0.3.0', 'LinkSense-0.3.0-arm64.dmg.exe'),
    release('0.3.0-alpha'), release('0.3.0?offline'), release('0.03.0'),
  ]), mac)
  assert.deepEqual(result, {
    currentVersion: '0.1.0', latestVersion: null, releaseUrl: null, available: false, error: null,
  })
})

test('Windows x64 only offers an uploaded installer of the same release and architecture', async () => {
  const setup = (version: string) => release(version, `LinkSense-${version}-x64.exe`)
  const result = await checkForUpdate('0.1.0', async () => Response.json([
    setup('0.2.0'), release('0.4.0'), release('0.5.0', 'LinkSense-0.5.0-arm64.exe'),
    release('0.6.0', 'LinkSense-0.6.0-x64.zip'), release('0.7.0', 'LinkSense-0.6.0-x64.exe'),
    { ...setup('0.8.0'), draft: true }, { ...setup('0.9.0'), prerelease: true },
  ]), { platform: 'win32', arch: 'x64' })
  assert.equal(result.latestVersion, '0.2.0')
  assert.equal(result.available, true)
  assert.equal(result.releaseUrl, 'https://github.com/LingX-AI/linksense/releases/tag/desktop-v0.2.0')
})

test('no upgrade or download for older versions or unsupported platforms', async () => {
  const result = await checkForUpdate('0.3.0', async () => Response.json([release('0.1.0')]), mac)
  assert.equal(result.available, false)
  assert.equal(result.latestVersion, '0.1.0')
  assert.equal(result.releaseUrl, null)
  const unsupported = await checkForUpdate('0.1.0', async () => {
    assert.fail('no matching platform')
  }, { platform: 'linux', arch: 'arm64' })
  assert.equal(unsupported.available, false)
  assert.equal(unsupported.latestVersion, null)
  assert.equal(unsupported.error, null)
})

test('invalid responses and network errors fail closed without exposing server text', async () => {
  for (const response of [Response.json({}), new Response(null, { status: 403 }), null]) {
    const result = await checkForUpdate('0.1.0', async () => {
      if (!response) throw new Error('private network details')
      return response
    }, mac)
    assert.equal(result.available, false)
    assert.equal(result.releaseUrl, null)
    assert.equal(result.error, 'UPDATE_CHECK_FAILED')
  }
})

test('desktop release pagination is bounded and shares a single timeout', async () => {
  const signals = new Set<AbortSignal>()
  let calls = 0
  const result = await checkForUpdate('0.1.0', async (_url, options) => {
    calls++
    if (options?.signal) signals.add(options.signal)
    return Response.json([], { headers: { Link: '<https://invalid.example/>; rel="next"' } })
  }, mac)
  assert.equal(signals.size, 1)
  assert.equal(calls, 3)
  assert.equal(result.error, 'UPDATE_CHECK_FAILED')
  assert.equal(result.available, false)
})

const discoveryEndpoint = { baseUrl: 'https://provider.example/v1' }

test('Magpie is verified on loopback, uses its public app ID and never inherits another provider key', async t => {
  const dataDir = await isolatedSettings(t)
  const file = join(dataDir, 'settings.json')
  await writeFile(file, JSON.stringify({ port: 12348, host: 'other.example' }))
  const baseUrl = 'http://127.0.0.1:12348/v1'
  const hits: string[] = []
  const fetcher: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect, 'error')
    const address = String(url)
    hits.push(address)
    if (address.endsWith('/api/hello')) {
      assert.equal(new Headers(init.headers).has('authorization'), false)
      return Response.json({ name: 'magpie', version: '1.2' })
    }
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer magpie-linksense')
    return Response.json({ data: [{ id: 'team/chat' }] })
  }
  assert.equal(await localMagpieUrl(file, fetcher), baseUrl)
  const endpoint = { source: 'magpie', baseUrl }
  assert.deepEqual(await discoverModelProviderModels(dataDir, endpoint, fetcher), [{ id: 'team/chat', name: 'team/chat' }])
  assert.deepEqual(hits, ['http://127.0.0.1:12348/api/hello', 'http://127.0.0.1:12348/api/hello', baseUrl + '/models'])
  for (const invalid of [{ baseUrl: 'https://other.example/v1' }, { apiKey: 'unused' }, { providerId: 'existing' }]) {
    await assert.rejects(discoverModelProviderModels(dataDir, { ...endpoint, ...invalid }, fetcher))
  }
  assert.equal(hits.length, 3)
  await assert.rejects(discoverModelProviderModels(dataDir, endpoint, async () => Response.json({ name: 'other' })), /MAGPIE_UNAVAILABLE/)
  assert.equal(await localMagpieUrl(file, async () => Response.json({ name: 'other' })), null)
  await writeFile(file, '{"port":70000}')
  assert.equal(await localMagpieUrl(file, fetcher), null)
  assert.equal(hits.length, 3)
  const input = { ...provider, ...endpoint, apiKey: '' }
  const settings = applyModelProviderInput(loadModelProviderSettings(dataDir), { activeId: input.id, providers: [input] })
  await saveModelProviderSettings(dataDir, settings, fakeStorage())
  const summary = summarizeModelProviders(loadModelProviderSettings(dataDir)).providers[0]
  assert.equal(summary.source, 'magpie')
  assert.equal(summary.apiKeyConfigured, false)
  assert.throws(() => applyModelProviderInput(settings, { activeId: input.id, providers: [{ ...input, baseUrl: 'https://other.example' }] }))
})

test('reopening Magpie refreshes selected models, excludes disabled choices and refuses a missing default', async t => {
  const dataDir = await isolatedSettings(t)
  const input = {
    ...provider, source: 'magpie', baseUrl: 'http://127.0.0.1:3425/v1', apiKey: '',
    defaultModel: 'chosen', models: [{ id: 'chosen', name: 'Old' }, { id: 'removed', name: 'Removed' }],
  }
  const settings = applyModelProviderInput(loadModelProviderSettings(dataDir), { activeId: input.id, providers: [input] })
  await saveModelProviderSettings(dataDir, settings, fakeStorage())
  const data = [{ id: 'chosen', display_name: 'New', context_window: 128000 }, { id: 'extra' }]
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/api/hello')) return Response.json({ name: 'magpie' })
    return Response.json({ data })
  })
  const config = await resolveCodexModelConfig(dataDir, {})
  assert.deepEqual(config.catalog, [{ id: 'chosen', name: 'New', contextWindow: 128000 }])
  assert.equal(config.apiKey, 'magpie-linksense')
  data.shift()
  await assert.rejects(resolveCodexModelConfig(dataDir, {}), /MAGPIE_MODEL_MISSING/)
  assert.equal(loadModelProviderSettings(dataDir).providers[0].models.length, 2)
})

test('Magpie and DeepSeek report image input and reasoning options in different formats', async () => {
  const models = await discoverModelProviderModels('', discoveryEndpoint, async () => Response.json({ data: [
    { id: 'vendor/deepseek', display_name: 'DS', modalities: { input: ['text', 'image'] }, context_window: 128000,
      reasoning_levels: ['none', 'low', 'high', 'high', 'max'] },
    { id: 'vendor/other', supported_reasoning_levels: [{ effort: 'high' }, { effort: 'max' }] },
    { id: 'deepseek-flash', name: 'Flash', input_modalities: ['text'], max_output_tokens: 8192,
      effort: { supported_levels: ['high', 'max'], default_level: 'max' } },
    { id: 'no-hints', modalities: { input: [3] }, reasoning_levels: [null, {}, 'bad option'] },
    { id: 'not-chat', kind: 'embedding' },
  ] }))
  assert.deepEqual(models, [
    { id: 'vendor/deepseek', name: 'DS', contextWindow: 128000, supportsImageInput: true,
      reasoning: { levels: ['none', 'low', 'high', 'max'] } },
    { id: 'vendor/other', name: 'vendor/other', reasoning: { levels: ['high', 'max'] } },
    { id: 'deepseek-flash', name: 'Flash', maxOutputTokens: 8192, supportsImageInput: false,
      reasoning: { levels: ['high', 'max'], defaultLevel: 'max' } },
    { id: 'no-hints', name: 'no-hints' },
  ])
})

test('discovery maps explicit capability metadata while omitting unknown or malformed values', async () => {
  const models = await discoverModelProviderModels('', discoveryEndpoint, async () => Response.json({
    data: [
      { id: 'router/alpha', object: 'model', name: 'Alpha', top_provider: { context_length: 128_000, max_completion_tokens: 8_192 },
        architecture: { input_modalities: ['text', 'image'] } },
      { id: ' router/alpha ', name: 'Ignored duplicate' },
      { id: 'local:beta', display_name: ' Custom name ', name: 'Internal', max_model_len: 32_000, context_window: 16_000,
        supports_image_input: false, capabilities: { image_input: { supported: true } }, max_output_tokens: 2_048,
        top_provider: { max_completion_tokens: 4_096 }, ignored: 'not part of the catalog' },
      { id: 'delta', max_input_tokens: 64_000, capabilities: { image_input: { supported: true } } },
      { id: 'text-only', context_length: 48_000, architecture: { input_modalities: ['text'] } },
      { id: 'fallback', max_context_length: 96_000, name: 'Fallback', display_name: ' ' },
      { id: 'range', max_model_len: -1, context_window: 8_192, max_output_tokens: 1.5 },
      { id: 'vision-1M', context_length: null, max_output_tokens: 0, supports_image_input: null },
      { id: 'invalid-modalities', architecture: { input_modalities: ['image', ...Array(20_000).fill(0)] } },
      { id: 'invalid-metadata', max_context_length: Number.MAX_SAFE_INTEGER + 1, supports_image_input: 'false',
        architecture: { input_modalities: [] }, top_provider: { max_completion_tokens: '4096' } },
      null, 'plain', {}, { id: '' }, { id: 'bad id' }, { id: 42 }, { id: 'not-a-model', object: 'file' },
    ],
  }))
  assert.deepEqual(models, [
    { id: 'router/alpha', name: 'Alpha', contextWindow: 128_000, supportsImageInput: true, maxOutputTokens: 8_192 },
    { id: 'local:beta', name: 'Custom name', contextWindow: 32_000, supportsImageInput: false, maxOutputTokens: 2_048 },
    { id: 'delta', name: 'delta', contextWindow: 64_000, supportsImageInput: true },
    { id: 'text-only', name: 'text-only', contextWindow: 48_000, supportsImageInput: false },
    { id: 'fallback', name: 'Fallback', contextWindow: 96_000 },
    { id: 'range', name: 'range', contextWindow: 8_192 },
    { id: 'vision-1M', name: 'vision-1M' },
    { id: 'invalid-modalities', name: 'invalid-modalities' },
    { id: 'invalid-metadata', name: 'invalid-metadata' },
  ])
})

test('provider metadata survives discovery, save, restart, IPC summary and the worker catalog without changing args', async t => {
  const dataDir = await isolatedSettings(t)
  const storage = fakeStorage()
  const model = { id: 'custom/chat', name: 'Custom', contextWindow: 64_000, supportsImageInput: false, maxOutputTokens: 4_096 }
  const discovered = await discoverModelProviderModels(dataDir, discoveryEndpoint, async () => Response.json({
    data: [{ id: 'custom/chat', display_name: 'Custom', context_window: 64_000, supports_image_input: false, max_output_tokens: 4_096 }],
  }))
  assert.deepEqual(discovered, [model])
  const stored = { ...provider, defaultModel: model.id, models: [...discovered, ...provider.models] }
  const settings = applyModelProviderInput(loadModelProviderSettings(dataDir), {
    activeId: provider.id, followServerModel: false, providers: [stored],
  })
  await saveModelProviderSettings(dataDir, settings, storage)
  const loaded = loadModelProviderSettings(dataDir)
  const summary = summarizeModelProviders(loaded)
  assert.deepEqual(summary.providers[0]?.models, stored.models)
  assert.ok(!JSON.stringify(summary).includes(provider.apiKey))
  const runtime = codexModelConfigSchema.parse(await resolveCodexModelConfig(dataDir, {}, storage))
  assert.deepEqual(runtime.catalog, stored.models)
  assert.deepEqual(runtime.args, codexModelOverrides(stored))
  await saveModelProviderSettings(dataDir, applyModelProviderInput(loaded, {
    ...summary, providers: [{ ...summary.providers[0], defaultModel: 'manual' }],
  }), storage)
  const manual = codexModelConfigSchema.parse(await resolveCodexModelConfig(dataDir, {}, storage))
  assert.deepEqual(manual.catalog, [{ id: 'manual', name: 'manual' }, ...stored.models])
})

test('invalid capability values are refused on save and at the worker boundary', () => {
  for (const patch of [{ contextWindow: -1 }, { maxOutputTokens: 1.5 }, { supportsImageInput: 'false' }]) {
    const models = [{ id: 'chat', name: 'Chat', ...patch }]
    assert.throws(() => applyModelProviderInput({ activeId: null, providers: [], followServerModel: true }, {
      activeId: provider.id, providers: [{ ...provider, models }],
    }), /Invalid model provider settings/u)
    assert.equal(codexModelConfigSchema.safeParse({ args: [], apiKey: null, catalog: models }).success, false)
  }
})

test('discovery handles split Unicode and large gateways but rejects oversized catalogs without truncation', async () => {
  const body = JSON.stringify({ data: [{ id: 'custom', display_name: '智选' }] })
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of new TextEncoder().encode(body)) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  })
  assert.deepEqual(await discoverModelProviderModels('', discoveryEndpoint, async () => new Response(stream)),
    [{ id: 'custom', name: '智选' }])
  const data = Array.from({ length: 1_200 }, (_, index) => ({ id: 'chat-' + index }))
  assert.equal((await discoverModelProviderModels('', discoveryEndpoint, async () => Response.json({ data }))).length, data.length)
  await assert.rejects(discoverModelProviderModels('', discoveryEndpoint,
    async () => Response.json({ data: Array(10_001).fill({ id: 'a' }) })), { message: 'MODEL_PROVIDER_DISCOVERY_TOO_LARGE' })
})

test('discovery cancels oversized streams even if the provider understates content length', async () => {
  const limit = 4 * 1024 * 1024
  for (const declared of [limit + 1, 1]) {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(limit))
        controller.enqueue(Uint8Array.of(0))
      },
      cancel() { cancelled = true },
    })
    await assert.rejects(discoverModelProviderModels('', discoveryEndpoint, async () =>
      new Response(stream, { headers: { 'content-length': String(declared) } })), { message: 'MODEL_PROVIDER_DISCOVERY_TOO_LARGE' })
    assert.equal(cancelled, true)
  }
})

test('discovery returns fixed failures for network, parser and redirect errors without exposing provider details', async () => {
  const privateText = randomBytes(16).toString('hex')
  const redirected = Response.json({ data: [{ id: 'private' }] })
  Object.defineProperty(redirected, 'redirected', { value: true })
  for (const fetcher of [
    async () => { throw new Error(privateText) },
    async () => new Response(privateText),
    async () => redirected,
  ]) {
    await assert.rejects(discoverModelProviderModels('', discoveryEndpoint, fetcher), { message: 'Model discovery failed' })
  }
  for (const status of [401, 403, 404, 405]) {
    await assert.rejects(discoverModelProviderModels('', discoveryEndpoint, async (_, options) => {
      assert.equal(options?.redirect, 'error')
      return new Response(privateText, { status })
    }), { message: 'Model discovery failed (HTTP ' + status + ')' })
  }
})

test('discovery deadline covers both unreachable servers and incomplete response bodies', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const stage of ['fetch', 'body']) {
    let aborted = false
    const result = discoverModelProviderModels('', discoveryEndpoint, async (_, options) => {
      options?.signal?.addEventListener('abort', () => { aborted = true })
      return stage === 'fetch' ? new Promise<Response>(() => {}) : new Response(new ReadableStream<Uint8Array>())
    })
    await new Promise(resolve => setImmediate(resolve))
    t.mock.timers.tick(10_000)
    await assert.rejects(result, { message: 'MODEL_PROVIDER_DISCOVERY_TIMEOUT' })
    assert.equal(aborted, true)
  }
})

test('cancelled discovery does not start a request, even after the keychain subsequently unlocks', async t => {
  const dataDir = await isolatedSettings(t)
  const storage = fakeStorage()
  await saveModelProviderSettings(dataDir, {
    activeId: provider.id, followServerModel: false, providers: [provider],
  }, storage)
  const unlock = Promise.withResolvers<boolean>()
  const signal = new AbortController()
  let calls = 0
  const request = () => discoverModelProviderModels(dataDir,
    { baseUrl: provider.baseUrl, providerId: provider.id },
    async () => {
      ++calls
      return Response.json({ data: [{ id: 'late' }] })
    },
    { ...storage, isAsyncEncryptionAvailable: () => unlock.promise }, signal.signal,
  )
  const pending = request()
  signal.abort(new Error('private cancellation detail'))
  unlock.resolve(true)
  for (const result of [pending, request()]) {
    await assert.rejects(result, { message: 'MODEL_PROVIDER_DISCOVERY_CANCELLED' })
  }
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 0)
})

test('cancelling discovery aborts a pending fetch or stream and discards late gateway results', async () => {
  for (const stage of ['fetch', 'body']) {
    const controller = new AbortController()
    const response = Promise.withResolvers<Response>()
    const upstream = Promise.withResolvers<AbortSignal | null | undefined>()
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(reader) {
        reader.enqueue(new TextEncoder().encode('{"data":[{"id":"stale"}]}'))
      },
      cancel() { cancelled = true },
    })
    const result = discoverModelProviderModels('', discoveryEndpoint, async (_, options) => {
      upstream.resolve(options?.signal)
      return stage === 'fetch' ? response.promise : new Response(body)
    }, undefined, controller.signal)
    const signal = await upstream.promise
    await new Promise(resolve => setImmediate(resolve))
    controller.abort()
    await assert.rejects(result, { message: 'MODEL_PROVIDER_DISCOVERY_CANCELLED' })
    assert.equal(signal?.aborted, true)
    if (stage === 'fetch') response.resolve(new Response(body))
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(cancelled)
  }
})
