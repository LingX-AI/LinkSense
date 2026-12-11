export interface ModelProviderModel {
  id: string
  name: string
}

/** Persisted in the desktop's own data directory; never returned to the renderer. */
export interface ModelProviderConfig {
  id: string
  name: string
  baseUrl: string
  apiKey: string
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
  id: string
  name: string
  baseUrl: string
  defaultModel: string
  apiKeyConfigured: boolean
  models: ModelProviderModel[]
}

export interface ModelProviderSettingsSummary {
  activeId: string | null
  followServerModel: boolean
  providers: ModelProviderSummary[]
}

export interface SaveModelProviderItem {
  id: string
  name: string
  baseUrl: string
  /** Omit to keep the stored key; an empty string clears it. */
  apiKey?: string
  defaultModel: string
  models: ModelProviderModel[]
}

export interface SaveModelProvidersInput {
  activeId: string | null
  followServerModel?: boolean
  providers: SaveModelProviderItem[]
}

export interface LinkSenseServerModel {
  configured: boolean
  model: string | null
  models: ModelProviderModel[]
  selectedReasoningEffort: string | null
}

export interface DiscoverModelsInput {
  baseUrl: string
  /** Omit to reuse the stored key for `providerId`. */
  apiKey?: string
  providerId?: string
}

export interface DiscoverModelsResult {
  models: ModelProviderModel[]
}

export interface UpdateCheckResult {
  currentVersion: string
  latestVersion: string | null
  available: boolean
  releaseUrl: string | null
  error: string | null
}
