import { modelContextWindowSchema, modelIdentifierSchema } from '@linksense/shared'
import type { ModelProviderModel as Model } from '../../shared/model-providers'

export interface CatalogRow {
  model: Model
  source?: Model
  enabled: boolean
}

export type TokenField = 'contextWindow' | 'maxOutputTokens'
export type MetadataField = TokenField | 'supportsImageInput'

export function catalogRows(available: Model[], selected: Model[]): CatalogRow[] {
  const chosen = new Map(selected.map(model => [model.id, model]))
  const known = new Set(available.map(model => model.id))
  // Missing or manual entries stay accessible even with a paged provider catalog.
  const rows: CatalogRow[] = selected.filter(model => !known.has(model.id)).map(model => ({ model, enabled: true }))
  for (const source of available) {
    const stored = chosen.get(source.id)
    const model = { ...stored, ...source }
    if (stored) {
      if (stored.contextWindow !== undefined) model.contextWindow ??= stored.contextWindow
      if (stored.maxOutputTokens !== undefined) model.maxOutputTokens ??= stored.maxOutputTokens
      if (stored.supportsImageInput !== undefined) model.supportsImageInput ??= stored.supportsImageInput
    }
    rows.push({ model, source, enabled: !!stored })
  }
  return rows
}

export function filterCatalog(rows: CatalogRow[], query: string): CatalogRow[] {
  const id = query.trim()
  if (!id) return rows
  const term = id.toLowerCase()
  const matches = rows.filter(({ model }) => model.id.toLowerCase().includes(term) || model.name.toLowerCase().includes(term))
  const index = matches.findIndex(row => row.model.id === id)
  if (index > 0) matches.unshift(...matches.splice(index, 1))
  return matches
}

export function updateSelection(selected: Model[], current: string, targets: Model[], enable: boolean):
  { models: Model[]; defaultModel: string } {
  const next = new Map(selected.map(model => [model.id, model]))
  for (const model of targets) {
    if (!enable) next.delete(model.id)
    else if (!next.has(model.id)) next.set(model.id, model)
  }
  const models = [...next.values()]
  return { models, defaultModel: next.has(current) ? current : models[0]?.id ?? '' }
}

export function manualModels(value: string, available: Model[]): Model[] | null {
  const source = new Map(available.map(model => [model.id, model]))
  const models: Model[] = []
  for (const id of new Set(value.split(/[\s,，、]+/u).filter(Boolean))) {
    if (!modelIdentifierSchema.safeParse(id).success) return null
    models.push(source.get(id) ?? { id, name: id })
  }
  return models
}

export function parseTokenLimit(value: string): number | null | undefined {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const parsed = modelContextWindowSchema.safeParse(Number(trimmed))
  return /^[1-9]\d*$/u.test(trimmed) && parsed.success ? parsed.data : null
}

export function withMetadata<K extends MetadataField>(row: CatalogRow, field: K, value: Model[K]): Model {
  if (!row.enabled || row.source?.[field] !== undefined) return row.model
  const model = { ...row.model }
  if (value === undefined) delete model[field]
  else model[field] = value
  return model
}
