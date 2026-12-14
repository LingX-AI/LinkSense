import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  ModelProbeResult,
  ModelProviderSettingsSummary,
  ModelProviderSummary,
  LinkSenseServerModel,
  SaveModelProvidersInput,
} from '../../shared/model-providers'
import { modelProviderNameSchema } from '@linksense/shared'
import { CheckCircle2Icon, CloudIcon, RefreshCwIcon, PencilIcon, PlusIcon, ServerCogIcon, Trash2Icon } from 'lucide-react'
import { SettingsSection, SettingsSelect } from './SettingsSection'
import {
  cleanSettingsUrl, configuredModels, credentialRequired, draftForProvider, endpointFor, hasProviderChanges,
  providerFailure, providerNameFor, providerSelection, saveProviderDraft, toSaveItems, updateProviderUrl, type DraftState, type ProviderDraft,
} from './providerForm'
import { ProviderModelCatalog } from './ProviderModelCatalog'
import { useProviderDiscovery } from './useProviderDiscovery'
import './providerForm.css'

export function ModelProviderSettings({ signedIn, onDraftStateChange }: {
  signedIn?: boolean
  onDraftStateChange?: (state: DraftState) => void
}) {
  const { t } = useTranslation()
  const [settings, setSettings] = useState<ModelProviderSettingsSummary | null>(null)
  const [serverModel, setServerModel] = useState<LinkSenseServerModel | null>()
  const [draft, setDraft] = useState<ProviderDraft | null>(null)
  const [action, setAction] = useState<'save' | 'probe' | null>(null)
  const probePending = useRef(false)
  const [probe, setProbe] = useState<ModelProbeResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [urlTouched, setUrlTouched] = useState(false)
  const [catalogInvalid, setCatalogInvalid] = useState(false)
  const [urlConfirmed, setUrlConfirmed] = useState(false)
  const discovery = useProviderDiscovery(draft, urlConfirmed)
  const selection = useMemo(() => draft ? providerSelection(draft, discovery.models) : [], [draft, discovery.models])
  const retained = useMemo(() => {
    if (!discovery.models.length || !selection.length) return false
    const ids = new Set(discovery.models.map(model => model.id))
    return selection.some(model => !ids.has(model.id))
  }, [discovery.models, selection])
  const [removing, setRemoving] = useState<ModelProviderSummary | null>(null)
  const removalDialog = useRef<HTMLDialogElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const urlRef = useRef<HTMLInputElement>(null)
  const keyRef = useRef<HTMLInputElement>(null)
  const catalogRef = useRef<HTMLDivElement>(null)
  const draftId = draft?.id
  const busy = action !== null
  const state = action === 'save' ? 'saving' : draft && (hasProviderChanges(draft) || catalogInvalid) ? 'dirty' : 'clean'

  useLayoutEffect(() => { onDraftStateChange?.(state) }, [state, onDraftStateChange])
  useLayoutEffect(() => () => onDraftStateChange?.('clean'), [onDraftStateChange])
  useLayoutEffect(() => {
    const name = nameRef.current
    if (!draftId || !name) return
    name.form?.scrollIntoView({ block: 'nearest' })
    name.focus({ preventScroll: true })
  }, [draftId])
  useLayoutEffect(() => {
    const block = catalogRef.current
    if (!block || (!discovery.models.length && !discovery.failure)) return
    // Reveal newly loaded rows above the sticky actions without stealing focus
    // or scrolling again when a checkbox or metadata field changes.
    if (block.getBoundingClientRect().top > 0) block.scrollIntoView({ block: 'nearest' })
  }, [discovery.models, discovery.failure])
  useEffect(() => {
    if (removing) removalDialog.current?.showModal()
  }, [removing])

  // The keychain and the remote preference have independent latency and failure modes.
  const loadProviders = useCallback(async () => {
    setError(null)
    try {
      setSettings(await window.linksense.modelProviders())
    } catch (error) {
      setError(providerFailure(error, 'load'))
    }
  }, [])
  useEffect(() => { void loadProviders() }, [loadProviders])
  const serverRequest = useRef(0)
  const loadServer = useCallback(async () => {
    const request = ++serverRequest.current
    setServerModel(undefined)
    const result = await window.linksense.linksenseServerModel().catch(() => null)
    if (serverRequest.current === request) setServerModel(result)
  }, [])
  useEffect(() => {
    void loadServer()
    return window.linksense.onLinkSenseStatus(() => { void loadServer() })
  }, [loadServer])

  function startEdit(provider?: ModelProviderSummary) {
    setProbe(null)
    setCatalogInvalid(false)
    setUrlConfirmed(!!provider)
    setUrlTouched(false)
    setDraft(draftForProvider(provider))
    setError(null)
    setNotice(null)
  }

  const save = async (input: SaveModelProvidersInput, note: string) => {
    setProbe(null)
    setAction('save')
    setNotice(null)
    setError(null)
    try {
      setSettings(await window.linksense.saveModelProviders(input))
      setNotice(note)
      return true
    } catch (saveError) {
      setError(providerFailure(saveError, 'save'))
      return false
    } finally {
      setAction(null)
    }
  }

  const testModel = async () => {
    if (!draft?.defaultModel.trim() || busy || probePending.current || !validateEndpoint()) return
    probePending.current = true
    setAction('probe')
    setError(null)
    setNotice(null)
    setProbe(null)
    try {
      setProbe(await window.linksense.probeModel({ ...endpointFor(draft), model: draft.defaultModel.trim() }))
    } catch {
      setProbe('failed')
    } finally {
      probePending.current = false
      setAction(null)
    }
  }

  const urlInvalid = draft && draft.baseUrl !== '' && !cleanSettingsUrl(draft.baseUrl, 'provider')
  const needsKey = draft && draft.baseUrl.trim() !== '' && !urlInvalid && credentialRequired(draft)
  const canSave = !!draft && !catalogInvalid && !discovery.pending && !needsKey && !urlInvalid &&
    !!draft.baseUrl.trim() && selection.some(model => model.id === draft.defaultModel)
  function validateEndpoint() {
    setUrlTouched(true)
    if (!draft?.baseUrl.trim() || urlInvalid) {
      urlRef.current?.focus()
      return false
    }
    if (needsKey) {
      keyRef.current?.focus()
      return false
    }
    return true
  }
  const saveDraft = async () => {
    if (busy || !draft || !settings || !validateEndpoint() || !canSave) return
    const saved = await save(saveProviderDraft(settings, { ...draft, models: selection }), t('providerForm.saved'))
    if (saved) setDraft(null)
  }

  const remove = async (provider: ModelProviderSummary) => {
    if (!settings) return
    const remaining = settings.providers.filter((candidate) => candidate.id !== provider.id)
    await save(
      {
        activeId: settings.activeId === provider.id ? null : settings.activeId,
        followServerModel: settings.followServerModel,
        providers: toSaveItems(remaining),
      },
      t('models.removed', { name: provider.name }),
    )
    removalDialog.current?.close()
  }

  const activate = async (activeId: string) => {
    if (!settings) return
    await save(
      {
        activeId: activeId || null,
        followServerModel: settings.followServerModel,
        providers: toSaveItems(settings.providers),
      },
      t('providerForm.preferenceSaved'),
    )
  }

  const toggleServerModel = async () => {
    if (!settings) return
    const followServerModel = !settings.followServerModel
    await save(
      {
        activeId: settings.activeId,
        followServerModel,
        providers: toSaveItems(settings.providers),
      },
      followServerModel
        ? serverModel?.model
          ? t('models.followOn')
          : t('models.followOnNoServer')
        : t('models.followOff'),
    )
  }

  if (!settings) {
    return (
      <SettingsSection id="settings-model-source-heading" title={t('models.heading')} icon={ServerCogIcon}>
        <div className="settings-card">
          <div className="settings-row">
            {error ? <>
              <div className="settings-inline-error" role="alert">{t(error)}</div>
              <button type="button" className="settings-action" onClick={() => void loadProviders()}>
                {t('cloud.list.retry')}
              </button>
            </> : <span role="status">{t('providerForm.loading')}</span>}
          </div>
        </div>
      </SettingsSection>
    )
  }

  const serverFailed = signedIn && serverModel === null && settings.followServerModel
  function serverDescription() {
    if (!settings?.followServerModel) return t('models.followOff')
    if (serverModel === undefined) return t('providerForm.loading')
    if (!serverModel) return t(serverFailed ? 'providerForm.serverFailed' : 'models.serverModelSignedOut')
    if (!serverModel.model) return t('models.serverModelUnconfigured')
    const model = serverModel.models.find(choice => choice.id === serverModel.model)
    return t('models.serverModelFollowing', { model: model?.name ?? serverModel.model })
  }

  return (
    <>
      <SettingsSection id="settings-model-source-heading" title={t('models.serverModel')} icon={CloudIcon}>
        <div className="settings-card">
          <div className="settings-row">
            <div className="settings-copy">
              <strong id="settings-follow-model-label">{t('models.useServerModel')}</strong>
              <span role="status">{serverDescription()}</span>
              {serverFailed && (
                <button type="button" className="settings-action provider-reload" onClick={() => void loadServer()}>
                  {t('cloud.list.retry')}
                </button>
              )}
            </div>
            <button
              type="button"
              role="switch"
              className={`settings-switch${settings.followServerModel ? ' is-on' : ''}`}
              aria-labelledby="settings-follow-model-label"
              aria-checked={settings.followServerModel}
              disabled={busy || !!draft}
              onClick={() => void toggleServerModel()}
            >
              <span className="settings-switch-knob" />
            </button>
          </div>
        </div>
      </SettingsSection>

      <SettingsSection
        id="settings-local-model-heading"
        icon={ServerCogIcon}
        title={t('models.localProvider')}
        description={t('models.localProviderDescription')}
      >
        <div className="settings-card settings-provider-card">
          <div className="settings-fields settings-provider-picker">
            <label className="settings-field-label" htmlFor="settings-model-provider">
              {t('models.activeProvider')}
            </label>
            <SettingsSelect
              id="settings-model-provider"
              value={settings.activeId ?? ''}
              disabled={busy || !!draft}
              onChange={event => void activate(event.currentTarget.value)}
            >
              <option value="">{t('models.defaultCodexModel')}</option>
              {settings.providers.map(provider => (
                <option key={provider.id} value={provider.id}>{provider.name}</option>
              ))}
            </SettingsSelect>
          </div>

          {settings.providers.map(provider => (
            <div className="settings-row settings-provider-entry" key={provider.id}>
              <div className="settings-copy">
                <span className="settings-provider-name">
                  <strong>{provider.name}</strong>
                  {settings.activeId === provider.id && <span className="settings-badge">{t('models.active')}</span>}
                </span>
                <span><code>{provider.baseUrl}</code></span>
                <span>
                  {provider.models.find(model => model.id === provider.defaultModel)?.name ||
                    provider.defaultModel || t('models.noModelSelected')} ·{' '}
                  {t('modelDiscovery.enabled', { total: configuredModels(provider).length })} ·{' '}
                  {t(provider.apiKeyConfigured ? 'models.apiKeySaved' : 'models.noApiKey')}
                </span>
              </div>
              <div className="settings-actions">
                <button
                  type="button"
                  className="settings-action"
                  disabled={busy || !!draft}
                  onClick={() => startEdit(provider)}
                >
                  <PencilIcon size={14} aria-hidden="true" /> {t('models.edit')}
                </button>
                <button
                  type="button"
                  className="settings-action settings-danger"
                  disabled={busy || !!draft}
                  onClick={() => setRemoving(provider)}
                >
                  <Trash2Icon size={14} aria-hidden="true" /> {t('models.remove')}
                </button>
              </div>
            </div>
          ))}

          {draft ? (
            <form
              className="model-provider-form"
              aria-labelledby="settings-provider-editor-heading"
              aria-busy={busy}
              noValidate
              onChange={() => { setProbe(null); setError(null); setNotice(null) }}
              onSubmit={event => {
                event.preventDefault()
                if (!modelProviderNameSchema.safeParse(providerNameFor(draft)).success) nameRef.current?.focus()
                else void saveDraft()
              }}
            >
              <h3 id="settings-provider-editor-heading">
                {t(draft.original ? 'models.editProvider' : 'models.addProvider')}
              </h3>
              <div className="settings-provider-fields">
                <label className="model-provider-field">
                  <span>{t('models.name')}</span>
                  <input
                    className="settings-text-input"
                    ref={nameRef}
                    name="providerName"
                    maxLength={120}
                    autoComplete="off"
                    placeholder={providerNameFor(draft) || t('models.namePlaceholder')}
                    value={draft.name}
                    required
                    disabled={busy}
                    onChange={event => setDraft({ ...draft, name: event.currentTarget.value })}
                  />
                </label>
                <label className="model-provider-field">
                  <span>{t('models.serverUrl')}</span>
                  <input
                    className="settings-text-input"
                    type="url"
                    ref={urlRef}
                    name="providerUrl"
                    onBlur={() => { setUrlTouched(true); setUrlConfirmed(true) }}
                    onKeyDown={event => {
                      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                      event.preventDefault()
                      keyRef.current?.focus()
                    }}
                    aria-invalid={urlTouched && !!urlInvalid}
                    aria-describedby={urlTouched && urlInvalid ? 'provider-url-error' : undefined}
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={t('models.urlPlaceholder')}
                    value={draft.baseUrl}
                    required
                    disabled={busy}
                    onChange={event => {
                      const baseUrl = event.currentTarget.value
                      const paste = event.nativeEvent instanceof InputEvent && event.nativeEvent.inputType === 'insertFromPaste'
                      setUrlConfirmed(paste)
                      setUrlTouched(false)
                      setDraft(updateProviderUrl(draft, baseUrl))
                    }}
                  />
                  {urlTouched && urlInvalid && <span id="provider-url-error" className="settings-inline-error">{t('providerForm.invalidUrl')}</span>}
                </label>
                <div className="model-provider-field provider-key-field">
                  <label className="settings-field-label" htmlFor="provider-key">{t('models.apiKey')}</label>
                  <input
                    className="settings-text-input"
                    type="password"
                    autoComplete="off"
                    name="providerKey"
                    id="provider-key"
                    ref={keyRef}
                    aria-invalid={urlTouched && !!needsKey}
                    aria-describedby={draft.original?.apiKeyConfigured ? 'settings-provider-key-help' : undefined}
                    placeholder={draft.clearKey ? t('models.noApiKey') : t('models.keyPlaceholder')}
                    value={draft.apiKey}
                    disabled={busy || draft.clearKey}
                    onChange={event => {
                      setUrlConfirmed(true)
                      setDraft({ ...draft, apiKey: event.currentTarget.value })
                    }}
                  />
                  {draft.original?.apiKeyConfigured && (
                    <div className="provider-key-options">
                      <span id="settings-provider-key-help" className={urlTouched && needsKey ? 'settings-inline-error' : undefined}>
                        {t(needsKey ? 'models.endpointChanged' : draft.clearKey ? 'models.noApiKey' : 'models.keepKey')}
                      </span>
                      {!draft.apiKey && (
                        <button type="button" disabled={busy} className="provider-text-action"
                          onClick={() => {
                            setDraft({ ...draft, clearKey: !draft.clearKey })
                            setProbe(null)
                            setError(null)
                            setNotice(null)
                          }}>
                          {t(draft.clearKey ? 'common.restore' : 'providerForm.clearKey')}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
              {cleanSettingsUrl(draft.baseUrl, 'provider')?.startsWith('http:') && (
                <span className="linksense-warning" role="status">{t('settings.linksense.insecureWarning')}</span>
              )}
              <div className="provider-discovery" ref={catalogRef} aria-busy={discovery.pending}>
                {!discovery.models.length && <div className="provider-model-heading">
                  <strong>{t('models.model')}</strong>
                  <div role="status">
                    {discovery.pending ? (
                      <><span className="settings-action-spinner" aria-hidden="true" />{t('providerForm.discovering')}</>
                    ) : null}
                  </div>
                  <button
                    type="button" className="provider-text-action" disabled={busy || discovery.pending || catalogInvalid || !draft.baseUrl.trim()}
                    onClick={() => {
                      if (!validateEndpoint()) return
                      setUrlConfirmed(true)
                      discovery.refresh()
                    }}
                  >
                    <RefreshCwIcon size={13} aria-hidden="true" />
                    {t(discovery.failure ? 'cloud.list.retry' : 'modelDiscovery.refresh')}
                  </button>
                </div>}
                {discovery.failure ? (
                  <span className={discovery.failure.manual ? 'provider-discovery-hint' : 'settings-inline-error'} role="status">
                    {t(discovery.failure.key)}
                  </span>
                ) : !discovery.pending && !discovery.models.length && (
                  <span className="provider-discovery-hint">{t('modelDiscovery.automatic')}</span>
                )}
                {retained && <span className="provider-discovery-hint" role="status">{t('modelDiscovery.retained')}</span>}
                {(discovery.models.length > 0 || selection.length > 0 || discovery.failure?.manual) && (
                  <ProviderModelCatalog
                    key={draft.id + '/' + cleanSettingsUrl(draft.baseUrl, 'provider')}
                    available={discovery.models}
                    selected={selection}
                    defaultModel={draft.defaultModel}
                    allowManual={!!discovery.failure?.manual}
                    disabled={busy || discovery.pending}
                    onInvalidChange={setCatalogInvalid}
                    onRefresh={discovery.refresh}
                    onChange={(models, defaultModel) => {
                      setProbe(null)
                      setError(null)
                      setNotice(null)
                      setDraft({ ...draft, models, defaultModel })
                    }}
                  />
                )}
              </div>
              <div className="settings-form-actions">
                <div className="settings-actions">
                  <button
                    type="button"
                    className="settings-action"
                    aria-describedby="settings-model-probe-help"
                    aria-busy={action === 'probe'}
                    disabled={busy || !canSave}
                    onClick={() => void testModel()}
                  >
                    {t(action === 'probe' ? 'modelProbe.running' : 'modelProbe.action')}
                  </button>
                </div>
                <small id="settings-model-probe-help">{t('modelProbe.help')}</small>
                <div className="settings-actions">
                  <button
                    type="button"
                    className="settings-action settings-quiet"
                    disabled={busy}
                    onClick={() => {
                      setDraft(null)
                      setError(null)
                      setNotice(null)
                    }}
                  >
                    {t('models.cancel')}
                  </button>
                  <button
                    type="submit"
                    className="settings-action settings-primary"
                    disabled={busy || !canSave}
                  >
                    {t(action === 'save' ? 'nav.saving' : 'models.save')}
                  </button>
                </div>
              </div>
              {probe === 'success' ? (
                <div className="settings-inline-note" role="status">{t('modelProbe.success')}</div>
              ) : probe ? (
                <div className="settings-inline-error" role="alert">
                  {probe === 'endpointChanged' || probe === 'keyUnavailable' || probe === 'unreadable'
                    ? t(`models.${probe}`)
                    : t(`modelProbe.${probe}`)}
                </div>
              ) : null}
            </form>
          ) : (
            <div className="model-provider-add">
              <button type="button" className="settings-action" disabled={busy} onClick={() => startEdit()}>
                <PlusIcon size={15} aria-hidden="true" />
                {t('models.addProvider')}
              </button>
            </div>
          )}

          {removing && (
            <dialog
              ref={removalDialog}
              className="confirm-dialog provider-remove"
              aria-labelledby="provider-remove-title"
              aria-describedby="provider-remove-description"
              onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation() }}
              onCancel={event => { if (busy) event.preventDefault() }}
              onClose={() => setRemoving(null)}
            >
              <h2 id="provider-remove-title">{t('providerForm.removeTitle', { name: removing.name })}</h2>
              <p id="provider-remove-description">{t('providerForm.removeDescription')}</p>
              <div className="confirm-actions">
                <button type="button" className="settings-action" disabled={busy} onClick={() => removalDialog.current?.close()}>
                  {t('common.cancel')}
                </button>
                <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void remove(removing)}>
                  {t(busy ? 'nav.deleting' : 'models.remove')}
                </button>
              </div>
            </dialog>
          )}

          {error && (
            <div className="settings-inline-error" role="alert">
              {t(error)}
            </div>
          )}
          {notice && !error && <div className="settings-inline-note provider-notice" role="status">
            <CheckCircle2Icon aria-hidden="true" size={16} />{notice}
          </div>}
        </div>
      </SettingsSection>
    </>
  )
}
