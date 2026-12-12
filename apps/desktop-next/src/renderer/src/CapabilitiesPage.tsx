import { useCallback, useDeferredValue, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LinkSenseManagementHeading } from './LinkSenseManagementHeading'
import type {
  CapabilityType,
  LinkSenseCapability,
  LinkSenseMarketplaceItem,
} from '../../shared/capabilities'
import type { LinkSenseConnectionState } from '../../shared/linksense'
import { errorMessage as message } from './format'
import { IconSearch, IconTools } from './icons'

interface Props {
  onOpenSettings: () => void
}

type Tab = 'installed' | 'marketplace'
type TypeFilter = 'all' | CapabilityType

export function CapabilitiesPage({ onOpenSettings }: Props) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<LinkSenseConnectionState | null>(null)
  const [tab, setTab] = useState<Tab>('installed')
  const [type, setType] = useState<TypeFilter>('all')
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search.trim())
  const [installed, setInstalled] = useState<LinkSenseCapability[]>([])
  const [marketplace, setMarketplace] = useState<LinkSenseMarketplaceItem[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    void window.linksense
      .linksenseStatus()
      .then(setStatus)
      .catch(() => undefined)
    return window.linksense.onLinkSenseStatus(setStatus)
  }, [])

  const signedIn = status?.signedIn === true

  const load = useCallback(async () => {
    if (!signedIn) {
      setInstalled([])
      setMarketplace([])
      return
    }
    setLoading(true)
    setError(null)
    try {
      const selectedType = type === 'all' ? undefined : type
      const searchInput = deferredSearch ? { search: deferredSearch } : {}
      const [managed, catalog] = await Promise.all([
        window.linksense.linksenseCapabilities({
          view: 'managed',
          ...(selectedType ? { type: selectedType } : {}),
          ...searchInput,
        }),
        window.linksense.linksenseMarketplace({
          ...(selectedType ? { type: selectedType } : {}),
          ...searchInput,
        }),
      ])
      setInstalled(managed.items)
      setMarketplace(catalog.items)
    } catch (loadError) {
      setError(message(loadError))
    } finally {
      setLoading(false)
    }
  }, [signedIn, type, deferredSearch])

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), deferredSearch ? 250 : 0)
    return () => window.clearTimeout(timer)
  }, [load, deferredSearch])

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key)
    setError(null)
    try {
      await action()
      await load()
    } catch (actionError) {
      setError(message(actionError))
    } finally {
      setBusy(null)
    }
  }

  const toggle = (capability: LinkSenseCapability) =>
    run(capability.id, () =>
      window.linksense.linksenseSetCapabilityEnabled(
        capability.id,
        capability.preference_status !== 'enabled',
      ),
    )

  const remove = (capability: LinkSenseCapability) =>
    run(capability.id, () =>
      window.linksense.linksenseRemoveCapability(capability.id),
    )

  const install = (item: LinkSenseMarketplaceItem) =>
    run(item.listing_id, async () => {
      if (item.installed_capability_id) {
        await window.linksense.linksenseUpdateCapability(item.listing_id)
      } else {
        await window.linksense.linksenseInstallCapability(item.listing_id)
      }
    })

  const items = tab === 'installed' ? installed : marketplace
  const typeLabel = (capabilityType: CapabilityType) =>
    capabilityType === 'skill'
      ? t('capabilities.skill')
      : t('capabilities.appTool')
  const statusLabel = (capabilityStatus: LinkSenseCapability['status']) => {
    switch (capabilityStatus) {
      case 'active':
        return t('capabilities.statusActive')
      case 'disabled':
        return t('capabilities.statusDisabled')
      case 'failed':
        return t('capabilities.statusFailed')
    }
  }

  return (
    <div className="settings-page capabilities-page">
      <div className="settings-content">
        <LinkSenseManagementHeading
          title={t('capabilities.title')}
          editor="applications"
          signedIn={signedIn}
          onReturn={load}
        />

        <section className="settings-section">
          <div className="capabilities-toolbar">
            <div
              className="capabilities-tabs"
              role="tablist"
              aria-label={t('capabilities.viewsAria')}
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'installed'}
                className={tab === 'installed' ? 'is-active' : ''}
                onClick={() => setTab('installed')}
              >
                {t('capabilities.installedCount', {
                  count: installed.length,
                })}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'marketplace'}
                className={tab === 'marketplace' ? 'is-active' : ''}
                onClick={() => setTab('marketplace')}
              >
                {t('capabilities.marketplaceCount', {
                  count: marketplace.length,
                })}
              </button>
            </div>
            <label className="capabilities-search">
              <IconSearch size={14} aria-hidden="true" />
              <input
                type="search"
                value={search}
                placeholder={t('capabilities.searchPlaceholder')}
                aria-label={t('capabilities.searchAria')}
                onChange={(event) => setSearch(event.currentTarget.value)}
              />
            </label>
          </div>
          <div
            className="capabilities-filters"
            role="group"
            aria-label={t('capabilities.typeAria')}
          >
            {(
              [
                ['all', t('capabilities.typeAll')],
                ['plugin', t('capabilities.typePlugin')],
                ['skill', t('capabilities.typeSkill')],
              ] as const
            ).map(([value, label]) => (
              <button
                type="button"
                key={value}
                className={type === value ? 'is-active' : ''}
                aria-pressed={type === value}
                onClick={() => setType(value)}
              >
                {label}
              </button>
            ))}
          </div>
        </section>

        {!status ? (
          <div className="capabilities-state" role="status">
            {t('common.loadingLinkSense')}
          </div>
        ) : !signedIn ? (
          <section className="settings-card capabilities-gate">
            <span className="capabilities-gate-mark" aria-hidden="true">
              <IconTools size={22} />
            </span>
            <strong>{t('common.signInTitle')}</strong>
            <p>{t('capabilities.signInDescription')}</p>
            <button type="button" className="settings-action" onClick={onOpenSettings}>
              {t('common.openSettings')}
            </button>
          </section>
        ) : (
          <section className="settings-card capabilities-list" aria-busy={loading}>
            {error && (
              <div className="settings-inline-error" role="alert">
                {error}
              </div>
            )}
            {loading && items.length === 0 && (
              <div className="capabilities-state" role="status">
                {t('capabilities.loading')}
              </div>
            )}
            {!loading && !error && items.length === 0 && (
              <div className="capabilities-state" role="status">
                {deferredSearch
                  ? t('capabilities.noMatches')
                  : tab === 'installed'
                    ? t('capabilities.emptyInstalled')
                    : t('capabilities.emptyMarketplace')}
              </div>
            )}
            {tab === 'installed'
              ? installed.map((capability) => (
                  <div className="capability-row" key={capability.id}>
                    <span className={`capability-kind kind-${capability.type}`}>
                      {typeLabel(capability.type)}
                    </span>
                    <div className="capability-copy">
                      <strong>
                        {capability.display_name || capability.name}
                        {capability.is_builtin
                          ? ` · ${t('capabilities.builtIn')}`
                          : ''}
                      </strong>
                      <span>{capability.description || capability.slug}</span>
                    </div>
                    <span className={`capability-status status-${capability.status}`}>
                      {statusLabel(capability.status)}
                    </span>
                    {!capability.is_builtin && capability.can_delete && (
                      <div className="capability-actions">
                        <button
                          type="button"
                          className="settings-action"
                          disabled={busy === capability.id}
                          onClick={() => void toggle(capability)}
                        >
                          {capability.preference_status === 'enabled'
                            ? t('common.disable')
                            : t('common.enable')}
                        </button>
                        <button
                          type="button"
                          className="settings-action capability-danger"
                          disabled={busy === capability.id}
                          onClick={() => void remove(capability)}
                        >
                          {t('capabilities.remove')}
                        </button>
                      </div>
                    )}
                  </div>
                ))
              : marketplace.map((item) => (
                  <div className="capability-row" key={item.listing_id}>
                    <span className={`capability-kind kind-${item.type}`}>
                      {typeLabel(item.type)}
                    </span>
                    <div className="capability-copy">
                      <strong>{item.release.display_name || item.release.name}</strong>
                      <span>{item.release.description || item.publisher_name}</span>
                      <span className="capability-meta">
                        {t('capabilities.publisherInstalls', {
                          publisher: item.publisher_name,
                          installs: t('common.installs', {
                            count: item.install_count,
                          }),
                        })}
                      </span>
                    </div>
                    {item.installed_capability_id && !item.update_available ? (
                      <span className="capability-installed">
                        {t('common.installed')}
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="settings-action"
                        disabled={busy === item.listing_id}
                        onClick={() => void install(item)}
                      >
                        {item.update_available
                          ? t('common.update')
                          : t('common.install')}
                      </button>
                    )}
                  </div>
                ))}
          </section>
        )}
      </div>
    </div>
  )
}
