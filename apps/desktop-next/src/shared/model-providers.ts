import { modelContextWindowSchema, type CodexModelReasoningCatalog, type ReasoningEffort } from '@linksense/shared'
import { z } from 'zod'

export const magpieFailureSchema = z.enum(['MAGPIE_UNAVAILABLE', 'MAGPIE_MODEL_MISSING'])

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
export interface ModelProviderConfig {
  source?: 'magpie'
  id: string
  name: string
  baseUrl: string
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
export interface ModelProviderSummary {
  source?: 'magpie'
  id: string
  name: string
  baseUrl: string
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

export interface SaveModelProviderItem {
  source?: 'magpie'
  id: string
  name: string
  baseUrl: string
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
