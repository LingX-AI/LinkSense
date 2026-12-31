import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  ModelProbeResult,
  ModelProviderSettingsSummary,
  ModelProviderSummary,
  SaveModelProvidersInput,
} from '../../shared/model-providers'
import { providerProtocolSchema, type ProviderProtocol } from '../../shared/model-providers'
import { modelProviderNameSchema } from '@linksense/shared'
import { CheckCircle2Icon, EyeIcon, EyeOffIcon, RefreshCwIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { SettingsSection, SettingsSelect } from './SettingsSection'
import { Badge } from '@/components/ui/badge'
import {
  cleanSettingsUrl, configuredModels, credentialRequired, draftForProvider, endpointFor, hasProviderChanges,
  providerFailure, providerNameFor, providerSelection, saveProviderDraft, toSaveItems, updateProviderUrl, type DraftState, type ProviderDraft,
} from './providerForm'
import { ProviderModelCatalog } from './ProviderModelCatalog'
import { useProviderDiscovery } from './useProviderDiscovery'
import './providerForm.css'
import { Button, IconButton } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

function ProviderKeyInput({ inputRef, disabled, ...input }: ComponentPropsWithoutRef<'input'> & {
  inputRef: RefObject<HTMLInputElement | null>
}) {
  const { t } = useTranslation()
  const [visible, setVisible] = useState(false)
  const Icon = visible ? EyeOffIcon : EyeIcon

  function toggleVisibility() {
    const field = inputRef.current
    if (field && field === document.activeElement) {
      // Chromium resets the selection after the input type changes, before the next frame.
      const { selectionStart, selectionEnd, selectionDirection } = field
      requestAnimationFrame(() => {
        if (field === document.activeElement && field.selectionStart === 0 && field.selectionEnd === 0) {
          field.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? 'none')
        }
      })
    }
    setVisible(current => !current)
  }

  return (
    <div className="provider-key-control" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setVisible(false)
    }}>
      <Input
        {...input}
        ref={inputRef}
        className="settings-text-input"
        type={visible ? 'text' : 'password'}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        disabled={disabled}
      />
      <IconButton
        type="button"
        aria-label={t(visible ? 'models.hideApiKey' : 'models.showApiKey')}
        aria-controls={input.id}
        aria-pressed={visible}
        disabled={disabled}
        onMouseDown={event => {
          if (document.activeElement === inputRef.current) event.preventDefault()
        }}
        onClick={toggleVisibility}
      >
        <Icon size={16} aria-hidden="true" />
      </IconButton>
    </div>
  )
}

const deepSeekEndpoint = 'https://api.deepseek.com'

