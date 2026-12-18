import { modelContextWindowSchema, type CodexModelReasoningCatalog, type ReasoningEffort } from '@linksense/shared'
import { z } from 'zod'
import type { AgentId } from './local-agents.ts'

export const providerProtocolSchema = z.enum(['responses', 'chat-completions', 'anthropic-messages'])
export type ProviderProtocol = z.infer<typeof providerProtocolSchema>
export const providerEndpointsSchema = z.partialRecord(providerProtocolSchema, z.string())
export const anthropicAuthSchema = z.enum(['bearer', 'api-key'])

export interface ModelProviderEndpoints {
  baseUrl: string
  /** Older providers were configured for the Responses API. */
  protocol?: ProviderProtocol
  additionalEndpoints?: z.infer<typeof providerEndpointsSchema>
  anthropicAuth?: z.infer<typeof anthropicAuthSchema>
}

export function providerEndpoint(provider: ModelProviderEndpoints, protocol: ProviderProtocol): string | undefined {
  return (provider.protocol ?? 'responses') === protocol ? provider.baseUrl : provider.additionalEndpoints?.[protocol]
}

export function sharedEndpointFor(agent: AgentId, provider: ModelProviderEndpoints) {
  const protocols: ProviderProtocol[] = agent === 'codex' ? ['responses']
    : agent === 'claude' ? ['anthropic-messages']
      : [provider.protocol ?? 'responses', ...providerProtocolSchema.options]
  for (const protocol of protocols) {
    const baseUrl = providerEndpoint(provider, protocol)
    // DSH's native pi-ai adapter uses Anthropic's API-key header.
    if (agent === 'dsh' && protocol === 'anthropic-messages' && provider.anthropicAuth !== 'api-key') continue
    if (baseUrl) return { protocol, baseUrl }
  }
}

export const sharedModelSelectionSchema = z.strictObject({
  provider_id: z.string().regex(/^(?:[A-Za-z0-9][A-Za-z0-9_-]{0,119})?$/u),
  model_id: z.string().min(1).max(512).regex(/^[^\s\x00-\x1f\x7f-][^\x00-\x1f\x7f]*$/u).optional(),
})

export const magpieFailureSchema = z.enum(['MAGPIE_UNAVAILABLE', 'MAGPIE_MODEL_MISSING'])
export const runtimeModelFailureSchema = z.enum([
  ...magpieFailureSchema.options,
  'CLI_MODEL_CONFIG_INVALID',
  'MODEL_PROVIDER_INCOMPATIBLE',
  'MODEL_PROVIDER_MODEL_MISSING',
  'MODEL_PROVIDER_SETTINGS_UNREADABLE',
  'MODEL_PROVIDER_KEY_UNAVAILABLE',
])

// Native Codex accepts provider-advertised effort identifiers, including
// "none" and "persistent", outside the LinkSense server's own preference enum.
export const providerEffort = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/u)

/** Optional metadata is provider-supplied. Missing image support is distinct from false. */
export const modelProviderModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  contextWindow: modelContextWindowSchema.optional(),
  supportsImageInput: z.boolean().optional(),
  maxOutputTokens: modelContextWindowSchema.optional(),
  reasoning: z.object({
    levels: z.array(providerEffort).min(1).max(32),
    defaultLevel: providerEffort.optional(),
  }).refine(value => !value.defaultLevel || value.levels.includes(value.defaultLevel)).optional(),
})
export type ModelProviderModel = z.infer<typeof modelProviderModelSchema>

/** Main process only. Legacy and newly entered keys are protected on save. */
export interface ModelProviderConfig extends ModelProviderEndpoints {
  source?: 'magpie'
  id: string
  name: string
  apiKey: string
  encryptedApiKey?: string
  defaultModel: string
  models: ModelProviderModel[]
}

export interface ModelProviderSettings {
  activeId: string | null
  /** Prefer the signed-in server's selected model for local tasks. */
  followServerModel: boolean
  providers: ModelProviderConfig[]
}

/** Renderer-facing provider without the API key. */
export interface ModelProviderSummary extends ModelProviderEndpoints {
  source?: 'magpie'
  id: string
  name: string
  defaultModel: string
  apiKeyConfigured: boolean
  apiKeyNeedsReentry?: true
  models: ModelProviderModel[]
}

export interface ModelProviderSettingsSummary {
  activeId: string | null
  followServerModel: boolean
  providers: ModelProviderSummary[]
}

export interface SaveModelProviderItem extends ModelProviderEndpoints {
  source?: 'magpie'
  id: string
  name: string
  /** Omit to keep a stored key for the same endpoint. An empty string clears it. */
  apiKey?: string
  defaultModel: string
  models: ModelProviderModel[]
}

export interface SaveModelProvidersInput {
  activeId: string | null
  followServerModel?: boolean
  providers: SaveModelProviderItem[]
}

export type ServerModelChoice = ModelProviderModel & CodexModelReasoningCatalog['models'][number] & {
  selected_reasoning_effort?: ReasoningEffort
}

export interface LinkSenseServerModel {
  configured: boolean
  model: string | null
  models: ServerModelChoice[]
  selectedReasoningEffort: ReasoningEffort | null
}

export interface LinkSenseCloudModelTarget {
  accountScope: string
  /** Only an explicit null addresses the new-task preference. */
  conversationId: string | null
}

export interface LinkSenseCloudModelUpdate extends LinkSenseCloudModelTarget {
  selection: import('@linksense/shared').UpdateModelPreference
}

export type LinkSenseCloudModelResult =
  | { ok: true; preference: import('@linksense/shared').ModelPreference }
  | { ok: false; error: 'denied' | 'failed' }

export interface DiscoverModelsInput {
  source?: 'magpie'
  baseUrl: string
  protocol?: ProviderProtocol
  anthropicAuth?: z.infer<typeof anthropicAuthSchema>
  /** Omit to reuse a key only when the saved provider and endpoint both match. */
  apiKey?: string
  providerId?: string
}

export interface DiscoverModelsResult {
  models: ModelProviderModel[]
}

export interface ModelProbeInput extends DiscoverModelsInput {
  model: string
}

/** Fixed IPC result codes. Provider messages and model output stay in main. */
export type ModelProbeResult =
  | 'success'
  | 'invalidInput'
  | 'endpointChanged'
  | 'keyUnavailable'
  | 'unreadable'
  | 'unauthorized'
  | 'incompatible'
  | 'tooLarge'
  | 'timeout'
  | 'failed'

export interface UpdateCheckResult {
  currentVersion: string
  latestVersion: string | null
  available: boolean
  releaseUrl: string | null
  error: string | null
}
