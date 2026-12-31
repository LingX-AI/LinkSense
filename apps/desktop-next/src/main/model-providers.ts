import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { modelContextWindowSchema, modelIdentifierSchema } from '@linksense/shared'
import { z } from 'zod'
import {
  anthropicAuthSchema, modelProviderModelSchema, providerEffort,
  providerProtocolSchema,
  type ModelGatewayRoute, type ModelProviderEndpoints, type ProviderProtocol,
} from '../shared/model-providers.ts'
import { localAgentIdSchema, type AgentId } from '../shared/local-agents.ts'
import { describeFailureCause, failureText, failureWithDetail, safeFailureText } from '../shared/failure-message.ts'
import { readLocalConfig } from './local-config.ts'
import type {
  DiscoverModelsInput,
  LinkSenseServerModel,
  ModelProbeResult,
  ModelProviderConfig,
  ModelProviderModel,
  ModelProviderSettings,
  ModelProviderSettingsSummary,
  SaveModelProvidersInput,
} from '../shared/model-providers'
import { DesktopCredentialStore, writePrivateFile } from './local-credentials.ts'

const managedId = /^linksense-server-[a-f0-9]{64}$/u
const providerIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/
const modelsFile = 'model-providers.json'
const localKeyPrefix = 'linksense-local:'

type ModelKeyReader = Pick<DesktopCredentialStore, 'open'>

function sameProviderEndpoint(left: ModelProviderEndpoints, right: ModelProviderEndpoints): boolean {
  return left.baseUrl === right.baseUrl && (left.protocol ?? 'responses') === (right.protocol ?? 'responses')
}

function providerContext(provider: ModelProviderConfig): string {
  const { id, baseUrl, protocol = 'responses', additionalEndpoints } = provider
  if (protocol === 'responses' && !additionalEndpoints?.['chat-completions'] && !additionalEndpoints?.['anthropic-messages']) {
    return JSON.stringify(['linksense-desktop-provider-v1', id, baseUrl])
  }
  return JSON.stringify(['linksense-desktop-provider-v2', id,
    providerProtocolSchema.options.map(api => [api, api === protocol ? baseUrl : additionalEndpoints?.[api]])])
}

const endpointFields = {
  protocol: providerProtocolSchema.optional(),
  anthropicAuth: anthropicAuthSchema.optional(),
}
const legacyAdditionalEndpointsSchema = z.partialRecord(providerProtocolSchema, z.string())
const providerEndpointInput = z.object({
  source: z.literal('magpie').optional(),
  baseUrl: z.string(),
  apiKey: z.string().optional(),
  protocol: endpointFields.protocol,
  anthropicAuth: endpointFields.anthropicAuth,
})
const saveInput = z.object({
  activeId: z.string().nullable(),
  providers: z.array(providerEndpointInput.extend({
    id: z.string(),
    name: z.string(),
    defaultModel: z.string(),
    models: z.array(modelProviderModelSchema),
  })),
})
const discoveryInput = z.strictObject({
  source: providerEndpointInput.shape.source,
  protocol: endpointFields.protocol,
  anthropicAuth: endpointFields.anthropicAuth,
  baseUrl: z.string().trim().min(1).max(4096),
  apiKey: z.string().max(8192).regex(/^[^\r\n]*$/u).optional(),
  providerId: z.string().regex(providerIdPattern).optional(),
})
const probeInput = discoveryInput.extend({ model: modelIdentifierSchema })

async function readProviderKey(provider: ModelProviderConfig, credentials: ModelKeyReader): Promise<string> {
  const encrypted = provider.encryptedApiKey
  if (!encrypted) return provider.apiKey
  try {
    if (encrypted.startsWith(localKeyPrefix)) {
      return await credentials.open(encrypted.slice(localKeyPrefix.length), providerContext(provider))
    }
  } catch {
    // Cryptographic and filesystem errors contain details that must stay in main.
  }
  throw new Error('MODEL_PROVIDER_KEY_UNAVAILABLE')
}

export function modelProvidersPath(dataDir: string): string {
  return path.join(dataDir, modelsFile)
}

