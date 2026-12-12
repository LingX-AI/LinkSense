import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  DiscoverModelsInput,
  ModelProviderModel,
  ModelProviderSettingsSummary,
  ModelProviderSummary,
  LinkSenseServerModel,
  SaveModelProvidersInput,
} from '../../shared/model-providers'

interface Draft {
  id: string
  name: string
  baseUrl: string
  apiKey: string
  defaultModel: string
  models: ModelProviderModel[]
  existing: boolean
}

const newProviderId = () => `provider-${Math.random().toString(36).slice(2, 8)}`

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

const toSaveItems = (providers: ModelProviderSummary[]) =>
  providers.map((provider) => ({
    id: provider.id,
    name: provider.name,
    baseUrl: provider.baseUrl,
    defaultModel: provider.defaultModel,
    models: provider.models,
  }))

export function ModelProviderSettings() {
  const { t } = useTranslation()
  const [settings, setSettings] = useState<ModelProviderSettingsSummary | null>(null)
  const [serverModel, setServerModel] = useState<LinkSenseServerModel | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [nextSettings, nextServerModel] = await Promise.all([
        window.linksense.modelProviders(),
        window.linksense.linksenseServerModel().catch(() => null),
      ])
      setSettings(nextSettings)
      setServerModel(nextServerModel)
      setError(null)
    } catch (loadError) {
      setError(message(loadError))
    }
  }, [])

  useEffect(() => {
    void load()
    return window.linksense.onLinkSenseStatus(() => {
      void load()
    })
  }, [load])

  const startNew = () => {
    setDraft({
      id: newProviderId(),
      name: '',
      baseUrl: '',
      apiKey: '',
      defaultModel: '',
      models: [],
      existing: false,
    })
    setError(null)
    setNotice(null)
  }

  const startEdit = (provider: ModelProviderSummary) => {
    setDraft({
      id: provider.id,
      name: provider.name,
      baseUrl: provider.baseUrl,
      apiKey: '',
      defaultModel: provider.defaultModel,
      models: provider.models,
      existing: true,
    })
    setError(null)
    setNotice(null)
  }

  const save = async (input: SaveModelProvidersInput, note: string) => {
    setBusy(true)
    setError(null)
    try {
      setSettings(await window.linksense.saveModelProviders(input))
      setNotice(note)
      return true
    } catch (saveError) {
      setError(message(saveError))
      return false
    } finally {
      setBusy(false)
    }
  }

  const discover = async () => {
    if (!draft) return
    setBusy(true)
    setError(null)
    try {
      const input: DiscoverModelsInput = {
        baseUrl: draft.baseUrl,
        ...(draft.apiKey
          ? { apiKey: draft.apiKey }
          : draft.existing
            ? { providerId: draft.id }
            : {}),
      }
      const models = await window.linksense.discoverModels(input)
      setDraft((current) =>
        current
          ? {
              ...current,
              models,
              defaultModel: current.defaultModel || models[0]?.id || '',
            }
          : current,
      )
    } catch (discoverError) {
      setError(message(discoverError))
    } finally {
      setBusy(false)
    }
  }

  const saveDraft = async () => {
    if (!draft || !settings) return
    const others = settings.providers.filter((provider) => provider.id !== draft.id)
    const saved = await save(
      {
        activeId: settings.activeId ?? draft.id,
        followServerModel: settings.followServerModel,
        providers: [
          ...toSaveItems(others),
          {
            id: draft.id,
            name: draft.name,
            baseUrl: draft.baseUrl,
            defaultModel: draft.defaultModel,
            models: draft.models,
            ...(!draft.existing || draft.apiKey ? { apiKey: draft.apiKey } : {}),
          },
        ],
      },
      t('models.savedProvider'),
    )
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
    if (draft?.id === provider.id) setDraft(null)
  }

  const activate = async (activeId: string) => {
    if (!settings) return
    await save(
      {
        activeId: activeId || null,
        followServerModel: settings.followServerModel,
        providers: toSaveItems(settings.providers),
      },
      activeId ? t('models.activeUpdated') : t('models.usingDefault'),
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

  return (
    <section className="settings-section" aria-labelledby="settings-model-provider-heading">
      <h2 id="settings-model-provider-heading">{t('models.heading')}</h2>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-copy">
            <strong>{t('models.serverModel')}</strong>
            <span>
              {serverModel === null
                ? t('models.serverModelSignedOut')
                : serverModel.model
                  ? t('models.serverModelFollowing', { model: serverModel.model })
                  : t('models.serverModelUnconfigured')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            className={`settings-switch${settings?.followServerModel ? ' is-on' : ''}`}
            aria-label={t('models.useServerModel')}
            aria-checked={settings?.followServerModel === true}
            disabled={busy || !settings}
            onClick={() => void toggleServerModel()}
          >
            <span className="settings-switch-knob" />
          </button>
        </div>
        <div className="settings-row">
          <div className="settings-copy">
            <strong>{t('models.localProvider')}</strong>
            <span>{t('models.localProviderDescription')}</span>
          </div>
          <select
            className="settings-text-input model-provider-select"
            aria-label={t('models.activeProvider')}
            value={settings?.activeId ?? ''}
            disabled={busy || !settings}
            onChange={(event) => void activate(event.target.value)}
          >
            <option value="">{t('models.defaultCodexModel')}</option>
            {settings?.providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name}
              </option>
            ))}
          </select>
        </div>

        {settings?.providers.map((provider) => (
          <div className="settings-row provider-row" key={provider.id}>
            <div className="settings-copy">
              <strong>
                {provider.name}
                {settings.activeId === provider.id
                  ? ` · ${t('models.active')}`
                  : ''}
              </strong>
              <span>
                {provider.baseUrl} ·{' '}
                {provider.defaultModel || t('models.noModelSelected')} ·{' '}
                {provider.apiKeyConfigured
                  ? t('models.apiKeySaved')
                  : t('models.noApiKey')}
              </span>
            </div>
            <div className="model-provider-actions">
              <button type="button" className="settings-action" onClick={() => startEdit(provider)}>
                {t('models.edit')}
              </button>
              <button
                type="button"
                className="settings-action"
                onClick={() => void remove(provider)}
              >
                {t('models.remove')}
              </button>
            </div>
          </div>
        ))}

        {draft ? (
          <div className="model-provider-form">
            <label className="model-provider-field">
              <span>{t('models.name')}</span>
              <input
                className="settings-text-input"
                value={draft.name}
                placeholder={t('models.namePlaceholder')}
                onChange={(event) =>
                  setDraft({ ...draft, name: event.target.value })
                }
              />
            </label>
            <label className="model-provider-field">
              <span>{t('models.serverUrl')}</span>
              <input
                className="settings-text-input"
                value={draft.baseUrl}
                placeholder={t('models.urlPlaceholder')}
                inputMode="url"
                spellCheck={false}
                onChange={(event) =>
                  setDraft({ ...draft, baseUrl: event.target.value })
                }
              />
            </label>
            <label className="model-provider-field">
              <span>{t('models.apiKey')}</span>
              <input
                className="settings-text-input"
                type="password"
                value={draft.apiKey}
                placeholder={
                  draft.existing ? t('models.keepKey') : t('models.keyPlaceholder')
                }
                autoComplete="off"
                onChange={(event) =>
                  setDraft({ ...draft, apiKey: event.target.value })
                }
              />
            </label>
            {draft.models.length > 0 && (
              <label className="model-provider-field">
                <span>{t('models.model')}</span>
                <select
                  className="settings-text-input"
                  value={draft.defaultModel}
                  onChange={(event) =>
                    setDraft({ ...draft, defaultModel: event.target.value })
                  }
                >
                  {draft.models.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="model-provider-form-actions">
              <button
                type="button"
                className="settings-action"
                disabled={busy || !draft.baseUrl}
                onClick={() => void discover()}
              >
                {t('models.discover')}
              </button>
              <button
                type="button"
                className="settings-action"
                disabled={busy}
                onClick={() => setDraft(null)}
              >
                {t('models.cancel')}
              </button>
              <button
                type="button"
                className="settings-action"
                disabled={busy || !draft.name.trim() || !draft.baseUrl.trim()}
                onClick={() => void saveDraft()}
              >
                {t('models.save')}
              </button>
            </div>
          </div>
        ) : (
          <div className="model-provider-add">
            <button type="button" className="settings-action" onClick={startNew}>
              {t('models.addProvider')}
            </button>
          </div>
        )}

        {error && (
          <div className="settings-inline-error" role="alert">
            {error}
          </div>
        )}
        {notice && !error && <div className="settings-inline-note">{notice}</div>}
      </div>
    </section>
  )
}
