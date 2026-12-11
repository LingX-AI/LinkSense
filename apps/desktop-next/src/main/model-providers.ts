import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type {
  DiscoverModelsInput,
  ModelProviderConfig,
  ModelProviderModel,
  ModelProviderSettings,
  ModelProviderSettingsSummary,
  SaveModelProvidersInput,
} from '../shared/model-providers'
import { readServerModel } from './server-model.ts'

export const modelApiKeyEnvironmentKey = 'LINKSENSE_MODEL_API_KEY'
export const modelRelayTokenEnvironmentKey = 'LINKSENSE_MODEL_RELAY_TOKEN'
export const modelRelayUrlEnvironmentKey = 'LINKSENSE_MODEL_RELAY_URL'

const providerIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/
const modelsFile = 'model-providers.json'

export function modelProvidersPath(dataDir: string): string {
  return path.join(dataDir, modelsFile)
}

function emptySettings(): ModelProviderSettings {
  return { activeId: null, followServerModel: true, providers: [] }
}

function normalizeBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/u, '')
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error('Enter a valid http(s) model provider URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new Error('Model provider URL must use http or https')
  if (url.username || url.password || url.search || url.hash)
    throw new Error('Model provider URL must not contain credentials, query or hash')
  return trimmed
}

function normalizeModels(value: unknown): ModelProviderModel[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const models: ModelProviderModel[] = []
  for (const candidate of value) {
    if (!candidate || typeof candidate !== 'object') continue
    const record = candidate as Record<string, unknown>
    if (typeof record.id !== 'string' || !record.id.trim()) continue
    const id = record.id.trim()
    if (seen.has(id)) continue
    seen.add(id)
    models.push({
      id,
      name: typeof record.name === 'string' && record.name.trim() ? record.name.trim() : id,
    })
  }
  return models
}

function normalizeProvider(value: unknown): ModelProviderConfig | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || !providerIdPattern.test(record.id)) return null
  if (typeof record.name !== 'string' || !record.name.trim()) return null
  if (typeof record.baseUrl !== 'string') return null
  let baseUrl: string
  try {
    baseUrl = normalizeBaseUrl(record.baseUrl)
  } catch {
    return null
  }
  return {
    id: record.id,
    name: record.name.trim().slice(0, 120),
    baseUrl,
    apiKey: typeof record.apiKey === 'string' ? record.apiKey : '',
    defaultModel: typeof record.defaultModel === 'string' ? record.defaultModel.trim() : '',
    models: normalizeModels(record.models),
  }
}

export function loadModelProviderSettings(dataDir: string): ModelProviderSettings {
  try {
    const raw = JSON.parse(readFileSync(modelProvidersPath(dataDir), 'utf8')) as unknown
    if (!raw || typeof raw !== 'object') return emptySettings()
    const record = raw as Record<string, unknown>
    const providers = Array.isArray(record.providers)
      ? record.providers.map(normalizeProvider).filter((p): p is ModelProviderConfig => p !== null)
      : []
    const activeId =
      typeof record.activeId === 'string' && providers.some((p) => p.id === record.activeId)
        ? record.activeId
        : null
    return {
      activeId,
      followServerModel: record.followServerModel !== false,
      providers,
    }
  } catch {
    return emptySettings()
  }
}

export function saveModelProviderSettings(
  dataDir: string,
  settings: ModelProviderSettings,
): void {
  mkdirSync(dataDir, { recursive: true })
  const file = modelProvidersPath(dataDir)
  const temp = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(temp, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 })
    renameSync(temp, file)
    chmodSync(file, 0o600)
  } finally {
    rmSync(temp, { force: true })
  }
}

export function summarizeModelProviders(
  settings: ModelProviderSettings,
): ModelProviderSettingsSummary {
  return {
    activeId: settings.activeId,
    followServerModel: settings.followServerModel,
    providers: settings.providers.map((provider) => ({
      id: provider.id,
      name: provider.name,
      baseUrl: provider.baseUrl,
      defaultModel: provider.defaultModel,
      apiKeyConfigured: provider.apiKey.length > 0,
      models: provider.models,
    })),
  }
}

/** Merge a renderer save request, keeping stored keys the caller did not resend. */
export function applyModelProviderInput(
  existing: ModelProviderSettings,
  input: SaveModelProvidersInput,
): ModelProviderSettings {
  if (!input || !Array.isArray(input.providers))
    throw new Error('Invalid model provider settings')
  const previous = new Map(existing.providers.map((provider) => [provider.id, provider]))
  const seen = new Set<string>()
  const providers = input.providers.map((item) => {
    if (!item || typeof item.id !== 'string' || !providerIdPattern.test(item.id))
      throw new Error('Invalid model provider id')
    if (seen.has(item.id)) throw new Error('Duplicate model provider id')
    seen.add(item.id)
    if (typeof item.name !== 'string' || !item.name.trim())
      throw new Error('Model provider name is required')
    const baseUrl = normalizeBaseUrl(item.baseUrl)
    const apiKey =
      item.apiKey === undefined ? (previous.get(item.id)?.apiKey ?? '') : item.apiKey
    return {
      id: item.id,
      name: item.name.trim().slice(0, 120),
      baseUrl,
      apiKey,
      defaultModel: typeof item.defaultModel === 'string' ? item.defaultModel.trim() : '',
      models: normalizeModels(item.models),
    }
  })
  const activeId =
    typeof input.activeId === 'string' && providers.some((p) => p.id === input.activeId)
      ? input.activeId
      : null
  return {
    activeId,
    followServerModel:
      typeof input.followServerModel === 'boolean'
        ? input.followServerModel
        : existing.followServerModel,
    providers,
  }
}

