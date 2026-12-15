import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import {
  codexModelReasoningCatalogEntrySchema, modelContextWindowSchema,
  modelIdentifierSchema, reasoningEffortSchema,
} from '@linksense/shared'
import { z } from 'zod'
import { modelProviderModelSchema, providerEffort } from '../shared/model-providers.ts'
import { readLocalConfig } from './local-config.ts'
import type {
  DiscoverModelsInput,
  ModelProbeResult,
  ModelProviderConfig,
  ModelProviderModel,
  ModelProviderSettings,
  ModelProviderSettingsSummary,
  SaveModelProvidersInput,
} from '../shared/model-providers'
import { readServerModel } from './server-model.ts'
import { codexModelDefaults } from './cli-models.ts'

export const modelApiKeyEnvironmentKey = 'LINKSENSE_MODEL_API_KEY'
export const modelRelayTokenEnvironmentKey = 'LINKSENSE_MODEL_RELAY_TOKEN'
export const modelRelayUrlEnvironmentKey = 'LINKSENSE_MODEL_RELAY_URL'

const providerIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/
const modelsFile = 'model-providers.json'

interface ModelKeyStorage {
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(plaintext: string): Promise<Buffer>
  decryptStringAsync(ciphertext: Buffer): Promise<{ result: string }>
  getSelectedStorageBackend(): string
}

const providerSecret = z.strictObject({
  id: z.string(),
  baseUrl: z.string(),
  apiKey: z.string().min(1),
})

const providerEndpoint = z.object({
  source: z.literal('magpie').optional(),
  baseUrl: z.string(),
  apiKey: z.string().optional(),
})
const saveInput = z.object({
  activeId: z.string().nullable(),
  followServerModel: z.boolean().optional(),
  providers: z.array(providerEndpoint.extend({
    id: z.string(),
    name: z.string(),
    defaultModel: z.string(),
    models: z.array(modelProviderModelSchema),
  })),
})
const discoveryInput = z.strictObject({
  source: providerEndpoint.shape.source,
  baseUrl: z.string().trim().min(1).max(4096),
  apiKey: z.string().max(8192).regex(/^[^\r\n]*$/u).optional(),
  providerId: z.string().regex(providerIdPattern).optional(),
})
const probeInput = discoveryInput.extend({ model: modelIdentifierSchema })

async function withKeyStorage<T>(
  storage: ModelKeyStorage | undefined,
  operation: (storage: ModelKeyStorage) => Promise<T>,
): Promise<T> {
  try {
    if (!storage || !(await storage.isAsyncEncryptionAvailable()) ||
        (process.platform === 'linux' && storage.getSelectedStorageBackend() === 'basic_text')) {
      throw new Error('MODEL_PROVIDER_KEY_UNAVAILABLE')
    }
    return await operation(storage)
  } catch {
    // Platform failures can include details that must never reach IPC or logs.
    throw new Error('MODEL_PROVIDER_KEY_UNAVAILABLE')
  }
}

async function readProviderKey(provider: ModelProviderConfig, storage?: ModelKeyStorage): Promise<string> {
  const ciphertext = provider.encryptedApiKey
  if (!ciphertext) return provider.apiKey
  return withKeyStorage(storage, async keychain => {
    const { result } = await keychain.decryptStringAsync(Buffer.from(ciphertext, 'base64'))
    const secret = providerSecret.parse(JSON.parse(result))
    if (secret.id !== provider.id || secret.baseUrl !== provider.baseUrl)
      throw new Error('MODEL_PROVIDER_KEY_UNAVAILABLE')
    return secret.apiKey
  })
}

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
  return url.toString().replace(/\/+$/u, '')
}

// Older local catalogs allow hand-entered identifiers and names absent from /models.
const storedModel = modelProviderModelSchema.extend({
  id: z.string().trim().min(1),
  name: z.string().trim().catch(''),
})

