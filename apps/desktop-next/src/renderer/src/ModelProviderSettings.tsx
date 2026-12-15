import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  ModelProbeResult,
  ModelProviderSettingsSummary,
  ModelProviderSummary,
  LinkSenseServerModel,
  SaveModelProvidersInput,
} from '../../shared/model-providers'
import { modelProviderNameSchema } from '@linksense/shared'
import type { Agent, AgentId } from '../../shared/protocol'
import { CheckCircle2Icon, EyeIcon, EyeOffIcon, RefreshCwIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { SettingsSection, SettingsSelect } from './SettingsSection'
import {
  cleanSettingsUrl, configuredModels, credentialRequired, draftForProvider, endpointFor, hasProviderChanges,
  providerFailure, providerNameFor, providerSelection, saveProviderDraft, toSaveItems, updateProviderUrl, type DraftState, type ProviderDraft,
} from './providerForm'
import { ProviderModelCatalog } from './ProviderModelCatalog'
import { useProviderDiscovery } from './useProviderDiscovery'
import './providerForm.css'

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
      <input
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
      <button
        type="button"
        className="icon-btn"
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
      </button>
    </div>
  )
}

const claudeSource = 'cli:claude'
const dshSource = 'cli:dsh'
const piSource = 'cli:pi'
const deepSeekEndpoint = 'https://api.deepseek.com'

