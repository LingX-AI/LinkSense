import { type ReactNode, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LinkSenseManagementPage, ResourceSearch, ResourceState, ResourceSummary } from './LinkSenseManagementPage'
import { ApplicationList } from './ApplicationList'
import { cloudAccount } from './useCloudHistory'
import { cloudSkills, type CloudResource } from './cloudResources'
import type { LinkSenseApplication } from '../../shared/applications'
import type {
  CapabilityType,
  LinkSenseCapability,
  LinkSenseMarketplaceItem,
} from '../../shared/capabilities'
import type { LinkSenseConnectionState } from '../../shared/linksense'
import { errorMessage as message } from './format'
import { BlocksIcon, PuzzleIcon, SparklesIcon } from 'lucide-react'

interface Props {
  onOpenSettings: () => void
  onOpenCloudTask?: (conversationId: string) => void
  onUseInCloud?: (resource: CloudResource) => void
}

type Tab = 'applications' | 'installed' | 'marketplace'
type TypeFilter = 'all' | CapabilityType

export function CapabilitySummary({ item, badges }: {
  item: LinkSenseCapability | LinkSenseMarketplaceItem
  badges: ReactNode
}) {
  const { t } = useTranslation()
  const details = 'release' in item ? item.release : item
  const title = details.display_name?.trim() || details.name.trim()
  const publisher = 'publisher_name' in item ? item.publisher_name.trim() : null
  const description = [details.description?.trim(), 'slug' in item ? item.slug.trim() : null]
    .find(value => value && value !== title && value !== publisher)
  return (
    <ResourceSummary title={title} icon={item.type === 'skill' ? SparklesIcon : PuzzleIcon} badges={badges}>
      {description && <span>{description}</span>}
      {'release' in item && (
        <span className="resource-meta">
          {t('capabilities.publisherInstalls', {
            publisher: item.publisher_name,
            installs: t('common.installs', { count: item.install_count }),
          })}
        </span>
      )}
    </ResourceSummary>
  )
}

