import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  applyModelProviderInput,
  codexModelOverrides,
  discoverModelProviderModels,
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

test('settings round-trip to disk with owner-only permissions', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-providers-'))
  saveModelProviderSettings(dataDir, {
    activeId: 'magpie',
    followServerModel: false,
    providers: [provider],
  })
  const raw = await readFile(modelProvidersPath(dataDir), 'utf8')
  assert.match(raw, /workbuddy-ai\/deepseek-v4\.1-flash/)
  const loaded = loadModelProviderSettings(dataDir)
  assert.equal(loaded.activeId, 'magpie')
  assert.equal(loaded.followServerModel, false)
})

test('older settings default to following the server model', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-providers-'))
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

test('resolveCodexModelConfig follows the cached server model and falls back when unserved', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-server-model-'))
  saveModelProviderSettings(dataDir, {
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
  })
  saveServerModel(dataDir, 'server-model')
  assert.ok(
    resolveCodexModelConfig(dataDir).args.includes('model="server-model"'),
  )

  saveServerModel(dataDir, 'not-served')
  assert.ok(
    resolveCodexModelConfig(dataDir).args.includes(
      'model="workbuddy-ai/deepseek-v4.1-flash"',
    ),
  )
})

test('resolveCodexModelConfig honors the provider override and no-provider server model', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-server-model-'))
  saveModelProviderSettings(dataDir, {
    activeId: 'magpie',
    followServerModel: false,
    providers: [provider],
  })
  saveServerModel(dataDir, 'server-model')
  assert.ok(
    resolveCodexModelConfig(dataDir).args.includes(
      'model="workbuddy-ai/deepseek-v4.1-flash"',
    ),
  )

  saveModelProviderSettings(dataDir, {
    activeId: null,
    followServerModel: true,
    providers: [],
  })
  assert.deepEqual(resolveCodexModelConfig(dataDir), {
    args: ['model="server-model"'],
    apiKey: null,
  })
})

test('resolveCodexModelConfig prefers the local relay for a server model', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-server-relay-'))
  saveModelProviderSettings(dataDir, {
    activeId: 'magpie',
    followServerModel: true,
    providers: [provider],
  })
  saveServerModel(dataDir, 'server-model')
  const result = resolveCodexModelConfig(dataDir, {
    LINKSENSE_MODEL_RELAY_URL: 'http://127.0.0.1:3210/v1',
    LINKSENSE_MODEL_RELAY_TOKEN: 'relay-token',
  })
  assert.equal(result.apiKey, null)
  assert.deepEqual(result.args, [
    'model_provider="linksense_server"',
    'model_providers.linksense_server={name="LinkSense",base_url="http://127.0.0.1:3210/v1",wire_api="responses",requires_openai_auth=false,env_key="LINKSENSE_MODEL_RELAY_TOKEN"}',
    'model="server-model"',
    'web_search="disabled"',
  ])
})

test('resolveCodexModelConfig ignores the relay when the provider override is off', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-server-relay-'))
  saveModelProviderSettings(dataDir, {
    activeId: 'magpie',
    followServerModel: false,
    providers: [provider],
  })
  saveServerModel(dataDir, 'server-model')
  const result = resolveCodexModelConfig(dataDir, {
    LINKSENSE_MODEL_RELAY_URL: 'http://127.0.0.1:3210/v1',
    LINKSENSE_MODEL_RELAY_TOKEN: 'relay-token',
  })
  assert.equal(result.apiKey, 'sk-secret')
  assert.ok(result.args.includes('model="workbuddy-ai/deepseek-v4.1-flash"'))
})

test('relay transitions restart the local core, while pure-local tasks do not', () => {
  assert.equal(relayTransitionRequiresCoreRestart(false, false), false)
  assert.equal(relayTransitionRequiresCoreRestart(true, false), true)
  assert.equal(relayTransitionRequiresCoreRestart(false, true), true)
  assert.equal(relayTransitionRequiresCoreRestart(true, true), true)
})

test('discoverModelProviderModels maps an OpenAI-compatible model list', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-discover-'))
  const models = await discoverModelProviderModels(
    dataDir,
    { baseUrl: 'https://api.example.com/v1', apiKey: 'k' },
    (async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { id: 'model-a', name: 'Model A' },
            { id: 'model-b' },
            { id: 'model-a', name: 'Duplicate' },
          ],
        }),
      }) as Response) as typeof fetch,
  )
  assert.deepEqual(models, [
    { id: 'model-a', name: 'Model A' },
    { id: 'model-b', name: 'model-b' },
  ])
})

test('discoverModelProviderModels surfaces HTTP and empty-list failures', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-discover-'))
  await assert.rejects(
    discoverModelProviderModels(
      dataDir,
      { baseUrl: 'https://api.example.com/v1' },
      (async () => ({ ok: false, status: 401 }) as Response) as typeof fetch,
    ),
    /401/,
  )
  await assert.rejects(
    discoverModelProviderModels(
      dataDir,
      { baseUrl: 'https://api.example.com/v1' },
      (async () =>
        ({ ok: true, status: 200, json: async () => ({ data: [] }) }) as Response) as typeof fetch,
    ),
    /no models/,
  )
})

test('compareVersions orders semantic versions', () => {
  assert.ok(compareVersions('0.2.0', '0.1.9') > 0)
  assert.equal(compareVersions('v0.1.0', '0.1.0'), 0)
  assert.ok(compareVersions('0.1.0', '0.1.1') < 0)
})

test('checkForUpdate reports an available release', async () => {
  const result = await checkForUpdate(
    '0.1.0',
    (async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({
          tag_name: 'v0.2.0',
          html_url: 'https://github.com/LingX-AI/linksense/releases/tag/v0.2.0',
        }),
      }) as Response) as typeof fetch,
  )
  assert.equal(result.available, true)
  assert.equal(result.latestVersion, '0.2.0')
  assert.equal(result.error, null)
})

test('checkForUpdate reports a network failure without throwing', async () => {
  const result = await checkForUpdate('0.1.0', (async () => {
    throw new Error('offline')
  }) as unknown as typeof fetch)
  assert.equal(result.available, false)
  assert.equal(result.error, 'offline')
})