export function ModelProviderSettings({ signedIn, onDraftStateChange, agents, localDefault, onChooseDefault }: {
  signedIn?: boolean
  onDraftStateChange?: (state: DraftState) => void
  agents: Agent[]
  localDefault: AgentId | null
  onChooseDefault: (id: AgentId) => void
}) {
  const { t } = useTranslation()
  const [settings, setSettings] = useState<ModelProviderSettingsSummary | null>(null)
  const [serverModel, setServerModel] = useState<LinkSenseServerModel | null>()
  const [draft, setDraft] = useState<ProviderDraft | null>(null)
  const [action, setAction] = useState<'save' | 'probe' | 'magpie' | null>(null)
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
  const isMagpie = draft?.source === 'magpie'
  const busy = action !== null
  const codex = agents.find(agent => agent.id === 'codex')
  const claude = agents.find(agent => agent.id === 'claude')
  const dsh = agents.find(agent => agent.id === 'dsh')
  const pi = agents.find(agent => agent.id === 'pi')
  const useClaude = localDefault === 'claude'
  const useDsh = localDefault === 'dsh'
  const usePi = localDefault === 'pi'
  const followServer = !!codex && localDefault === 'codex' && !!settings?.followServerModel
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
  useEffect(() => {
    if (removing) removalDialog.current?.showModal()
  }, [removing])

  // Read local settings and the remote preference independently.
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

  function startEdit(provider?: ModelProviderSummary, preset?: Pick<ProviderDraft, 'name' | 'baseUrl' | 'source'>) {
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
        followServerModel: settings.followServerModel,
        providers: toSaveItems(remaining),
      },
      t('models.removed', { name: provider.name }),
    )
    removalDialog.current?.close()
  }

  const activate = async (activeId: string) => {
    if (!settings) return
    if (activeId === claudeSource || activeId === dshSource || activeId === piSource) {
      const selected = activeId === dshSource ? dsh : activeId === piSource ? pi : claude
      if (selected) onChooseDefault(selected.id)
      setNotice(null)
      return
    }
    if (!codex) return
    const selected = activeId || null
    // Selecting a fallback must not turn off the server preference.
    const follow = settings.followServerModel && !((useClaude || useDsh || usePi) && serverModel?.model)
    if (settings.activeId === selected && settings.followServerModel === follow) {
      onChooseDefault('codex')
      setNotice(null)
      return
    }
    const saved = await save(
      {
        activeId: selected,
        followServerModel: follow,
        providers: toSaveItems(settings.providers),
      },
      t('providerForm.preferenceSaved'),
    )
    if (saved) onChooseDefault('codex')
  }

  const toggleServerModel = async () => {
    if (!settings) return
    const followServerModel = !followServer
    const saved = await save(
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
    if (saved && followServerModel) onChooseDefault('codex')
  }

  if (!settings) {
    return (
      <SettingsSection id="settings-model-source-heading" title={t('models.heading')}>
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

  const serverFailed = signedIn && serverModel === null && followServer
  const useServer = followServer && !!serverModel?.model
  const activeId = usePi ? piSource : useDsh ? dshSource : useClaude ? claudeSource : settings.activeId ?? ''
  const cli = agents.find(item => item.id === localDefault && (item.id !== 'codex' || !settings.activeId))
  function serverDescription() {
    if (!codex) return t('models.codexRequired')
    if (useClaude) return t('models.claudeIndependent')
    if (useDsh) return t('models.dshIndependent')
    if (usePi) return t('models.piIndependent')
    if (!followServer) return t('models.followOff')
    if (serverModel === undefined) return t('providerForm.loading')
    if (!serverModel) return t(serverFailed ? 'providerForm.serverFailed' : 'models.serverModelSignedOut')
    if (!serverModel.model) return t('models.serverModelUnconfigured')
    const model = serverModel.models.find(choice => choice.id === serverModel.model)
    return t('models.serverModelFollowing', { model: model?.name ?? serverModel.model })
  }

  return (
    <>
      <SettingsSection id="settings-model-source-heading" title={t('models.serverModel')}>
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
              className={`settings-switch${followServer ? ' is-on' : ''}`}
              aria-labelledby="settings-follow-model-label"
              aria-checked={followServer}
              disabled={busy || !!draft || !codex}
              onClick={() => void toggleServerModel()}
            >
              <span className="settings-switch-knob" />
            </button>
          </div>
        </div>
      </SettingsSection>

      <SettingsSection
        id="settings-local-model-heading"
        title={t('models.localProvider')}
        description={t('models.localProviderDescription')}
      >
        <div className="settings-card settings-provider-card">
          <div className="settings-fields settings-provider-picker">
            <label className="settings-field-label" htmlFor="settings-model-provider">
              {t(useServer ? 'models.fallbackProvider' : 'models.activeProvider')}
            </label>
            <SettingsSelect
              id="settings-model-provider"
              value={localDefault ? activeId : ''}
              disabled={busy || !!draft || agents.length === 0}
              onChange={event => void activate(event.currentTarget.value)}
            >
              {!localDefault && <option value="">{t('models.noRuntime')}</option>}
              {(codex || localDefault === 'codex') && <option value="" disabled={!codex}>{codex?.name ?? 'Codex'}</option>}
              {(claude || useClaude) && <option value={claudeSource} disabled={!claude}>{claude?.name ?? 'Claude Code'}</option>}
              {(dsh || useDsh) && <option value={dshSource} disabled={!dsh}>{t('models.dshSource')}</option>}
              {(pi || usePi) && <option value={piSource} disabled={!pi}>Pi</option>}
              {settings.providers.map(provider => (
                <option key={provider.id} value={provider.id} disabled={!codex}>{provider.name}</option>
              ))}
            </SettingsSelect>
            {((useDsh && !dsh) || (usePi && !pi)) && <div className="settings-copy settings-provider-current" role="status">
              <span>{t(usePi ? 'models.piSetup' : 'models.dshSetup')}</span>
            </div>}
            {cli && <div className="settings-copy settings-provider-current" role="status">
              <span>{usePi ? t('models.piAccount')
                : useDsh ? t('models.dshAccount')
                : cli.cliModel?.unreadable ? t('models.cliUnreadable', { name: cli.name })
                : cli.cliModel?.model ? t('models.cliDefault', { model: cli.cliModel.model })
                  : t('models.cliAutomatic', { name: cli.name })}</span>
              {cli.cliModel?.effort && <span>{t('models.cliEffort', {
                effort: t(`chat.model.levels.${cli.cliModel.effort}`, { defaultValue: cli.cliModel.effort }),
              })}</span>}
            </div>}
          </div>

          {settings.providers.map(provider => (
            <div className="settings-row settings-provider-entry" key={provider.id}>
              <div className="settings-copy">
                <span className="settings-provider-name">
                  <strong>{provider.name}</strong>
                  {!useServer && codex && activeId === provider.id && <span className="settings-badge">{t('models.active')}</span>}
                </span>
                <span><code>{provider.baseUrl}</code></span>
                <span>
                  {provider.models.find(model => model.id === provider.defaultModel)?.name ||
                    provider.defaultModel || t('models.noModelSelected')} ·{' '}
                  {t('modelDiscovery.enabled', { total: configuredModels(provider).length })} ·{' '}
                  {t(provider.source === 'magpie' ? 'models.magpieLocal'
                    : provider.apiKeyNeedsReentry ? 'models.apiKeyNeedsReentry'
                      : provider.apiKeyConfigured ? 'models.apiKeySaved' : 'models.noApiKey')}
                </span>
              </div>
              <div className="settings-actions">
                <button
                  type="button"
                  className="settings-action"
                  disabled={busy || !!draft}
                  onClick={() => provider.source === 'magpie' ? void openMagpie(provider) : startEdit(provider)}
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
                      <button type="button" disabled={busy} className="provider-text-action"
                        onClick={() => {
                          setDraft({ ...draft, clearKey: !draft.clearKey })
                          setProbe(null)
                          setError(null)
                          setNotice(null)
                        }}>
                        {t(draft.clearKey ? 'common.restore' : 'providerForm.clearKey')}
                      </button>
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
              <button type="button" className="settings-action provider-custom" disabled={busy} onClick={() => startEdit()}>
                <PlusIcon size={15} aria-hidden="true" />
                {t('models.addProvider')}
              </button>
              {!settings.providers.some(p => p.source === 'magpie') && (
                <button type="button" className="settings-action" disabled={busy} aria-busy={action === 'magpie'}
                  onClick={() => void openMagpie()}>
                  {action === 'magpie' ? <span className="settings-action-spinner" aria-hidden="true" /> : null}
                  {t('models.magpieLocal')}
                </button>
              )}
              {!settings.providers.some(p => p.baseUrl === deepSeekEndpoint) && (
                <button type="button" className="settings-action" disabled={busy}
                  onClick={() => startEdit(undefined, { name: t('models.deepSeekApi'), baseUrl: deepSeekEndpoint })}>
                  {t('models.deepSeekApi')}
                </button>
              )}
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
