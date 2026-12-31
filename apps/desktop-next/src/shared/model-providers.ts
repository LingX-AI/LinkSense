import { modelContextWindowSchema, type CodexModelReasoningCatalog, type ReasoningEffort } from '@linksense/shared'
import { z } from 'zod'

export const providerProtocolSchema = z.enum(['responses', 'chat-completions', 'anthropic-messages'])
export type ProviderProtocol = z.infer<typeof providerProtocolSchema>
export const anthropicAuthSchema = z.enum(['bearer', 'api-key'])

export interface ModelProviderEndpoints {
  baseUrl: string
  /** Older providers were configured for the Responses API. */
  protocol?: ProviderProtocol
  anthropicAuth?: z.infer<typeof anthropicAuthSchema>
}

export interface ModelGatewayRoute {
  readonly url: string
  issueToken(providerId: string): string
}

export const sharedModelSelectionSchema = z.strictObject({
  provider_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/u),
  model_id: z.string().min(1).max(512).regex(/^[^\s\x00-\x1f\x7f-][^\x00-\x1f\x7f]*$/u),
})

export const magpieFailureSchema = z.enum(['MAGPIE_UNAVAILABLE', 'MAGPIE_MODEL_MISSING'])
export const runtimeModelFailureSchema = z.enum([
  ...magpieFailureSchema.options,
  'MODEL_PROVIDER_REQUIRED',
  'MODEL_PROVIDER_SELECTION_REQUIRED',
  'MODEL_PROVIDER_INCOMPATIBLE',
  'MODEL_PROVIDER_MODEL_MISSING',
  'MODEL_PROVIDER_SETTINGS_UNREADABLE',
  'MODEL_PROVIDER_SAVE_FAILED',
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
  source?: 'magpie' | 'linksense'
  id: string
  name: string
  apiKey: string
  encryptedApiKey?: string
  /** Kept only to preserve the credential binding of providers saved before per-agent routing was removed. */
  additionalEndpoints?: Partial<Record<ProviderProtocol, string>>
  defaultModel: string
  models: ModelProviderModel[]
}

export interface ModelProviderSettings {
  activeId: string | null
  providers: ModelProviderConfig[]
}

/** Renderer-facing provider without the API key. */
export interface ModelProviderSummary extends ModelProviderEndpoints {
  source?: 'magpie' | 'linksense'
  id: string
  name: string
  defaultModel: string
  apiKeyConfigured: boolean
  apiKeyNeedsReentry?: true
  models: ModelProviderModel[]
}

export interface ModelProviderSettingsSummary {
  activeId: string | null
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

/** Only a bounded, redacted failure message may accompany a probe failure. */
export type ModelProbeResult =
  | { message: string }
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

export interface UpdateAsset {
  name: string
  size: number
  /** Lower-case hex SHA-256 from the GitHub release asset digest when available. */
  sha256: string | null
}

export interface UpdateCheckResult {
  currentVersion: string
  latestVersion: string | null
  available: boolean
  releaseUrl: string | null
  error: string | null
  /** macOS arm64 DMG attachment for the semi-automatic in-app download flow. */
  asset?: UpdateAsset
}

export interface UpdateDownloadProgress {
  version: string
  received: number
  total: number
}

export type UpdateDownloadErrorCode =
  | 'UPDATE_CHECK_FAILED'
  | 'UPDATE_NOT_AVAILABLE'
  | 'UPDATE_DOWNLOAD_FAILED'
  | 'UPDATE_CHECKSUM_MISMATCH'
  | 'UPDATE_VERIFY_FAILED'
  | 'UPDATE_OPEN_FAILED'

export type UpdateDownloadResult =
  | {
      ok: true
      version: string
      fileName: string
      size: number
      opened: boolean
    }
  | {
      ok: false
      error: UpdateDownloadErrorCode
    }
