import { z } from 'zod'
import {
  type DiscoverModelsInput, type ModelProviderEndpoints, type ModelProviderModel, type ModelProviderSettingsSummary,
  type ModelProviderSummary, type SaveModelProviderItem, type SaveModelProvidersInput,
} from '../../shared/model-providers.ts'
import { normalizeLinkSenseServerUrl } from '../../shared/linksense-server-url.ts'

export type DraftState = 'clean' | 'dirty' | 'saving'
export interface ProviderDraft extends SaveModelProviderItem {
  apiKey: string
  clearKey: boolean
  original?: ModelProviderSummary
}

// Local validation for inline feedback. Main still validates each IPC request.
const httpUrl = z.url({ protocol: /^https?$/u })
export function cleanSettingsUrl(value: string, kind: 'server' | 'provider'): string | null {
  if (kind === 'server') return normalizeLinkSenseServerUrl(value)
  const parsed = httpUrl.safeParse(value.trim())
  if (!parsed.success || /[?#]/u.test(parsed.data)) return null
  const url = new URL(parsed.data)
  if (url.username || url.password) return null
  return url.href.replace(/\/+$/u, '')
}

// Older manual configurations could keep their default outside the saved list.
export function configuredModels(provider?: ModelProviderSummary): ModelProviderModel[] {
  if (!provider) return []
  const { defaultModel, models } = provider
  return !defaultModel || models.some(model => model.id === defaultModel)
    ? models : [{ id: defaultModel, name: defaultModel }, ...models]
}

export function providerNameFor(draft: ProviderDraft): string {
  const base = cleanSettingsUrl(draft.baseUrl, 'provider')
  return draft.name.trim() || (base ? new URL(base).host.slice(0, 120) : '')
}

// Discovery may enrich a selection but must never opt the user into additional models.
export function providerSelection(draft: ProviderDraft, available: ModelProviderModel[]): ModelProviderModel[] {
  if (!available.length || !draft.models.length) return draft.models
  const catalog = new Map(available.map(model => [model.id, model]))
  return draft.models.map(model => {
    const current = catalog.get(model.id)
    return current ? { ...model, ...current } : model
  })
}

export function draftForProvider(provider?: ModelProviderSummary): ProviderDraft {
  return {
    ...(provider?.source === 'magpie' && { source: provider.source }),
    id: provider?.id ?? crypto.randomUUID(),
    name: provider?.name ?? '',
    baseUrl: provider?.baseUrl ?? '',
    ...(provider?.protocol && { protocol: provider.protocol }),
    ...(provider?.anthropicAuth && { anthropicAuth: provider.anthropicAuth }),
    defaultModel: provider?.defaultModel ?? '',
    models: configuredModels(provider),
    original: provider,
    apiKey: '',
    clearKey: false,
  }
}

function endpointSignature(provider: ModelProviderEndpoints | undefined) {
  const protocol = provider?.protocol ?? 'responses'
  const endpoint = provider
    ? cleanSettingsUrl(provider.baseUrl, 'provider') ?? provider.baseUrl
    : ''
  return JSON.stringify([protocol, endpoint])
}

export function hasProviderChanges(draft: ProviderDraft): boolean {
  const original = draft.original
  const models = configuredModels(original)
  return draft.source !== original?.source || draft.clearKey || draft.apiKey !== '' || draft.name !== (original?.name ?? '') ||
    endpointSignature(draft) !== endpointSignature(original) ||
    (draft.anthropicAuth ?? 'bearer') !== (original?.anthropicAuth ?? 'bearer') ||
    draft.defaultModel !== (original?.defaultModel ?? '') || draft.models.length !== models.length ||
    draft.models.some((model, i) => models[i].id !== model.id || models[i].name !== model.name ||
      models[i].supportsImageInput !== model.supportsImageInput || models[i].contextWindow !== model.contextWindow ||
      models[i].maxOutputTokens !== model.maxOutputTokens)
}

export function updateProviderUrl(draft: ProviderDraft, baseUrl: string): ProviderDraft {
  const before = cleanSettingsUrl(draft.baseUrl, 'provider')
  return before && before === cleanSettingsUrl(baseUrl, 'provider')
    ? { ...draft, baseUrl }
    : { ...draft, baseUrl, apiKey: '', models: [], defaultModel: '', clearKey: false }
}

export function credentialRequired(draft: ProviderDraft): boolean {
  return !!draft.original?.apiKeyConfigured && !draft.apiKey && !draft.clearKey &&
    (draft.original.apiKeyNeedsReentry === true || endpointSignature(draft) !== endpointSignature(draft.original))
}

export function endpointFor(draft: ProviderDraft): DiscoverModelsInput {
  if (draft.source === 'magpie') return { source: draft.source, baseUrl: draft.baseUrl }
  const protocol = draft.protocol ?? 'responses'
  return {
    baseUrl: draft.baseUrl,
    ...(protocol !== 'responses' && { protocol }),
    ...(draft.anthropicAuth && { anthropicAuth: draft.anthropicAuth }),
    ...(draft.clearKey ? { apiKey: '' } : draft.apiKey || !draft.original
      ? { apiKey: draft.apiKey } : { providerId: draft.id }),
  }
}

export function providerItem(draft: ProviderDraft): SaveModelProviderItem {
  const { id, baseUrl, defaultModel, models } = draft
  const { apiKey } = endpointFor(draft)
  return { id, name: providerNameFor(draft), baseUrl, defaultModel, models,
    ...(draft.protocol && { protocol: draft.protocol }),
    ...(draft.anthropicAuth && { anthropicAuth: draft.anthropicAuth }),
    ...(draft.source && { source: draft.source }), ...(apiKey !== undefined ? { apiKey } : {}) }
}

export function providerFailure(error: unknown, action: 'load' | 'save' | 'discover'): string {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('MODEL_PROVIDER_ENDPOINT_CHANGED')) return 'models.endpointChanged'
  if (message.includes('MODEL_PROVIDER_KEY_UNAVAILABLE')) return 'models.keyUnavailable'
  if (message.includes('MODEL_PROVIDER_SETTINGS_UNREADABLE')) return 'models.unreadable'
  if (message.includes('MODEL_PROVIDER_SAVE_BUSY')) return 'nav.saving'
  if (message.includes('MAGPIE_UNAVAILABLE')) return 'models.magpieOffline'
  if (action === 'discover') {
    if (/HTTP (401|403)\b/u.test(message)) return 'modelProbe.unauthorized'
    if (message.includes('The server returned no models')) return 'providerForm.noModels'
    return 'providerForm.discoveryFailed'
  }
  return action === 'save' ? 'providerForm.saveFailed' : 'models.unreadable'
}

export function discoveryFailure(error: unknown): { key: string; manual: boolean; reason?: string } {
  const raw = error instanceof Error ? error.message : String(error)
  const [message, ...lines] = raw.split('\n')
  const detail = lines.length && /Model discovery failed(?: \(HTTP \d{3}\))?$/u.test(message)
    ? { reason: lines.join('\n') } : {}
  if (/HTTP (404|405|501)\b/u.test(message)) return { key: 'modelDiscovery.unsupported', manual: true, ...detail }
  if (message.includes('MODEL_PROVIDER_DISCOVERY_TIMEOUT')) return { key: 'modelDiscovery.timeout', manual: false }
  if (message.includes('MODEL_PROVIDER_DISCOVERY_TOO_LARGE')) return { key: 'modelDiscovery.tooLarge', manual: true }
  const key = providerFailure(message, 'discover')
  return {
    key: key === 'providerForm.discoveryFailed' ? 'modelDiscovery.failed' : key,
    manual: key === 'providerForm.noModels',
    ...detail,
  }
}

export function instanceFailure(error: unknown): { key: string; version?: string } {
  const message = error instanceof Error ? error.message : String(error)
  const version = /LinkSense requires desktop (\d+\.\d+\.\d+) or newer/u.exec(message)?.[1]
  if (version) return { key: 'providerForm.upgrade', version }
  if (message.includes('DESKTOP_ENDPOINT_UNAVAILABLE')) return { key: 'providerForm.desktopUnavailable' }
  return { key: message.includes('timed out') ? 'providerForm.timeout' : 'providerForm.checkFailed' }
}

export const toSaveItems = (providers: ModelProviderSummary[]): SaveModelProviderItem[] =>
  providers.filter(provider => provider.source !== 'linksense').map((provider) => ({
    ...(provider.source === 'magpie' && { source: provider.source }),
    id: provider.id,
    name: provider.name,
    baseUrl: provider.baseUrl,
    ...(provider.protocol && { protocol: provider.protocol }),
    ...(provider.anthropicAuth && { anthropicAuth: provider.anthropicAuth }),
    defaultModel: provider.defaultModel,
    models: provider.models,
  }))

export function saveProviderDraft(settings: ModelProviderSettingsSummary, draft: ProviderDraft): SaveModelProvidersInput {
  const providers = toSaveItems(settings.providers)
  const index = providers.findIndex(provider => provider.id === draft.id)
  if (index < 0) providers.push(providerItem(draft))
  else providers[index] = providerItem(draft)
  const activeId = index < 0 ? settings.activeId ?? draft.id : settings.activeId
  return { providers, activeId }
}