function emptySettings(): ModelProviderSettings {
  return { activeId: null, providers: [] }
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

function normalizeEndpoints(input: ModelProviderEndpoints): ModelProviderEndpoints {
  const protocol = input.protocol ?? 'responses'
  return {
    baseUrl: normalizeBaseUrl(input.baseUrl),
    ...(protocol !== 'responses' && { protocol }),
    ...(input.anthropicAuth && input.anthropicAuth !== 'bearer' && { anthropicAuth: input.anthropicAuth }),
  }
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
  if (typeof record.id !== 'string' || !providerIdPattern.test(record.id) || managedId.test(record.id)) return null
  if (typeof record.name !== 'string' || !record.name.trim()) return null
  if (typeof record.baseUrl !== 'string') return null
  let endpoints: ModelProviderEndpoints
  try {
    endpoints = normalizeEndpoints({ baseUrl: record.baseUrl, ...z.object(endpointFields).parse(record) })
  } catch {
    return null
  }
  let additionalEndpoints: ModelProviderConfig['additionalEndpoints']
  if (record.additionalEndpoints !== undefined) {
    const parsed = legacyAdditionalEndpointsSchema.safeParse(record.additionalEndpoints)
    if (!parsed.success) return null
    const normalized: Partial<Record<ProviderProtocol, string>> = {}
    for (const protocol of providerProtocolSchema.options) {
      const value = parsed.data[protocol]
      if (!value || protocol === (endpoints.protocol ?? 'responses')) continue
      try {
        normalized[protocol] = normalizeBaseUrl(value)
      } catch {
        return null
      }
    }
    if (Object.keys(normalized).length > 0) additionalEndpoints = normalized
  }
  if (record.source === 'magpie' && (!isMagpieEndpoint(endpoints.baseUrl) || endpoints.protocol || additionalEndpoints ||
    record.apiKey || record.encryptedApiKey)) return null
  return {
    ...(record.source === 'magpie' ? { source: record.source } : {}),
    id: record.id,
    name: record.name.trim().slice(0, 120),
    ...endpoints,
    ...(additionalEndpoints ? { additionalEndpoints } : {}),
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
      typeof record.activeId === 'string' && providerIdPattern.test(record.activeId)
        ? record.activeId
        : null
    return {
      activeId,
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
): Promise<void> {
  const credentials = new DesktopCredentialStore(dataDir)
  const providers = await Promise.all(settings.providers.map(async provider => {
    if (provider.source === 'linksense' || managedId.test(provider.id)) throw new Error('MODEL_PROVIDER_INCOMPATIBLE')
    const { apiKey, ...entry } = provider
    if (!apiKey) return entry
    try {
      const encrypted = await credentials.seal(apiKey, providerContext(provider))
      return { ...entry, encryptedApiKey: localKeyPrefix + encrypted }
    } catch {
      throw new Error('MODEL_PROVIDER_KEY_UNAVAILABLE')
    }
  }))
  try {
    await writePrivateFile(modelProvidersPath(dataDir), `${JSON.stringify({ activeId: settings.activeId, providers }, null, 2)}\n`)
  } catch {
    throw new Error('MODEL_PROVIDER_SAVE_FAILED')
  }
}

export function summarizeModelProviders(
  settings: ModelProviderSettings,
): ModelProviderSettingsSummary {
  return {
    activeId: settings.activeId,
    providers: settings.providers.map((provider) => ({
      ...(provider.source && { source: provider.source }),
      id: provider.id,
      name: provider.name,
      baseUrl: provider.source === 'linksense' ? '' : provider.baseUrl,
      ...(provider.protocol && { protocol: provider.protocol }),
      ...(provider.anthropicAuth && { anthropicAuth: provider.anthropicAuth }),
      defaultModel: provider.defaultModel,
      apiKeyConfigured: Boolean(provider.apiKey || provider.encryptedApiKey),
      ...(provider.encryptedApiKey && !provider.encryptedApiKey.startsWith(localKeyPrefix) && { apiKeyNeedsReentry: true }),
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
    if (!item || typeof item.id !== 'string' || !providerIdPattern.test(item.id) || managedId.test(item.id))
      throw new Error('Invalid model provider id')
    if (seen.has(item.id)) throw new Error('Duplicate model provider id')
    seen.add(item.id)
    if (typeof item.name !== 'string' || !item.name.trim())
      throw new Error('Model provider name is required')
    const endpoints = normalizeEndpoints(item)
    const keep = item.apiKey === undefined ? previous.get(item.id) : undefined
    const sameEndpoint = keep && sameProviderEndpoint(keep, endpoints)
    if (item.source === 'magpie' && (!isMagpieEndpoint(endpoints.baseUrl) || endpoints.protocol || keep?.additionalEndpoints ||
      item.apiKey || keep?.apiKey || keep?.encryptedApiKey))
      throw new Error('Invalid local gateway')
    if (keep && (keep.apiKey || keep.encryptedApiKey) && !sameEndpoint)
      throw new Error('MODEL_PROVIDER_ENDPOINT_CHANGED')
    return {
      ...(item.source && { source: item.source }),
      id: item.id,
      name: item.name.trim().slice(0, 120),
      ...endpoints,
      ...(sameEndpoint && keep.additionalEndpoints && { additionalEndpoints: keep.additionalEndpoints }),
      apiKey: item.apiKey ?? keep?.apiKey ?? '',
      ...(keep?.encryptedApiKey ? { encryptedApiKey: keep.encryptedApiKey } : {}),
      defaultModel: typeof item.defaultModel === 'string' ? item.defaultModel.trim() : '',
      models: normalizeModels(item.models),
    }
  })
  if (input.activeId && !managedId.test(input.activeId) && !seen.has(input.activeId))
    throw new Error('MODEL_PROVIDER_INCOMPATIBLE')
  return { activeId: input.activeId || (providers.length === 1 ? providers[0].id : null), providers }
}

/** A server model is usable only with its signed-in account and a running relay. */
export function linkSenseProvider(
  scope: string, preference: Pick<LinkSenseServerModel, 'model' | 'models'>,
  relay: { url: string; token: string } | null,
): ModelProviderConfig | undefined {
  const { model, models } = preference
  if (!relay || !model || !models.some(item => item.id === model)) return
  return {
    id: 'linksense-server-' + createHash('sha256').update(scope).digest('hex'),
    name: 'LinkSense', source: 'linksense', baseUrl: relay.url, apiKey: relay.token,
    defaultModel: model,
    models: models.map(({ id, name, contextWindow, supportsImageInput, supported_reasoning_efforts,
      default_reasoning_effort, selected_reasoning_effort }) => ({
      id, name, contextWindow, supportsImageInput,
      reasoning: { levels: supported_reasoning_efforts, defaultLevel: selected_reasoning_effort ?? default_reasoning_effort },
    })),
  }
}

export function modelProviderCatalog(dataDir: string, server?: ModelProviderConfig): ModelProviderSettings {
  const settings = loadModelProviderSettings(dataDir)
  if (server) settings.providers.push(server)
  if (!settings.activeId && settings.providers.length === 1) settings.activeId = settings.providers[0].id
  return settings
}

function selectedProvider(dataDir: string, providerId?: string, server?: ModelProviderConfig): ModelProviderConfig {
  if (providerId === '') throw new Error('MODEL_PROVIDER_SELECTION_REQUIRED')
  const settings = modelProviderCatalog(dataDir, server)
  const id = providerId ?? settings.activeId
  if (!id) throw new Error('MODEL_PROVIDER_REQUIRED')
  const provider = settings.providers.find(item => item.id === id)
  if (!provider) throw new Error('MODEL_PROVIDER_INCOMPATIBLE')
  return provider
}

export async function validateSharedModelSelection(
  dataDir: string, providerId: string | undefined, modelId: string | undefined, server?: ModelProviderConfig,
): Promise<void> {
  const provider = selectedProvider(dataDir, providerId, server)
  const selected = modelId ?? (provider.defaultModel || provider.models[0]?.id)
  if (!selected || selected !== provider.defaultModel && !provider.models.some(item => item.id === selected))
    throw new Error('MODEL_PROVIDER_MODEL_MISSING')
  if (provider.encryptedApiKey) await readProviderKey(provider, new DesktopCredentialStore(dataDir))
}

export function changedProviderIds(previous: ModelProviderSettings, next: ModelProviderSettings): string[] {
  return previous.providers.filter(provider => {
    const current = next.providers.find(item => item.id === provider.id)
    return !current || !sameProviderEndpoint(provider, current) || current.source !== provider.source ||
      current.anthropicAuth !== provider.anthropicAuth || current.apiKey !== provider.apiKey ||
      current.encryptedApiKey !== provider.encryptedApiKey
  }).map(provider => provider.id)
}

export const sharedModelConfigSchema = z.strictObject({
  providerId: z.string().regex(providerIdPattern),
  name: z.string(),
  protocol: z.enum(['responses', 'anthropic-messages']),
  baseUrl: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/u).refine(value => URL.canParse(value)),
  apiKey: z.string().regex(/^[\w-]{43}$/u),
  defaultModel: modelIdentifierSchema,
  models: z.array(modelProviderModelSchema.strict().extend({ id: z.string().min(1) })),
}).refine(config => config.models.some(model => model.id === config.defaultModel))
export type SharedModelConfig = z.infer<typeof sharedModelConfigSchema>

async function providerRoute(
  dataDir: string,
  provider: ModelProviderConfig,
  gateway: ModelGatewayRoute | null,
  modelId?: string,
) {
  if (!gateway) throw new Error('MODEL_PROVIDER_INCOMPATIBLE')
  // A save that revokes this route while credentials are loading must not mint a new token for the old catalog.
  const apiKey = gateway.issueToken(provider.id)
  let models = provider.models.slice()
  if (provider.source === 'magpie') {
    // Refresh enabled models only when opening a session.
    const available = await discoverModelProviderModels(dataDir, { source: 'magpie', baseUrl: provider.baseUrl })
      .catch(error => { throw new Error(failureWithDetail('MAGPIE_UNAVAILABLE', describeFailureCause(error))) })
    const live = new Map(available.map(model => [model.id, model]))
    models = models.flatMap(model => live.has(model.id) ? [{ ...model, ...live.get(model.id) }] : [])
    if (!models.some(model => model.id === provider.defaultModel)) throw new Error('MAGPIE_MODEL_MISSING')
  } else {
    if (provider.defaultModel && !models.some(model => model.id === provider.defaultModel)) {
      models.unshift({ id: provider.defaultModel, name: provider.defaultModel })
    }
    await readProviderKey(provider, new DesktopCredentialStore(dataDir))
  }
  const defaultModel = modelId || provider.defaultModel || models[0]?.id
  if (!defaultModel || !models.some(model => model.id === defaultModel) || /^-|[\x00-\x1f\x7f]/u.test(defaultModel))
    throw new Error('MODEL_PROVIDER_MODEL_MISSING')
  return { baseUrl: gateway.url, apiKey, defaultModel, models }
}

export async function resolveSharedModelConfig(
  dataDir: string,
  agent: AgentId,
  providerId: string | undefined,
  gateway: ModelGatewayRoute | null,
  server?: ModelProviderConfig,
  modelId?: string,
): Promise<SharedModelConfig> {
  const provider = selectedProvider(dataDir, providerId, server)
  return {
    providerId: provider.id,
    name: provider.name,
    protocol: agent === 'claude' ? 'anthropic-messages' : 'responses',
    ...await providerRoute(dataDir, provider, gateway, modelId),
  }
}

// The native Core stamps these fields itself. This response travels back only
// over Core's private worker pipe, never over a renderer IPC channel.
const sharedModelRequest = z.strictObject({
  agent: localAgentIdSchema,
  task_id: z.string().min(1),
  request_id: z.string().min(1),
  provider_id: z.string().optional(),
  model_id: z.string().min(1).max(512).optional(),
})

export async function resolveSharedRuntimeModelRequest(
  dataDir: string, id: string | number, params: unknown,
  gateway: ModelGatewayRoute | null, server?: ModelProviderConfig,
): Promise<SharedModelConfig> {
  const request = sharedModelRequest.safeParse(params)
  if (!request.success || request.data.request_id !== id) throw new Error('Invalid model configuration request')
  const { agent, provider_id, model_id } = request.data
  return resolveSharedModelConfig(dataDir, agent, provider_id, gateway, server, model_id)
}

async function apiKeyFor(input: DiscoverModelsInput, dataDir: string, fetchImpl: typeof fetch,
  signal: AbortSignal, credentials: ModelKeyReader): Promise<string> {
  if (input.source === 'magpie') {
    if (input.apiKey || input.providerId) throw new Error('Invalid local gateway')
    return magpieIdentity(input.baseUrl, fetchImpl, signal)
  }
  if (typeof input.apiKey === 'string') return input.apiKey
  if (!input.providerId) return ''
  const saved = loadModelProviderSettings(dataDir).providers.find(p => p.id === input.providerId)
  if (!saved || (!saved.apiKey && !saved.encryptedApiKey)) return ''
  if (!sameProviderEndpoint(saved, input)) throw new Error('MODEL_PROVIDER_ENDPOINT_CHANGED')
  return readProviderKey(saved, credentials)
}

export async function resolveModelProviderForGateway(
  dataDir: string,
  providerId: string,
  server?: ModelProviderConfig,
): Promise<ModelProviderConfig | null> {
  const provider = modelProviderCatalog(dataDir, server).providers.find(item => item.id === providerId)
  if (!provider) return null
  const apiKey = provider.source === 'magpie'
    ? await magpieIdentity(provider.baseUrl, fetch)
    : await readProviderKey(provider, new DesktopCredentialStore(dataDir))
  const resolved = { ...provider, apiKey }
  delete resolved.encryptedApiKey
  return resolved
}

export function anthropicBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/v1$/u, '')
}

export function providerHeaders(key: string, protocol: ProviderProtocol, auth?: 'bearer' | 'api-key'): Record<string, string> {
  if (protocol === 'anthropic-messages') return {
    'anthropic-version': '2023-06-01',
    ...(key ? auth === 'api-key' ? { 'x-api-key': key } : { Authorization: `Bearer ${key}` } : {}),
  }
  return key ? { Authorization: `Bearer ${key}` } : {}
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

const opaqueProviderValue = /^[\w.-]{32,}$/u

function transportReason(error: unknown, key: string, baseUrl: string): string {
  const message = describeFailureCause(error, key, baseUrl)
  return opaqueProviderValue.test(message) ? '' : message
}

function providerErrorMessage(value: unknown, key: string): string {
  if (!value || typeof value !== 'object') return ''
  if (('error' in value && value.error != null) || ('type' in value && (value.type === 'response.failed' || value.type === 'error')))
    return safeFailureText(failureText(value), key)
  return ''
}

async function boundedJson(response: Response, signal: AbortSignal, byteLimit: number, key = ''): Promise<unknown> {
  if (response.redirected || signal.aborted) {
    void response.body?.cancel().catch(() => undefined)
    throw new DiscoveryFailure('Model discovery failed')
  }
  if (!response.ok) {
    const reason = safeFailureText(failureText(await readProviderError(response, signal)), key)
    throw new DiscoveryFailure('Model discovery failed (HTTP ' + response.status + ')' + (reason ? '\n' + reason : ''))
  }
  return JSON.parse(await boundedText(response, signal, byteLimit))
}

/** Only inspect bounded error responses. HTML pages and opaque token bodies are not diagnostics. */
export async function readProviderError(response: Response, signal: AbortSignal): Promise<unknown> {
  try {
    const text = (await boundedText(response, signal, 64 * 1024)).trim()
    const plain = /^text\/plain\b/i.test(response.headers.get('content-type') ?? '')
    const value: unknown = plain && !['<', '{', '['].includes(text.charAt(0)) ? text : JSON.parse(text)
    return typeof value === 'string' && opaqueProviderValue.test(value) ? undefined : value
  } catch {
    signal.throwIfAborted()
    return undefined
  }
}

async function boundedText(response: Response, signal: AbortSignal, byteLimit: number): Promise<string> {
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
    return text + decoder.decode()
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
  cancel?: AbortSignal,
  credentials: ModelKeyReader = new DesktopCredentialStore(dataDir),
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
    const key = await apiKeyFor({ ...input, baseUrl }, dataDir, fetchImpl, signal, credentials)
    // Credential reads may finish after the user switches endpoints.
    if (signal.aborted) throw interrupted()
    let response: Response
    try {
      const protocol = input.protocol ?? 'responses'
      const url = protocol === 'anthropic-messages' ? `${anthropicBaseUrl(baseUrl)}/v1/models` : `${baseUrl}/models`
      response = await fetchImpl(url, {
        redirect: 'error',
        headers: {
          Accept: 'application/json',
          ...providerHeaders(key, protocol, input.anthropicAuth),
        },
        signal,
      })
    } catch (error) {
      if (signal.aborted) throw interrupted()
      const reason = transportReason(error, key, baseUrl)
      throw new DiscoveryFailure('Model discovery failed' + (reason ? '\n' + reason : ''))
    }
    try {
      const value = await boundedJson(response, signal, discoveryByteLimit, key)
      const reason = providerErrorMessage(value, key)
      if (reason) throw new DiscoveryFailure('Model discovery failed\n' + reason)
      const { data } = modelEnvelope.parse(value)
      if (data.length > discoveryModelLimit) throw new DiscoveryFailure('MODEL_PROVIDER_DISCOVERY_TOO_LARGE')
      const models = normalizeModels(data, discoveredModel)
      if (!models.length) throw new DiscoveryFailure('The server returned no models')
      return models
    } catch (error) {
      // Parser errors can include the entire response.
      if (error instanceof DiscoveryFailure) throw error
      throw new Error('Model discovery failed')
    }
  }
  // Credential reads and uncooperative fetches may outlive the request.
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
const chatProbe = z.object({ choices: z.array(z.object({
  delta: z.object({ content: z.string().nullish() }).optional(),
  finish_reason: z.string().nullish(),
})) })
const messageProbe = z.object({
  type: z.string(),
  delta: z.object({ type: z.string().optional(), text: z.string().optional() }).optional(),
})

function hasProbeText(item: unknown): boolean {
  const message = assistantMessage.safeParse(item)
  return message.success && message.data.content.some(part => part.type === 'output_text' && part.text?.trim())
}

/** Check the streaming Responses contract used by Codex, including its terminal event.
 * A successful HTTP status, a partial reply or a Chat Completions body is insufficient. */
async function readProbeStream(response: Response, signal: AbortSignal, protocol: ProviderProtocol, key: string): Promise<ModelProbeResult> {
  if (response.redirected) {
    void response.body?.cancel().catch(() => undefined)
    return 'failed'
  }
  if (!response.ok) {
    const message = safeFailureText(failureText(await readProviderError(response, signal)), key)
    if (message) return { message }
    return response.status === 401 || response.status === 403 ? 'unauthorized' : 'failed'
  }
  if (/^application\/json\b/iu.test(response.headers.get('content-type') ?? '')) {
    const message = providerErrorMessage(await readProviderError(response, signal), key)
    return message ? { message } : 'incompatible'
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
    let finished = false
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
        if (protocol === 'chat-completions' && data === '[DONE]') return text && finished ? 'success' : 'incompatible'
        let value: unknown
        try { value = JSON.parse(data) } catch { return 'incompatible' }
        const message = providerErrorMessage(value, key)
        if (message) return { message }
        if (protocol === 'chat-completions') {
          const chunk = chatProbe.safeParse(value)
          if (!chunk.success) return 'incompatible'
          for (const choice of chunk.data.choices) {
            text ||= !!choice.delta?.content?.trim()
            finished ||= choice.finish_reason === 'stop' || choice.finish_reason === 'length'
          }
          continue
        }
        if (protocol === 'anthropic-messages') {
          const chunk = messageProbe.safeParse(value)
          if (!chunk.success || chunk.data.type === 'error') return 'incompatible'
          if (chunk.data.type === 'content_block_delta' && chunk.data.delta?.type === 'text_delta')
            text ||= !!chunk.data.delta.text?.trim()
          if (chunk.data.type === 'message_stop') return text ? 'success' : 'incompatible'
          continue
        }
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
  credentials: ModelKeyReader = new DesktopCredentialStore(dataDir),
): Promise<ModelProbeResult> {
  const parsed = probeInput.safeParse(value)
  if (!parsed.success) return 'invalidInput'
  const input = parsed.data
  let baseUrl: string
  try { baseUrl = normalizeBaseUrl(input.baseUrl) } catch { return 'invalidInput' }
  const controller = new AbortController()
  const { signal } = controller
  let key = ''
  const run = async (): Promise<ModelProbeResult> => {
    try {
      key = await apiKeyFor({ ...input, baseUrl }, dataDir, fetchImpl, signal, credentials)
    } catch (error) {
      if (error instanceof Error && error.message === 'MODEL_PROVIDER_ENDPOINT_CHANGED') return 'endpointChanged'
      if (error instanceof Error && error.message === 'MODEL_PROVIDER_SETTINGS_UNREADABLE') return 'unreadable'
      return 'keyUnavailable'
    }
    // A delayed credential read must not start a request after timeout.
    signal.throwIfAborted()
    const protocol = input.protocol ?? 'responses'
    const url = protocol === 'anthropic-messages' ? `${anthropicBaseUrl(baseUrl)}/v1/messages`
      : protocol === 'chat-completions' ? `${baseUrl}/chat/completions` : `${baseUrl}/responses`
    const body = protocol === 'responses' ? {
      model: input.model,
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Reply with OK.' }] }],
      stream: true, store: false, max_output_tokens: 128,
    } : {
      model: input.model, messages: [{ role: 'user', content: 'Reply with OK.' }], stream: true,
      max_tokens: 128,
    }
    const response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...providerHeaders(key, protocol, input.anthropicAuth),
      },
      body: JSON.stringify(body),
    })
    return readProbeStream(response, signal, protocol, key)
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
  } catch (error) {
    if (signal.aborted) return 'timeout'
    const message = transportReason(error, key, baseUrl)
    return message ? { message } : 'failed'
  } finally {
    clearTimeout(timer)
  }
}