export function CapabilitiesPage({ onOpenSettings, onOpenCloudTask, onUseInCloud }: Props) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<LinkSenseConnectionState | null>(null)
  const [tab, setTab] = useState<Tab>('applications')
  const [type, setType] = useState<TypeFilter>('all')
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search.trim())
  const [applications, setApplications] = useState<LinkSenseApplication[]>([])
  const [installed, setInstalled] = useState<LinkSenseCapability[]>([])
  const skills = useMemo(() => new Map(cloudSkills(installed).map(item => [item.id, item])), [installed])
  const [marketplace, setMarketplace] = useState<LinkSenseMarketplaceItem[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const generation = useRef(0)

  useEffect(() => {
    void window.linksense
      .linksenseStatus()
      .then(setStatus)
      .catch(() => undefined)
    return window.linksense.onLinkSenseStatus(setStatus)
  }, [])

  const account = cloudAccount(status)
  const cloudReady = status?.bootstrap?.desktopCloudTasks && !status.bootstrap.selectionRequired &&
    (status.bootstrap.aiHarness ?? 'codex') === 'codex'
  const query = tab === 'applications' ? '' : deferredSearch

  const load = useCallback(async () => {
    const request = ++generation.current
    if (!account) {
      setApplications([])
      setInstalled([])
      setMarketplace([])
      setError(null)
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const filter = {
        ...(type === 'all' ? {} : { type }),
        ...(query ? { search: query } : {}),
      }
      if (tab === 'applications') {
        const apps = await window.linksense.linksenseApplications(account)
        if (generation.current === request) setApplications(apps)
      } else if (tab === 'installed') {
        const managed = await window.linksense.linksenseCapabilities({ view: 'managed', ...filter })
        if (generation.current === request) setInstalled(managed.items)
      } else {
        const catalog = await window.linksense.linksenseMarketplace(filter)
        if (generation.current === request) setMarketplace(catalog.items)
      }
    } catch (loadError) {
      if (generation.current !== request) return
      if (tab === 'applications') setApplications([])
      setError(tab === 'applications' ? t('resourceActions.loadFailed') : message(loadError))
    } finally {
      if (generation.current === request) setLoading(false)
    }
  }, [account, tab, type, query, t])

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), query ? 250 : 0)
    return () => {
      window.clearTimeout(timer)
      ++generation.current
    }
  }, [load, query])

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

  const searchTerm = deferredSearch.toLowerCase()
  const visibleApps = !searchTerm ? applications : applications.filter(app =>
    [app.name, app.description, app.ownerName].some(value => value?.toLowerCase().includes(searchTerm)),
  )
  const items = tab === 'applications' ? visibleApps : tab === 'installed' ? installed : marketplace
  const typeLabel = (capabilityType: CapabilityType) =>
    capabilityType === 'skill'
      ? t('capabilities.skill')
      : t('resourceActions.plugin')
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
    <LinkSenseManagementPage
      title={t('capabilities.title')}
      description={t('capabilities.signInDescription')}
      editor="applications"
      status={status}
      icon={BlocksIcon}
      onConnect={onOpenSettings}
      onReload={load}
      filters={
        <>
          <div className="capabilities-toolbar">
            <div
              className="capabilities-tabs"
              role="group"
              aria-label={t('capabilities.viewsAria')}
            >
              {(['applications', 'installed', 'marketplace'] as const).map(value => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={tab === value}
                  className={tab === value ? 'is-active' : ''}
                  disabled={busy !== null}
                  onClick={() => {
                    if (tab === value) return
                    setError(null)
                    setSearch('')
                    setLoading(true)
                    setTab(value)
                  }}
                >
                  {t(`resourceActions.${value}`)}
                </button>
              ))}
            </div>
            <ResourceSearch
              value={search}
              onChange={setSearch}
              placeholder={t('capabilities.searchPlaceholder')}
              label={t('capabilities.searchAria')}
            />
          </div>
          {tab !== 'applications' && <div
            className="capabilities-filters"
            role="group"
            aria-label={t('capabilities.typeAria')}
          >
            {(
              [
                ['all', t('capabilities.typeAll')],
                ['plugin', t('resourceActions.plugin')],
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
          </div>}
        </>
      }
    >
      <section className="capabilities-list" aria-busy={loading}>
        {error && (
          <div className="settings-inline-error" role="alert">
            {error}
            <button type="button" className="settings-action" disabled={loading} onClick={() => void load()}>
              {t('cloud.list.retry')}
            </button>
          </div>
        )}
        {loading && items.length === 0 && (
          <ResourceState loading>{t('capabilities.loading')}</ResourceState>
        )}
        {!loading && !error && items.length === 0 && (
          <ResourceState filtered={Boolean(deferredSearch || (tab !== 'applications' && type !== 'all'))}>
            {deferredSearch || (tab !== 'applications' && type !== 'all')
              ? t('capabilities.noMatches')
              : tab === 'applications'
                ? t('resourceActions.empty')
                : tab === 'installed'
                  ? t('resourceActions.emptyTools')
                  : t('capabilities.emptyMarketplace')}
          </ResourceState>
        )}
        {tab === 'applications' && account && status && (
          <ApplicationList
            key={account}
            applications={visibleApps}
            accountScope={account}
            status={status}
            loading={loading}
            onOpenCloudTask={onOpenCloudTask}
          />
        )}
        {tab === 'installed' && installed.map((capability) => {
          const skill = skills.get(capability.id)
          return (
            <article className="capability-row" key={capability.id} aria-label={capability.display_name || capability.name}>
              <CapabilitySummary
                item={capability}
                badges={<>
                  <span className="capability-kind">{typeLabel(capability.type)}</span>
                  {capability.is_builtin && <span className="capability-kind">{t('capabilities.builtIn')}</span>}
                  <span className={`resource-status status-${capability.status}`}>{statusLabel(capability.status)}</span>
                </>}
              />
              <div className="capability-actions">
                {cloudReady && onUseInCloud && skill && !error && (
                  <button
                    type="button"
                    className="settings-action"
                    disabled={loading || busy === capability.id}
                    onClick={() => onUseInCloud(skill)}
                  >
                    {t('resourceActions.useInCloud')}
                  </button>
                )}
                {!capability.is_builtin && capability.can_delete && <>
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
                </>}
              </div>
            </article>
          )
        })}
        {tab === 'marketplace' && marketplace.map((item) => (
          <article className="capability-row" key={item.listing_id} aria-label={item.release.display_name || item.release.name}>
            <CapabilitySummary
              item={item}
              badges={<span className="capability-kind">{typeLabel(item.type)}</span>}
            />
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
          </article>
        ))}
      </section>
    </LinkSenseManagementPage>
  )
}