function normalizeModels(
  value: unknown,
  schema: z.ZodType<ModelProviderModel> = storedModel,
): ModelProviderModel[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const models: ModelProviderModel[] = []
  for (const candidate of value) {
    const parsed = schema.safeParse(candidate)
    if (!parsed.success || seen.has(parsed.data.id)) continue
    const model = parsed.data
    seen.add(model.id)
    models.push(model.name ? model : { ...model, name: model.id })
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
  if (record.source === 'magpie' && (!isMagpieEndpoint(baseUrl) || record.apiKey || record.encryptedApiKey)) return null
  return {
    ...(record.source === 'magpie' ? { source: record.source } : {}),
    id: record.id,
    name: record.name.trim().slice(0, 120),
    baseUrl,
    apiKey: typeof record.apiKey === 'string' ? record.apiKey : '',
    ...(typeof record.encryptedApiKey === 'string' ? { encryptedApiKey: record.encryptedApiKey } : {}),
    defaultModel: typeof record.defaultModel === 'string' ? record.defaultModel.trim() : '',
    models: normalizeModels(record.models),
  }
}

export function loadModelProviderSettings(dataDir: string): ModelProviderSettings {
  try {
    const raw = JSON.parse(readFileSync(modelProvidersPath(dataDir), 'utf8')) as unknown
    if (!raw || typeof raw !== 'object') throw new Error('Invalid model provider settings')
    const record = raw as Record<string, unknown>
    if (!Array.isArray(record.providers)) throw new Error('Invalid model provider settings')
    const providers = record.providers.map(value => {
      const provider = normalizeProvider(value)
      if (!provider || (Object.hasOwn(value, 'encryptedApiKey') && !provider.encryptedApiKey))
        throw new Error('Invalid model provider settings')
      return provider
    })
    const activeId =
      typeof record.activeId === 'string' && providers.some((p) => p.id === record.activeId)
        ? record.activeId
        : null
    return {
      activeId,
      followServerModel: record.followServerModel !== false,
      providers,
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return emptySettings()
    throw new Error('MODEL_PROVIDER_SETTINGS_UNREADABLE')
  }
}

export async function saveModelProviderSettings(
  dataDir: string,
  settings: ModelProviderSettings,
  storage: ModelKeyStorage,
): Promise<void> {
  const providers = await Promise.all(settings.providers.map(async provider => {
    const { apiKey, ...entry } = provider
    if (!apiKey) return entry
    const plaintext = JSON.stringify({ id: provider.id, baseUrl: provider.baseUrl, apiKey })
    const encrypted = await withKeyStorage(storage, keychain => keychain.encryptStringAsync(plaintext))
    return { ...entry, encryptedApiKey: encrypted.toString('base64') }
  }))
  mkdirSync(dataDir, { recursive: true })
  const file = modelProvidersPath(dataDir)
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, `${JSON.stringify({ ...settings, providers }, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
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
      ...(provider.source && { source: provider.source }),
      id: provider.id,
      name: provider.name,
      baseUrl: provider.baseUrl,
      defaultModel: provider.defaultModel,
      apiKeyConfigured: Boolean(provider.apiKey || provider.encryptedApiKey),
      models: provider.models,
    })),
  }
}

/** Merge a renderer save request, keeping stored keys the caller did not resend. */
export function applyModelProviderInput(
  existing: ModelProviderSettings,
  value: unknown,
): ModelProviderSettings {
  const parsed = saveInput.safeParse(value)
  if (!parsed.success) throw new Error('Invalid model provider settings')
  const input: SaveModelProvidersInput = parsed.data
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
    const keep = item.apiKey === undefined ? previous.get(item.id) : undefined
    if (item.source === 'magpie' && (!isMagpieEndpoint(baseUrl) || item.apiKey || keep?.apiKey || keep?.encryptedApiKey))
      throw new Error('Invalid local gateway')
    if (keep && (keep.apiKey || keep.encryptedApiKey) && keep.baseUrl !== baseUrl)
      throw new Error('MODEL_PROVIDER_ENDPOINT_CHANGED')
    return {
      ...(item.source && { source: item.source }),
      id: item.id,
      name: item.name.trim().slice(0, 120),
      baseUrl,
      apiKey: item.apiKey ?? keep?.apiKey ?? '',
      ...(keep?.encryptedApiKey ? { encryptedApiKey: keep.encryptedApiKey } : {}),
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

export const codexModelConfigSchema = z.strictObject({
  args: z.array(z.string()),
  apiKey: z.string().nullable(),
  relayToken: z.string().optional(),
  catalog: z.array(z.union([
    modelProviderModelSchema.strict().extend({ id: z.string().min(1) }),
    codexModelReasoningCatalogEntrySchema.safeExtend({
      name: z.string(),
      contextWindow: modelProviderModelSchema.shape.contextWindow,
      supportsImageInput: modelProviderModelSchema.shape.supportsImageInput,
      selected_reasoning_effort: reasoningEffortSchema.optional(),
    }),
  ])).optional(),
})
export type CodexModelConfig = z.infer<typeof codexModelConfigSchema>

// The native Core stamps these fields itself. This response travels back only
// over Core's private worker pipe, never over a renderer IPC channel.
const modelRequest = z.strictObject({
  agent: z.literal('codex'),
  task_id: z.string().min(1),
  request_id: z.string().min(1),
})

export async function resolveRuntimeModelRequest(
  dataDir: string,
  id: string | number,
  params: unknown,
  relay: { url: string; token: string } | null,
  storage: ModelKeyStorage,
  serverModels?: CodexModelConfig['catalog'],
  codexDirectory?: string,
): Promise<CodexModelConfig> {
  const request = modelRequest.safeParse(params)
  if (!request.success || request.data.request_id !== id) throw new Error('Invalid model configuration request')
  return resolveCodexModelConfig(dataDir, {
    [modelRelayUrlEnvironmentKey]: relay?.url,
    [modelRelayTokenEnvironmentKey]: relay?.token,
  }, storage, serverModels, codexDirectory)
}

export function codexModelEnvironment(config: CodexModelConfig, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result = { ...env }
  delete result[modelApiKeyEnvironmentKey]
  delete result[modelRelayTokenEnvironmentKey]
  if (config.apiKey) result[modelApiKeyEnvironmentKey] = config.apiKey
  if (config.relayToken) result[modelRelayTokenEnvironmentKey] = config.relayToken
  return result
}

/** Read the active provider for a runtime worker. Safe to call per session. */
export async function resolveCodexModelConfig(
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env,
  storage?: ModelKeyStorage,
  serverModels?: CodexModelConfig['catalog'],
  codexDirectory?: string,
): Promise<CodexModelConfig> {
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
      catalog: serverModels?.some(item => item.id === serverModel)
        ? serverModels : [{ id: serverModel, name: serverModel }],
      apiKey: null,
      relayToken,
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
    if (!model && codexDirectory) return codexModelDefaults(codexDirectory)
    return {
      args: model ? [`model=${tomlString(model)}`] : [],
      apiKey: null,
    }
  }
  if (provider.source === 'magpie') {
    // Magpie's local catalog changes as accounts are enabled or disabled.
    // Refresh at session open, never on every turn or keystroke.
    const models = await discoverModelProviderModels(dataDir, {
      source: 'magpie', baseUrl: provider.baseUrl,
    }).catch(() => { throw new Error('MAGPIE_UNAVAILABLE') })
    const live = new Map(models.map(item => [item.id, item]))
    const catalog = provider.models.flatMap(saved => {
      const current = live.get(saved.id)
      return current ? [{ ...saved, ...current }] : []
    })
    if (!catalog.some(item => item.id === model)) throw new Error('MAGPIE_MODEL_MISSING')
    return {
      args: codexModelOverrides({ ...provider, apiKey: magpieAppId }, model),
      apiKey: magpieAppId,
      catalog,
    }
  }
  const apiKey = await readProviderKey(provider, storage)
  const catalog = provider.models.slice()
  if (model && !catalog.some(item => item.id === model)) catalog.unshift({ id: model, name: model })
  return {
    args: codexModelOverrides({ ...provider, apiKey }, model),
    apiKey: apiKey || null,
    ...(catalog.length ? { catalog } : {}),
  }
}

async function apiKeyFor(input: DiscoverModelsInput, dataDir: string, fetchImpl: typeof fetch,
  signal: AbortSignal, storage?: ModelKeyStorage): Promise<string> {
  if (input.source === 'magpie') {
    if (input.apiKey || input.providerId) throw new Error('Invalid local gateway')
    return magpieIdentity(input.baseUrl, fetchImpl, signal)
  }
  if (typeof input.apiKey === 'string') return input.apiKey
  if (!input.providerId) return ''
  const saved = loadModelProviderSettings(dataDir).providers.find(p => p.id === input.providerId)
  if (!saved || (!saved.apiKey && !saved.encryptedApiKey)) return ''
  if (saved.baseUrl !== input.baseUrl) throw new Error('MODEL_PROVIDER_ENDPOINT_CHANGED')
  return readProviderKey(saved, storage)
}

function isMagpieEndpoint(url: string) {
  return /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/u.test(url)
}

// Magpie documents this local identity as a public caller name, not a credential.
const magpieAppId = 'magpie-linksense'

// Verify the listener before sending the name or starting a task on a saved port.
async function magpieIdentity(baseUrl: string, fetchImpl: typeof fetch, cancel?: AbortSignal): Promise<string> {
  try {
    if (!isMagpieEndpoint(baseUrl)) throw new Error()
    const timeout = AbortSignal.timeout(1500)
    const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout
    const response = await fetchImpl(new URL('/api/hello', baseUrl).href, { signal, redirect: 'error' })
    const hello = await boundedJson(response, signal, 4096)
    z.object({ name: z.literal('magpie') }).parse(hello)
    return magpieAppId
  } catch {
    throw new Error('MAGPIE_UNAVAILABLE')
  }
}

export async function localMagpieUrl(settingsPath: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  try {
    const text = await readLocalConfig(settingsPath)
    const { port } = z.object({ port: z.number().int().min(1).max(65535).default(3425) }).parse(JSON.parse(text ?? '{}'))
    const baseUrl = 'http://127.0.0.1:' + port + '/v1'
    await magpieIdentity(baseUrl, fetchImpl)
    return baseUrl
  } catch {
    return null
  }
}

const discoveryByteLimit = 4 * 1024 * 1024
const discoveryModelLimit = 10_000
const modelEnvelope = z.object({ data: z.custom<unknown[]>(Array.isArray) })
const tokenLimit = modelContextWindowSchema.nullish().catch(undefined)
const displayName = z.string().trim().nullish().catch(undefined)
const levels = z.custom<unknown[]>(value => Array.isArray(value) && value.length <= 32).optional().catch(undefined)
// A malformed array can fit millions of entries within the byte cap. Reject on the
// first invalid modality rather than materializing a separate issue for every item.
const inputModalities = z.custom<string[]>(value =>
  Array.isArray(value) && value.length > 0 && value.every(item => typeof item === 'string' && item.trim().length > 0),
)

// Use LinkSense's provider-probe field precedence. A malformed optional hint should
// not discard a usable ID or imply that an undeclared capability is unsupported.
const discoveredModel = z.object({
  id: modelIdentifierSchema,
  kind: z.string().optional(),
  object: z.literal('model').optional(),
  name: displayName,
  display_name: displayName,
  max_model_len: tokenLimit,
  context_window: tokenLimit,
  context_length: tokenLimit,
  max_context_length: tokenLimit,
  max_input_tokens: tokenLimit,
  max_output_tokens: tokenLimit,
  top_provider: z.object({
    context_length: tokenLimit,
    max_completion_tokens: tokenLimit,
  }).nullish().catch(undefined),
  supports_image_input: z.boolean().nullish().catch(undefined),
  input_modalities: inputModalities.optional().catch(undefined),
  modalities: z.object({ input: inputModalities }).optional().catch(undefined),
  reasoning_levels: levels,
  supported_reasoning_levels: levels,
  effort: z.object({ supported_levels: levels, default_level: providerEffort.optional().catch(undefined) }).optional().catch(undefined),
  capabilities: z.object({
    image_input: z.object({ supported: z.boolean() }).optional(),
  }).nullish().catch(undefined),
  architecture: z.object({
    input_modalities: inputModalities.optional(),
  }).nullish().catch(undefined),
}).refine(model => !['image', 'video', 'embedding', 'rerank', 'speech', 'transcription'].includes(model.kind ?? ''))
  .transform((model): ModelProviderModel => {
    const contextWindow = model.max_model_len ?? model.context_window ?? model.context_length ??
      model.max_context_length ?? model.max_input_tokens ?? model.top_provider?.context_length
    const maxOutputTokens = model.max_output_tokens ?? model.top_provider?.max_completion_tokens
    const inputs = model.input_modalities ?? model.modalities?.input ?? model.architecture?.input_modalities
    const supportsImageInput = model.supports_image_input ?? model.capabilities?.image_input?.supported ??
      inputs?.some(item => item.trim() === 'image')
    const hints = model.effort?.supported_levels ?? model.reasoning_levels ?? model.supported_reasoning_levels ?? []
    const efforts = new Set<string>()
    for (const hint of hints) {
      const parsed = providerEffort.safeParse(hint && typeof hint === 'object' && 'effort' in hint ? hint.effort : hint)
      if (parsed.success) efforts.add(parsed.data)
    }
    const preferred = model.effort?.default_level
    return {
      id: model.id,
      name: (model.display_name || model.name || model.id).slice(0, 120),
      ...(efforts.size ? { reasoning: {
        levels: [...efforts],
        ...(preferred && efforts.has(preferred) ? { defaultLevel: preferred } : {}),
      } } : {}),
      ...(contextWindow != null ? { contextWindow } : {}),
      ...(maxOutputTokens != null ? { maxOutputTokens } : {}),
      ...(supportsImageInput !== undefined ? { supportsImageInput } : {}),
    }
  })

class DiscoveryFailure extends Error {}

async function boundedJson(response: Response, signal: AbortSignal, byteLimit: number): Promise<unknown> {
  if (response.redirected || !response.ok || signal.aborted) {
    void response.body?.cancel().catch(() => undefined)
    if (response.redirected || signal.aborted) throw new DiscoveryFailure('Model discovery failed')
    throw new DiscoveryFailure(`Model discovery failed (HTTP ${response.status})`)
  }
  const reader = response.body?.getReader()
  if (!reader) throw new DiscoveryFailure('The server returned no models')
  const cancel = () => { void reader.cancel().catch(() => undefined) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    if (Number(response.headers.get('content-length')) > byteLimit)
      throw new DiscoveryFailure('MODEL_PROVIDER_DISCOVERY_TOO_LARGE')
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let bytes = 0
    let text = ''
    while (!signal.aborted) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > byteLimit) throw new DiscoveryFailure('MODEL_PROVIDER_DISCOVERY_TOO_LARGE')
      text += decoder.decode(chunk.value, { stream: true })
    }
    signal.throwIfAborted()
    return JSON.parse(text + decoder.decode())
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

/** Ask an OpenAI-compatible gateway which models it serves. */
export async function discoverModelProviderModels(
  dataDir: string,
  value: unknown,
  fetchImpl: typeof fetch = fetch,
  storage?: ModelKeyStorage,
  cancel?: AbortSignal,
): Promise<ModelProviderModel[]> {
  const parsed = discoveryInput.safeParse(value)
  if (!parsed.success) throw new Error('Invalid model provider URL')
  const input = parsed.data
  const baseUrl = normalizeBaseUrl(input.baseUrl)
  const timeout = new AbortController()
  const signal = cancel ? AbortSignal.any([timeout.signal, cancel]) : timeout.signal
  const interrupted = () => new DiscoveryFailure(cancel?.aborted
    ? 'MODEL_PROVIDER_DISCOVERY_CANCELLED' : 'MODEL_PROVIDER_DISCOVERY_TIMEOUT')
  if (signal.aborted) throw interrupted()
  const run = async () => {
    const key = await apiKeyFor({ ...input, baseUrl }, dataDir, fetchImpl, signal, storage)
    // A late keychain unlock cannot start a request for an obsolete provider.
    if (signal.aborted) throw interrupted()
    try {
      const response = await fetchImpl(`${baseUrl}/models`, {
        redirect: 'error',
        headers: {
          Accept: 'application/json',
          ...(key ? { Authorization: `Bearer ${key}` } : {}),
        },
        signal,
      })
      const { data } = modelEnvelope.parse(await boundedJson(response, signal, discoveryByteLimit))
      if (data.length > discoveryModelLimit) throw new DiscoveryFailure('MODEL_PROVIDER_DISCOVERY_TOO_LARGE')
      const models = normalizeModels(data, discoveredModel)
      if (!models.length) throw new DiscoveryFailure('The server returned no models')
      return models
    } catch (error) {
      // Transport, decoder and schema errors can contain upstream content or URLs.
      if (error instanceof DiscoveryFailure) throw error
      throw new Error('Model discovery failed')
    }
  }
  // A keychain prompt or an uncooperative fetch may outlive the request.
  const timer = setTimeout(() => timeout.abort(), 10_000)
  let abort: (() => void) | undefined
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(interrupted())
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    const models = await Promise.race([run(), stopped])
    if (signal.aborted) throw interrupted()
    return models
  } finally {
    clearTimeout(timer)
    if (abort) signal.removeEventListener('abort', abort)
  }
}

const probeByteLimit = 64 * 1024
const responseEvent = z.object({
  type: z.string(), delta: z.unknown().optional(), item: z.unknown().optional(), response: z.unknown().optional(),
})
const completedResponse = z.object({
  id: z.string().min(1), status: z.literal('completed'), error: z.null().optional(),
  output: z.array(z.unknown()).optional(),
})
const assistantMessage = z.object({
  type: z.literal('message'), role: z.literal('assistant'),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
})

function hasProbeText(item: unknown): boolean {
  const message = assistantMessage.safeParse(item)
  return message.success && message.data.content.some(part => part.type === 'output_text' && part.text?.trim())
}

/** Check the streaming Responses contract used by Codex, including its terminal event.
 * A successful HTTP status, a partial reply or a Chat Completions body is insufficient. */
async function readProbeStream(response: Response, signal: AbortSignal): Promise<ModelProbeResult> {
  if (!response.ok || response.redirected) {
    void response.body?.cancel().catch(() => undefined)
    return response.status === 401 || response.status === 403 ? 'unauthorized' : 'failed'
  }
  const reader = response.body?.getReader()
  if (!reader) return 'incompatible'
  const cancel = () => { void reader.cancel().catch(() => undefined) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    if (Number(response.headers.get('content-length')) > probeByteLimit) return 'tooLarge'
    if (!/^text\/event-stream(?:\s*;|$)/iu.test(response.headers.get('content-type') ?? '')) return 'incompatible'
    const decoder = new TextDecoder()
    let partialLine = ''
    let fields: string[] = []
    let bytes = 0
    let text = false
    while (!signal.aborted) {
      const part = await reader.read()
      if (part.done) return 'incompatible'
      bytes += part.value.byteLength
      if (bytes > probeByteLimit) return 'tooLarge'
      // Split only new bytes so a fragmented frame never rescans its prefix.
      const lines = decoder.decode(part.value, { stream: true }).split('\n')
      lines[0] = partialLine + lines[0]
      partialLine = lines.pop() ?? ''
      for (const raw of lines) {
        const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
        if (line.startsWith('data:')) fields.push(line.slice(5).trimStart())
        if (line || !fields.length) continue
        const data = fields.join('\n')
        fields = []
        let value: unknown
        try { value = JSON.parse(data) } catch { return 'incompatible' }
        const parsed = responseEvent.safeParse(value)
        if (!parsed.success) return 'incompatible'
        const event = parsed.data
        switch (event.type) {
          case 'response.output_text.delta':
            if (typeof event.delta === 'string' && event.delta.trim()) text = true
            break
          case 'response.output_item.done':
            text ||= hasProbeText(event.item)
            break
          case 'response.completed': {
            const result = completedResponse.safeParse(event.response)
            return result.success && (text || result.data.output?.some(hasProbeText)) ? 'success' : 'incompatible'
          }
          case 'error':
          case 'response.failed':
          case 'response.incomplete':
            return 'incompatible'
        }
      }
    }
    return 'timeout'
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

/** Explicit editor action only. No saved setting or task content is sent as input. */
export async function probeModelProvider(
  dataDir: string,
  value: unknown,
  fetchImpl: typeof fetch = fetch,
  storage?: ModelKeyStorage,
): Promise<ModelProbeResult> {
  const parsed = probeInput.safeParse(value)
  if (!parsed.success) return 'invalidInput'
  const input = parsed.data
  let baseUrl: string
  try { baseUrl = normalizeBaseUrl(input.baseUrl) } catch { return 'invalidInput' }
  const controller = new AbortController()
  const { signal } = controller
  const run = async (): Promise<ModelProbeResult> => {
    let key: string
    try {
      key = await apiKeyFor({ ...input, baseUrl }, dataDir, fetchImpl, signal, storage)
    } catch (error) {
      if (error instanceof Error && error.message === 'MODEL_PROVIDER_ENDPOINT_CHANGED') return 'endpointChanged'
      if (error instanceof Error && error.message === 'MODEL_PROVIDER_SETTINGS_UNREADABLE') return 'unreadable'
      return 'keyUnavailable'
    }
    // A delayed keychain operation must not start a request after timeout.
    signal.throwIfAborted()
    const response = await fetchImpl(`${baseUrl}/responses`, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({
        model: input.model,
        input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Reply with OK.' }] }],
        stream: true, store: false, max_output_tokens: 128,
      }),
    })
    return readProbeStream(response, signal)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<'timeout'>(resolve => {
    timer = setTimeout(() => {
      resolve('timeout')
      controller.abort()
    }, 15_000)
  })
  try {
    return await Promise.race([run(), deadline])
  } catch {
    // Network exceptions may contain credentials, upstream URLs or response data.
    return signal.aborted ? 'timeout' : 'failed'
  } finally {
    clearTimeout(timer)
  }
}