export function ModelProviderSettings({ signedIn, onDraftStateChange }: {
  signedIn?: boolean
  onDraftStateChange?: (state: DraftState) => void
}) {
  const { t } = useTranslation()
  const [settings, setSettings] = useState<ModelProviderSettingsSummary | null>(null)
  const [serverFailed, setServerFailed] = useState(false)
  const [draft, setDraft] = useState<ProviderDraft | null>(null)
  const [action, setAction] = useState<'save' | 'probe' | 'magpie' | null>(null)
  const probePending = useRef(false)
  const [probe, setProbe] = useState<ModelProbeResult | null>(null)
  const [probeApi, setProbeApi] = useState<ProviderProtocol | null>(null)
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
  const nameRef = useRef<HTMLInputElement>(null)
  const urlRef = useRef<HTMLInputElement>(null)
  const keyRef = useRef<HTMLInputElement>(null)
  const catalogRef = useRef<HTMLDivElement>(null)
  const draftId = draft?.id
  const isMagpie = draft?.source === 'magpie'
  const busy = action !== null
  const state = action === 'save' ? 'saving' : draft && (hasProviderChanges(draft) || catalogInvalid) ? 'dirty' : 'clean'

  useLayoutEffect(() => { onDraftStateChange?.(state) }, [state, onDraftStateChange])
  useLayoutEffect(() => () => onDraftStateChange?.('clean'), [onDraftStateChange])
  const focusProviderDraft = useEffectEvent(() => {
    const name = nameRef.current
    if (!name) return
    name.form?.scrollIntoView({ block: 'nearest' })
    const focusKey = draft?.original?.apiKeyNeedsReentry || (draft?.baseUrl === deepSeekEndpoint && !draft.original)
    const focus = focusKey ? keyRef.current : name
    focus?.focus({ preventScroll: true })
  })
  useLayoutEffect(() => {
    if (draftId) focusProviderDraft()
  }, [draftId])
  useLayoutEffect(() => {
    const block = catalogRef.current
    if (!block || (!discovery.models.length && !discovery.failure)) return
    // Reveal newly loaded rows above the sticky actions without stealing focus
    // or scrolling again when a checkbox or metadata field changes.
    if (block.getBoundingClientRect().top > 0) block.scrollIntoView({ block: 'nearest' })
  }, [discovery.models, discovery.failure])

  const loadProviders = useCallback(async () => {
    setError(null)
    try {
      setSettings(await window.linksense.modelProviders())
    } catch (error) {
      setError(providerFailure(error, 'load'))
    }
  }, [])
  const loadServer = useCallback(async () => {
    const result = await window.linksense.linksenseServerModel().catch(() => null)
    setServerFailed(!result)
    await loadProviders()
  }, [loadProviders])
  useEffect(() => {
    void loadProviders()
    if (signedIn) void loadServer()
  }, [signedIn, loadProviders, loadServer])
  const [magpieAvailable, setMagpieAvailable] = useState(false)
  useEffect(() => {
    let active = true
    window.linksense.localMagpieUrl()
      .then(url => { if (active) setMagpieAvailable(!!url) })
      .catch(() => { if (active) setMagpieAvailable(false) })
    return () => { active = false }
  }, [])

  function startEdit(provider?: ModelProviderSummary, preset?: Partial<Pick<ProviderDraft, 'name' | 'baseUrl' | 'source' | 'protocol'>>) {
    setProbe(null)
    setCatalogInvalid(false)
    setUrlConfirmed(!!provider || preset?.source === 'magpie')
    setUrlTouched(false)
    setDraft({ ...draftForProvider(provider), ...preset })
    setError(null)
    setNotice(null)
  }

  async function openMagpie(provider?: ModelProviderSummary) {
    if (busy) return
    setAction('magpie')
    setNotice(null)
    setError(null)
    try {
      const baseUrl = await window.linksense.localMagpieUrl()
      if (!baseUrl) return setError('models.magpieOffline')
      startEdit(provider, { name: provider?.name ?? t('models.magpie'), baseUrl, source: 'magpie' })
    } catch {
      setError('models.magpieOffline')
    } finally {
      setAction(null)
    }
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
    const protocol = draft.protocol ?? 'responses'
    setProbeApi(protocol)
    try {
      const result = await window.linksense.probeModel({ ...endpointFor(draft), model: draft.defaultModel.trim() })
      if (result !== 'success') { setProbe(result); return }
      setProbe('success')
    } catch {
      setProbe('failed')
    } finally {
      probePending.current = false
      setAction(null)
    }
  }

  const urlInvalid = draft && draft.baseUrl !== '' && !cleanSettingsUrl(draft.baseUrl, 'provider')
  const needsKey = draft && draft.baseUrl.trim() !== '' && !urlInvalid && credentialRequired(draft)
  const keyHint = draft?.original?.apiKeyConfigured && !draft.apiKey
    ? draft.clearKey ? 'models.noApiKey'
      : draft.original.apiKeyNeedsReentry ? 'models.keyUnavailable'
        : needsKey ? 'models.endpointChanged' : 'models.keepKey'
    : null
  const canSave = !!draft && !catalogInvalid && !discovery.pending && !needsKey && !urlInvalid &&
    !!draft.baseUrl.trim() && (!isMagpie || discovery.models.some(model => model.id === draft.defaultModel)) &&
    selection.some(model => model.id === draft.defaultModel)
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
        providers: toSaveItems(remaining),
      },
      t('models.removed', { name: provider.name }),
    )
    setRemoving(null)
  }

  const activate = async (activeId: string) => {
    if (!settings) return
    const selected = activeId || null
    if (settings.activeId === selected) return
    await save(
      {
        activeId: selected,
        providers: toSaveItems(settings.providers),
      },
      t('providerForm.preferenceSaved'),
    )
  }

  if (!settings) {
    return (
      <SettingsSection id="settings-model-source-heading" title={t('models.heading')}>
        <div className="settings-card">
          <div className="settings-row">
            {error ? <>
              <div className="settings-inline-error" role="alert">{t(error)}</div>
              <Button bare type="button" className="settings-action" onClick={() => void loadProviders()}>
                {t('cloud.list.retry')}
              </Button>
            </> : <span role="status">{t('providerForm.loading')}</span>}
          </div>
        </div>
      </SettingsSection>
    )
  }

  const activeId = settings.activeId ?? ''
  const hasDefault = settings.providers.some(item => item.id === activeId)
  return (
    <>
      <SettingsSection
        id="settings-local-model-heading"
        title={t('models.heading')}
        description={t('models.localProviderDescription')}
      >
        <div className="settings-card settings-provider-card">
          <div className="settings-fields settings-provider-picker">
            <label className="settings-field-label" htmlFor="settings-model-provider">
              {t('models.sharedDefault')}
            </label>
            <SettingsSelect
              id="settings-model-provider"
              value={hasDefault ? activeId : ''}
              placeholder={!hasDefault ? t(activeId ? 'models.sharedMissing' : 'models.noModelSelected') : undefined}
              disabled={busy || !!draft || !settings.providers.length}
              options={settings.providers.map(provider => ({ value: provider.id, label: provider.name }))}
              onChange={value => void activate(value)}
            />
            {!settings.providers.length && <div className="settings-copy settings-provider-current" role="status">
              <span>{t('models.required')}</span>
            </div>}
            {signedIn && serverFailed && <div className="settings-copy settings-provider-current" role="status">
              <span>{t('providerForm.serverFailed')}</span>
              <Button bare type="button" className="settings-action" onClick={() => void loadServer()}>{t('cloud.list.retry')}</Button>
            </div>}
          </div>

          {settings.providers.map(provider => (
            <div className="settings-row settings-provider-entry" key={provider.id}>
              <div className="settings-copy">
                <span className="settings-provider-name">
                  <strong>{provider.name}</strong>
                  {activeId === provider.id && <Badge variant="secondary" className="h-auto rounded-[5px] bg-[var(--ls-selection)] px-1.5 py-px text-xs font-medium leading-[18px] text-[var(--ls-primary)]">{t('models.active')}</Badge>}
                </span>
                {provider.baseUrl && <span><code>{provider.baseUrl}</code></span>}
                <span>{t(`models.apiProtocols.${provider.protocol ?? 'responses'}`)}</span>
                <span>
                  {provider.models.find(model => model.id === provider.defaultModel)?.name ||
                    provider.defaultModel || t('models.noModelSelected')} ·{' '}
                  {t('modelDiscovery.enabled', { total: configuredModels(provider).length })} ·{' '}
                  {t(provider.source === 'linksense' ? 'models.managed' : provider.source === 'magpie' ? 'models.magpieLocal'
                    : provider.apiKeyNeedsReentry ? 'models.apiKeyNeedsReentry'
                      : provider.apiKeyConfigured ? 'models.apiKeySaved' : 'models.noApiKey')}
                </span>
              </div>
              {provider.source !== 'linksense' && <div className="settings-actions">
                <Button bare
                  type="button"
                  className="settings-action"
                  disabled={busy || !!draft}
                  onClick={() => provider.source === 'magpie' ? void openMagpie(provider) : startEdit(provider)}
                >
                  <PencilIcon size={14} aria-hidden="true" /> {t('models.edit')}
                </Button>
                <Button bare
                  type="button"
                  className="settings-action settings-danger"
                  disabled={busy || !!draft}
                  onClick={() => setRemoving(provider)}
                >
                  <Trash2Icon size={14} aria-hidden="true" /> {t('models.remove')}
                </Button>
              </div>}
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
                  <Input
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
                  <Input
                    className="settings-text-input"
                    type="url"
                    ref={urlRef}
                    name="providerUrl"
                    readOnly={isMagpie}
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
                {!isMagpie && <>
                  <label className="model-provider-field">
                    <span>{t('models.apiProtocol')}</span>
                    <SettingsSelect value={draft.protocol ?? 'responses'} disabled={busy}
                      options={providerProtocolSchema.options.map(protocol => ({ value: protocol, label: t(`models.apiProtocols.${protocol}`) }))}
                      onChange={value => {
                        const protocol = providerProtocolSchema.parse(value)
                        if (protocol === (draft.protocol ?? 'responses')) return
                        setDraft({ ...draft, protocol, apiKey: '', clearKey: false })
                      }} />
                  </label>
                  {(draft.protocol ?? 'responses') === 'anthropic-messages' && <label className="model-provider-field">
                    <span>{t('models.anthropicAuth')}</span>
                    <SettingsSelect value={draft.anthropicAuth ?? 'bearer'} disabled={busy}
                      options={[{ value: 'bearer', label: 'Authorization: Bearer' }, { value: 'api-key', label: 'x-api-key' }]}
                      onChange={value => setDraft({ ...draft, anthropicAuth: value === 'api-key' ? 'api-key' : 'bearer' })} />
                  </label>}
                </>}
                {!isMagpie && <div className="model-provider-field provider-key-field">
                  <label className="settings-field-label" htmlFor="provider-key">{t('models.apiKey')}</label>
                  <ProviderKeyInput
                    name="providerKey"
                    id="provider-key"
                    inputRef={keyRef}
                    aria-invalid={urlTouched && !!needsKey}
                    aria-describedby={keyHint ? 'settings-provider-key-help' : undefined}
                    placeholder={draft.clearKey ? t('models.noApiKey') : t('models.keyPlaceholder')}
                    value={draft.apiKey}
                    disabled={busy || draft.clearKey}
                    onChange={event => {
                      setUrlConfirmed(true)
                      setDraft({ ...draft, apiKey: event.currentTarget.value })
                    }}
                  />
                  {keyHint && (
                    <div className="provider-key-options">
                      <span id="settings-provider-key-help" className={urlTouched && needsKey ? 'settings-inline-error' : undefined}>
                        {t(keyHint)}
                      </span>
                      <Button bare type="button" disabled={busy} className="provider-text-action"
                        onClick={() => {
                          setDraft({ ...draft, clearKey: !draft.clearKey })
                          setProbe(null)
                          setError(null)
                          setNotice(null)
                        }}>
                        {t(draft.clearKey ? 'common.restore' : 'providerForm.clearKey')}
                      </Button>
                    </div>
                  )}
                </div>}
              </div>
              {!isMagpie && cleanSettingsUrl(draft.baseUrl, 'provider')?.startsWith('http:') && (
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
                  <Button bare
                    type="button" className="provider-text-action" disabled={busy || discovery.pending || catalogInvalid || !draft.baseUrl.trim()}
                    onClick={() => {
                      if (!validateEndpoint()) return
                      setUrlConfirmed(true)
                      discovery.refresh()
                    }}
                  >
                    <RefreshCwIcon size={13} aria-hidden="true" />
                    {t(discovery.failure ? 'cloud.list.retry' : 'modelDiscovery.refresh')}
                  </Button>
                </div>}
                {discovery.failure ? (
                  <span className={discovery.failure.manual ? 'provider-discovery-hint' : 'settings-inline-error'} role="status">
                    {discovery.failure.reason ?? t(discovery.failure.key)}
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
                  <Button bare
                    type="button"
                    className="settings-action"
                    aria-describedby="settings-model-probe-help"
                    aria-busy={action === 'probe'}
                    disabled={busy || !canSave}
                    onClick={() => void testModel()}
                  >
                    {t(action === 'probe' ? 'modelProbe.running' : 'modelProbe.action')}
                  </Button>
                </div>
                <small id="settings-model-probe-help">{t('modelProbe.help')}</small>
                <div className="settings-actions">
                  <Button bare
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
                  </Button>
                  <Button bare
                    type="submit"
                    className="settings-action settings-primary"
                    disabled={busy || !canSave}
                  >
                    {t(action === 'save' ? 'nav.saving' : 'models.save')}
                  </Button>
                </div>
              </div>
              {probe === 'success' ? (
                <div className="settings-inline-note" role="status">{t('modelProbe.success')}</div>
              ) : probe ? (
                <div className="settings-inline-error" role="alert">
                  {probeApi && <strong>{t(`models.apiProtocols.${probeApi}`)} </strong>}
                  {typeof probe === 'object' ? probe.message : probe === 'endpointChanged' || probe === 'keyUnavailable' || probe === 'unreadable'
                    ? t(`models.${probe}`)
                    : t(`modelProbe.${probe}`)}
                </div>
              ) : null}
            </form>
          ) : (
            <div className="model-provider-add">
              <Button bare type="button" className="settings-action provider-custom" disabled={busy} onClick={() => startEdit()}>
                <PlusIcon size={15} aria-hidden="true" />
                {t('models.addProvider')}
              </Button>
              {magpieAvailable && !settings.providers.some(p => p.source === 'magpie') && (
                <Button bare type="button" className="settings-action" disabled={busy} aria-busy={action === 'magpie'}
                  onClick={() => void openMagpie()}>
                  {action === 'magpie' ? <span className="settings-action-spinner" aria-hidden="true" /> : null}
                  {t('models.magpieLocal')}
                </Button>
              )}
              {!settings.providers.some(p => p.baseUrl === deepSeekEndpoint) && (
                <Button bare type="button" className="settings-action" disabled={busy}
                  onClick={() => startEdit(undefined, {
                    name: t('models.deepSeekApi'), baseUrl: deepSeekEndpoint, protocol: 'chat-completions',
                  })}>
                  {t('models.deepSeekApi')}
                </Button>
              )}
            </div>
          )}

          <Dialog open={!!removing} onOpenChange={next => { if (!next && !busy) setRemoving(null) }}>
            <DialogContent
              bare
              showCloseButton={false}
              aria-labelledby="provider-remove-title"
              aria-describedby="provider-remove-description"
              overlayClassName="bg-[rgb(12_26_55_/_28%)]"
              className="confirm-dialog provider-remove z-50 fixed inset-0"
            >
              {removing && <>
                <h2 id="provider-remove-title">{t('providerForm.removeTitle', { name: removing.name })}</h2>
                <p id="provider-remove-description">{t('providerForm.removeDescription')}</p>
                <div className="confirm-actions">
                  <Button bare type="button" className="settings-action" disabled={busy} onClick={() => setRemoving(null)}>
                    {t('common.cancel')}
                  </Button>
                  <Button type="button" variant="danger" disabled={busy} onClick={() => void remove(removing)}>
                    {t(busy ? 'nav.deleting' : 'models.remove')}
                  </Button>
                </div>
              </>}
            </DialogContent>
          </Dialog>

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