export function activeModelProvider(
  settings: ModelProviderSettings,
): ModelProviderConfig | null {
  if (!settings.activeId) return null
  return settings.providers.find((provider) => provider.id === settings.activeId) ?? null
}

function tomlString(value: string): string {
  return JSON.stringify(value)
}

/** Codex `-c` overrides that make a session use the active provider and model. */
export function codexModelOverrides(
  provider: ModelProviderConfig,
  model = provider.defaultModel,
): string[] {
  const entry = [
    `name=${tomlString(provider.name)}`,
    `base_url=${tomlString(provider.baseUrl)}`,
    'wire_api="responses"',
    'requires_openai_auth=false',
    ...(provider.apiKey ? [`env_key="${modelApiKeyEnvironmentKey}"`] : []),
  ].join(',')
  return [
    `model_provider=${tomlString(provider.id)}`,
    `model_providers.${provider.id}={${entry}}`,
    ...(model ? [`model=${tomlString(model)}`] : []),
  ]
}

/** Codex overrides that route a server-selected model through the local relay. */
export function codexRelayOverrides(url: string, model: string): string[] {
  const entry = [
    'name="LinkSense"',
    `base_url=${tomlString(url)}`,
    'wire_api="responses"',
    'requires_openai_auth=false',
    `env_key="${modelRelayTokenEnvironmentKey}"`,
  ].join(',')
  return [
    'model_provider="linksense_server"',
    `model_providers.linksense_server={${entry}}`,
    `model=${tomlString(model)}`,
    // The LinkSense local relay only forwards tool calls; Codex's native
    // provider-hosted web search is not available through the server model.
    'web_search="disabled"',
  ]
}

export interface CodexModelConfig {
  args: string[]
  apiKey: string | null
}

/** Read the active provider for a runtime worker. Safe to call per session. */
export function resolveCodexModelConfig(
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env,
): CodexModelConfig {
  const settings = loadModelProviderSettings(dataDir)
  const provider = activeModelProvider(settings)
  const serverModel = settings.followServerModel
    ? readServerModel(dataDir)?.model ?? null
    : null
  const relayUrl = env[modelRelayUrlEnvironmentKey]
  const relayToken = env[modelRelayTokenEnvironmentKey]
  if (serverModel && relayUrl && relayToken) {
    return {
      args: codexRelayOverrides(relayUrl, serverModel),
      apiKey: null,
    }
  }
  const providerSupportsServerModel =
    !provider ||
    serverModel === null ||
    provider.models.length === 0 ||
    provider.models.some((model) => model.id === serverModel)
  const model =
    (providerSupportsServerModel ? serverModel : null) ??
    provider?.defaultModel ??
    ''
  if (!provider) {
    return {
      args: model ? [`model=${tomlString(model)}`] : [],
      apiKey: null,
    }
  }
  return {
    args: codexModelOverrides(provider, model),
    apiKey: provider.apiKey || null,
  }
}

function apiKeyFor(input: DiscoverModelsInput, dataDir: string): string {
  if (typeof input.apiKey === 'string') return input.apiKey
  if (typeof input.providerId === 'string')
    return loadModelProviderSettings(dataDir).providers.find((p) => p.id === input.providerId)?.apiKey ?? ''
  return ''
}

/** Ask an OpenAI-compatible gateway which models it serves. */
export async function discoverModelProviderModels(
  dataDir: string,
  input: DiscoverModelsInput,
  fetchImpl: typeof fetch = fetch,
): Promise<ModelProviderModel[]> {
  if (!input || typeof input.baseUrl !== 'string') throw new Error('Invalid model provider URL')
  const baseUrl = normalizeBaseUrl(input.baseUrl)
  const key = apiKeyFor(input, dataDir)
  const response = await fetchImpl(`${baseUrl}/models`, {
    headers: {
      Accept: 'application/json',
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
    },
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`Model discovery failed (HTTP ${response.status})`)
  const payload = (await response.json()) as unknown
  const data =
    payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)
      ? (payload as { data: unknown[] }).data
      : []
  const models = normalizeModels(
    data.map((candidate) => {
      if (!candidate || typeof candidate !== 'object') return null
      const record = candidate as Record<string, unknown>
      return { id: record.id, name: record.name ?? record.id }
    }),
  )
  if (models.length === 0) throw new Error('The server returned no models')
  return models
}
