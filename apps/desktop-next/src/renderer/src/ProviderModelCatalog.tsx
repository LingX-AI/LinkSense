import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckIcon, ChevronDownIcon, PlusIcon, RefreshCwIcon, SearchIcon } from 'lucide-react'
import type { ModelProviderModel as Model } from '../../shared/model-providers'
import { SettingsSelect } from './SettingsSection'
import {
  catalogRows, filterCatalog, manualModels, parseTokenLimit, updateSelection, withMetadata,
  type CatalogRow, type MetadataField,
} from './providerCatalogSelection'
import './providerModelCatalog.css'

interface Props {
  available: Model[]
  selected: Model[]
  defaultModel: string
  allowManual: boolean
  disabled: boolean
  onChange: (models: Model[], defaultModel: string) => void
  onInvalidChange: (invalid: boolean) => void
  onRefresh: () => void
}

const page = 20
const fields = ['contextWindow', 'maxOutputTokens', 'supportsImageInput'] as const
const limits = ['contextWindow', 'maxOutputTokens'] as const

export function ProviderModelCatalog({
  available, selected, defaultModel, allowManual, disabled, onChange, onInvalidChange, onRefresh,
}: Props) {
  const { t, i18n } = useTranslation()
  const id = useId()
  const list = useRef<HTMLDivElement>(null)
  const expandedRow = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(page)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [manual, setManual] = useState('')
  const [manualError, setManualError] = useState(false)
  // Only unfinished numbers stay local. Never put invalid values into the save or probe payload.
  const [errors, setErrors] = useState(new Map<string, string>())
  const rows = useMemo(() => catalogRows(available, selected), [available, selected])
  const filtered = useMemo(() => filterCatalog(rows, query), [rows, query])
  const visible = filtered.slice(0, limit)
  const checked = filtered.filter(row => row.enabled)
  const issue = errors.size > 0 && rows.find(({ model, enabled, source }) =>
    enabled && limits.some(field => source?.[field] === undefined && errors.has(model.id + ':' + field)))
  const invalid = !!issue || (allowManual && !!manual.trim())
  useLayoutEffect(() => { onInvalidChange(invalid) }, [invalid, onInvalidChange])
  useLayoutEffect(() => () => onInvalidChange(false), [onInvalidChange])

  // Only reveal on expansion. Editing a field must not move the list.
  useLayoutEffect(() => {
    expandedRow.current?.scrollIntoView({ block: 'nearest' })
  }, [expanded])

  const numbers = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language])
  function display(field: MetadataField, model: Model): string {
    const value = model[field]
    if (value === undefined) return t('providerCatalog.unknown')
    if (typeof value === 'boolean') return t(value ? 'providerCatalog.yes' : 'providerCatalog.no')
    return numbers.format(value)
  }
  function search(text: string) {
    setQuery(text)
    setLimit(page)
    list.current?.scrollTo(0, 0)
  }
  function select(targets: Model[], enable: boolean) {
    const next = updateSelection(selected, defaultModel, targets, enable)
    if (!enable && errors.size) {
      const updated = new Map(errors)
      for (const model of targets) for (const field of limits) updated.delete(model.id + ':' + field)
      setErrors(updated)
    }
    onChange(next.models, next.defaultModel)
  }
  function addManual() {
    const models = manualModels(manual, available)
    if (!models?.length) {
      setManualError(true)
      return
    }
    select(models, true)
    setManual('')
    setManualError(false)
    search('')
  }
  function update<K extends MetadataField>(row: CatalogRow, key: K, value: Model[K]) {
    const next = withMetadata(row, key, value)
    onChange(selected.map(model => model.id === next.id ? next : model), defaultModel)
  }

  function detail(row: CatalogRow, field: MetadataField) {
    const { model, source, enabled } = row
    const key = model.id + ':' + field
    const fromServer = source?.[field] !== undefined
    const label = t('providerCatalog.' + field)
    const error = errors.get(key)
    return (
      <div key={field} className="catalog-field">
        <span>{label}</span>
        {fromServer || !enabled ? (
          <span className="catalog-value">{display(field, model)}</span>
        ) : field === 'supportsImageInput' ? (
          <SettingsSelect name={field} aria-label={label} value={String(model[field] ?? '')}
            onChange={event => {
              const value = event.currentTarget.value
              update(row, field, value === '' ? undefined : value === 'true')
            }}>
            <option value="">{t('providerCatalog.unknown')}</option>
            <option value="true">{t('providerCatalog.yes')}</option>
            <option value="false">{t('providerCatalog.no')}</option>
          </SettingsSelect>
        ) : (
          <input className="settings-text-input" type="text" name={field} inputMode="numeric"
            autoComplete="off" spellCheck={false} aria-label={label}
            aria-invalid={error !== undefined} aria-describedby={error !== undefined ? id + field : undefined}
            value={error ?? model[field] ?? ''} placeholder={t('providerCatalog.optional')}
            onChange={event => {
              const raw = event.currentTarget.value
              const value = parseTokenLimit(raw)
              const next = new Map(errors)
              if (value === null) next.set(key, raw)
              else {
                next.delete(key)
                update(row, field, value)
              }
              setErrors(next)
            }} />
        )}
        {fromServer ? <small>{t('providerCatalog.source')}</small>
          : enabled && error !== undefined ? <span id={id + field} className="catalog-error">{t('providerCatalog.invalid')}</span>
          : enabled && <small>{t('providerCatalog.manual')}</small>}
      </div>
    )
  }

  if (!rows.length && !allowManual) return null
  return (
    <fieldset className="provider-catalog" disabled={disabled} onKeyDown={event => {
      if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.target instanceof HTMLButtonElement) return
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
        if (event.target instanceof HTMLTextAreaElement && event.shiftKey) return
        event.stopPropagation()
        event.preventDefault()
        if (event.target instanceof HTMLTextAreaElement && manual.trim()) addManual()
      }
    }}>
      <legend className="sr-only">{t('providerCatalog.title')}</legend>
      <div className="catalog-heading">
        <strong>{t('providerCatalog.title')}</strong>
        <span role="status">{available.length
          ? t('modelDiscovery.picked', { selected: selected.length, total: numbers.format(rows.length) })
          : t('providerCatalog.selected', { total: selected.length })}</span>
        <div className="catalog-actions">
          {checked.length < filtered.length && (
            <button type="button" className="provider-text-action" onClick={() => select(filtered.map(row => row.model), true)}>
              {t(query.trim() ? 'providerCatalog.selectMatches' : 'providerCatalog.selectAll')}
            </button>
          )}
          {checked.length > 0 && (
            <button type="button" className="provider-text-action" onClick={() => select(checked.map(row => row.model), false)}>
              {t(query.trim() ? 'providerCatalog.clearMatches' : 'providerCatalog.clearAll')}
            </button>
          )}
          {available.length > 0 && (
            <button type="button" className="icon-btn" onClick={onRefresh} disabled={invalid}
              title={t('modelDiscovery.refresh')} aria-label={t('modelDiscovery.refresh')}>
              <RefreshCwIcon size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      {allowManual && (
        <>
          <div className="catalog-manual">
            <textarea id="provider-model" className="settings-text-input" rows={1} autoComplete="off"
              aria-label={t('modelProbe.modelId')} spellCheck={false} aria-invalid={manualError}
              aria-describedby={manualError || manual.trim() ? id + '-manual' : undefined}
              placeholder={t('providerCatalog.placeholder')} value={manual}
              onChange={event => {
                setManualError(false)
                setManual(event.currentTarget.value)
              }} />
            <button type="button" className="settings-action" disabled={!manual.trim()} onClick={addManual}>
              <PlusIcon size={15} aria-hidden="true" /> {t('providerCatalog.add')}
            </button>
          </div>
          {manual.trim() && <span id={id + '-manual'} className={manualError ? 'catalog-error' : 'catalog-note'}>
            {t(manualError ? 'providerCatalog.invalidId' : 'providerCatalog.addHint')}
          </span>}
        </>
      )}
      {(rows.length > 1 || query) && (
        <label className="catalog-search">
          <SearchIcon size={15} aria-hidden="true" />
          <input type="search" autoComplete="off" spellCheck={false} className="settings-text-input"
            aria-label={t('providerCatalog.search')} placeholder={t('providerCatalog.search')}
            value={query} onChange={event => { event.stopPropagation(); search(event.currentTarget.value) }} />
        </label>
      )}
      {issue && (expanded !== issue.model.id || !visible.includes(issue)) && (
        <button className="provider-text-action catalog-error" type="button"
          onClick={() => {
            search(issue.model.id)
            setExpanded(issue.model.id)
            requestAnimationFrame(() => list.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus())
          }}>{t('providerCatalog.fix', { id: issue.model.id })}</button>
      )}
      {rows.length > 0 && (
        <div className="catalog-list" ref={list}>
          {visible.length === 0 && <span className="catalog-empty" role="status">{t('providerCatalog.noMatches')}</span>}
          {visible.map(row => {
            const { model, enabled } = row
            const open = expanded === model.id
            const primary = enabled && defaultModel === model.id
            const info = fields.filter(field => model[field] !== undefined)
            return (
              <div key={model.id} ref={open ? expandedRow : null} className="catalog-entry">
                <div className="catalog-summary">
                  <label className="catalog-choice">
                    <span className="catalog-check">
                      <input type="checkbox" className="catalog-select" checked={enabled}
                        aria-label={model.name === model.id ? model.id : model.name + ' · ' + model.id}
                        onChange={() => select([model], !enabled)} />
                      {enabled && <CheckIcon size={14} strokeWidth={2.5} aria-hidden="true" />}
                    </span>
                    <span className="catalog-model">
                      <strong translate="no">{model.name}</strong>
                      {model.name !== model.id && <code translate="no">{model.id}</code>}
                      {!open && info.length > 0 && (
                        <small>{info.map(field => t('providerCatalog.' + field) + ' ' + display(field, model)).join(' · ')}</small>
                      )}
                    </span>
                  </label>
                  {enabled && (
                    <button type="button" className="catalog-default" disabled={primary} aria-pressed={primary}
                      aria-label={t(primary ? 'providerCatalog.current' : 'providerCatalog.makeDefault', { id: model.id })}
                      onClick={() => onChange(selected, model.id)}>
                      {t(primary ? 'providerCatalog.default' : 'providerCatalog.setDefault')}
                    </button>
                  )}
                  <button type="button" className="icon-btn catalog-details-toggle" aria-expanded={open}
                    aria-label={t('providerCatalog.details', { id: model.id })} onClick={() => setExpanded(open ? null : model.id)}>
                    <ChevronDownIcon size={16} aria-hidden="true" />
                  </button>
                </div>
                {open && <div className="catalog-fields">{fields.map(field => detail(row, field))}</div>}
              </div>
            )
          })}
          {filtered.length > limit && (
            <button type="button" className="provider-text-action catalog-more" onClick={() => setLimit(limit + page)}>
              {t('providerCatalog.more', { total: filtered.length - limit })}
            </button>
          )}
        </div>
      )}
    </fieldset>
  )
}
