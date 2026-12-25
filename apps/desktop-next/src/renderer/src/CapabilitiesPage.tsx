import { type ReactNode, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { useTranslation } from 'react-i18next'
import { LinkSenseManagementPage, ResourceSearch, ResourceState, ResourceSummary } from './LinkSenseManagementPage'
import { ApplicationList } from './ApplicationList'
import { CapabilityTab, type CapabilityTab as CapabilityTabType } from './appHistory'
import { cloudAccount } from './useCloudHistory'
import { cloudSkills, type CloudResource } from './cloudResources'
import type { LinkSenseApplication } from '../../shared/applications'
import type {
  CapabilityType,
  LinkSenseCapability,
  LinkSenseMarketplaceItem,
} from '../../shared/capabilities'
import type { LinkSenseConnectionState } from '../../shared/linksense'
import type { LinkSenseSite, LinkSenseSiteStatus } from '../../shared/sites'
import { errorMessage as message, formatBytes, formatDate } from './format'
import { BlocksIcon, GlobeIcon, PuzzleIcon, SparklesIcon } from 'lucide-react'
import { Button, IconButton } from '@/components/ui/button'

interface Props {
  tab: CapabilityTabType
  onTabChange: (tab: CapabilityTabType) => void
  onOpenSettings: () => void
  onOpenCloudTask?: (conversationId: string) => void
  onUseInCloud?: (resource: CloudResource) => void
}

type TypeFilter = 'all' | CapabilityType
type SiteFilter = 'all' | LinkSenseSiteStatus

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

export function CapabilitiesPage({ tab, onTabChange, onOpenSettings, onOpenCloudTask, onUseInCloud }: Props) {
  const { t, i18n } = useTranslation()
  const [status, setStatus] = useState<LinkSenseConnectionState | null>(null)
  const [type, setType] = useState<TypeFilter>('all')
  const [siteStatus, setSiteStatus] = useState<SiteFilter>('all')
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search.trim())
  const [applications, setApplications] = useState<LinkSenseApplication[]>([])
  const [sites, setSites] = useState<LinkSenseSite[]>([])
  const [confirmingSite, setConfirmingSite] = useState<string | null>(null)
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
  const query = tab === CapabilityTab.Applications ? '' : deferredSearch

  const load = useCallback(async () => {
    const request = ++generation.current
    if (!account) {
      setApplications([])
      setSites([])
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
      if (tab === CapabilityTab.Applications) {
        const apps = await window.linksense.linksenseApplications(account)
        if (generation.current === request) setApplications(apps)
      } else if (tab === CapabilityTab.Sites) {
        const result = await window.linksense.linksenseSites({
          limit: 50,
          ...(siteStatus === 'all' ? {} : { status: siteStatus }),
          ...(query ? { search: query } : {}),
        })
        if (generation.current === request) setSites(result.items)
      } else if (tab === CapabilityTab.Installed) {
        const managed = await window.linksense.linksenseCapabilities({ view: 'managed', ...filter })
        if (generation.current === request) setInstalled(managed.items)
      } else {
        const catalog = await window.linksense.linksenseMarketplace(filter)
        if (generation.current === request) setMarketplace(catalog.items)
      }
    } catch (loadError) {
      if (generation.current !== request) return
      if (tab === CapabilityTab.Applications) setApplications([])
      if (tab === CapabilityTab.Sites) setSites([])
      setError(tab === CapabilityTab.Applications ? t('resourceActions.loadFailed') : message(loadError))
    } finally {
      if (generation.current === request) setLoading(false)
    }
  }, [account, tab, type, siteStatus, query, t])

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

  const openSite = (site: LinkSenseSite) => {
    const url = site.url ?? (status?.origin ? new URL(site.url_path, status.origin).toString() : null)
    if (!url) {
      setError(t('sites.publicUrlMissing'))
      return
    }
    void window.linksense.openWebPage(url).catch(openError => setError(message(openError)))
  }

  const toggleSite = (site: LinkSenseSite) =>
    run(site.id, () =>
      window.linksense.linksenseSetSiteStatus(
        site.id,
        site.status === 'published' ? 'disabled' : 'published',
      ),
    )

  const removeSite = (site: LinkSenseSite) =>
    run(site.id, async () => {
      await window.linksense.linksenseRemoveSite(site.id)
      setConfirmingSite(null)
    })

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
  const items = tab === CapabilityTab.Applications ? visibleApps
    : tab === CapabilityTab.Sites ? sites
      : tab === CapabilityTab.Installed ? installed : marketplace
  const filtered = Boolean(deferredSearch || (tab === CapabilityTab.Sites ? siteStatus !== 'all' : tab !== CapabilityTab.Applications && type !== 'all'))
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
      description={tab === CapabilityTab.Sites ? t('sites.signInDescription') : t('capabilities.signInDescription')}
      editor={tab === CapabilityTab.Sites ? CapabilityTab.Sites : CapabilityTab.Applications}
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
              {Object.values(CapabilityTab).map(value => (
                <Button bare
                  type="button"
                  key={value}
                  aria-pressed={tab === value}
                  className={tab === value ? 'is-active' : ''}
                  disabled={busy !== null}
                  onClick={() => {
                    if (tab === value) return
                    setError(null)
                    setSearch('')
                    setConfirmingSite(null)
                    setLoading(true)
                    onTabChange(value)
                  }}
                >
                  {value === CapabilityTab.Sites ? t('nav.websites') : t(`resourceActions.${value}`)}
                </Button>
              ))}
            </div>
            <ResourceSearch
              value={search}
              onChange={setSearch}
              placeholder={tab === CapabilityTab.Sites ? t('sites.searchPlaceholder') : t('capabilities.searchPlaceholder')}
              label={tab === CapabilityTab.Sites ? t('sites.searchAria') : t('capabilities.searchAria')}
            />
          </div>
          {tab === CapabilityTab.Sites ? <div
            className="capabilities-filters"
            role="group"
            aria-label={t('sites.statusAria')}
          >
            {(
              [
                ['all', t('common.all')],
                ['published', t('common.published')],
                ['disabled', t('common.disabled')],
              ] as const
            ).map(([value, label]) => (
              <IconButton bare
                type="button"
                key={value}
                className={siteStatus === value ? 'is-active' : ''}
                aria-pressed={siteStatus === value}
                onClick={() => setSiteStatus(value)}
              >
                {label}
              </IconButton>
            ))}
          </div> : tab !== CapabilityTab.Applications && <div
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
              <IconButton bare
                type="button"
                key={value}
                className={type === value ? 'is-active' : ''}
                aria-pressed={type === value}
                onClick={() => setType(value)}
              >
                {label}
              </IconButton>
            ))}
          </div>}
        </>
      }
    >
      <section className="capabilities-list" aria-busy={loading}>
        {error && (
          <div className="settings-inline-error" role="alert">
            {error}
            <Button bare type="button" className="settings-action" disabled={loading} onClick={() => void load()}>
              {t('cloud.list.retry')}
            </Button>
          </div>
        )}
        {loading && items.length === 0 && (
          <ResourceState loading>{tab === CapabilityTab.Sites ? t('sites.loading') : t('capabilities.loading')}</ResourceState>
        )}
        {!loading && !error && items.length === 0 && (
          <ResourceState filtered={filtered}>
            {tab === CapabilityTab.Sites
              ? filtered ? t('sites.noMatches') : t('sites.empty')
              : filtered
                ? t('capabilities.noMatches')
                : tab === CapabilityTab.Applications
                  ? t('resourceActions.empty')
                  : tab === CapabilityTab.Installed
                    ? t('resourceActions.emptyTools')
                    : t('capabilities.emptyMarketplace')}
          </ResourceState>
        )}
        {tab === CapabilityTab.Applications && account && status && (
          <ApplicationList
            key={account}
            applications={visibleApps}
            accountScope={account}
            status={status}
            loading={loading}
            onOpenCloudTask={onOpenCloudTask}
          />
        )}
        {tab === CapabilityTab.Sites && sites.map(site => (
          <article className="resource-row" key={site.id} aria-label={site.name}>
            <ResourceSummary
              title={site.name}
              icon={GlobeIcon}
              badges={
                <span className={`resource-status status-${site.status}`}>
                  {site.status === 'published' ? t('common.published') : t('common.disabled')}
                </span>
              }
            >
              <span>{site.description || site.source_task_title || site.slug}</span>
              <span className="resource-meta">
                {t('sites.meta', {
                  slug: site.slug,
                  files: t('common.files', { count: site.file_count }),
                  size: formatBytes(site.size_bytes),
                  date: formatDate(site.updated_at, i18n.language),
                })}
              </span>
            </ResourceSummary>
            {confirmingSite === site.id ? (
              <div className="resource-actions">
                <Button bare type="button" className="settings-action capability-danger"
                  disabled={busy === site.id} onClick={() => void removeSite(site)}>
                  {t('common.confirmDelete')}
                </Button>
                <Button bare type="button" className="settings-action" onClick={() => setConfirmingSite(null)}>
                  {t('common.cancel')}
                </Button>
              </div>
            ) : (
              <div className="resource-actions">
                {onOpenCloudTask && status?.bootstrap?.desktopCloudTasks && site.conversation_id && (
                  <Button bare type="button" className="settings-action" disabled={loading || busy === site.id}
                    onClick={() => site.conversation_id && onOpenCloudTask(site.conversation_id)}>
                    {t('resourceActions.sourceTask')}
                  </Button>
                )}
                <Button bare type="button" className="settings-action" onClick={() => openSite(site)}>
                  {t('common.open')}
                </Button>
                <Button bare type="button" className="settings-action" disabled={busy === site.id}
                  onClick={() => void toggleSite(site)}>
                  {site.status === 'published' ? t('common.disable') : t('common.publish')}
                </Button>
                <Button bare type="button" className="settings-action capability-danger" disabled={busy === site.id}
                  onClick={() => setConfirmingSite(site.id)}>
                  {t('common.delete')}
                </Button>
              </div>
            )}
          </article>
        ))}
        {tab === CapabilityTab.Installed && installed.map((capability) => {
          const skill = skills.get(capability.id)
          return (
            <article className="capability-row" key={capability.id} aria-label={capability.display_name || capability.name}>
              <CapabilitySummary
                item={capability}
                badges={<>
                  <Badge variant="secondary" className="h-auto min-h-[18px] rounded-md bg-[color-mix(in_srgb,var(--ls-muted)_9%,transparent)] px-1.5 py-0 text-xs font-normal leading-4 text-[var(--ls-muted)]">{typeLabel(capability.type)}</Badge>
                  {capability.is_builtin && <Badge variant="secondary" className="h-auto min-h-[18px] rounded-md bg-[color-mix(in_srgb,var(--ls-muted)_9%,transparent)] px-1.5 py-0 text-xs font-normal leading-4 text-[var(--ls-muted)]">{t('capabilities.builtIn')}</Badge>}
                  <span className={`resource-status status-${capability.status}`}>{statusLabel(capability.status)}</span>
                </>}
              />
              <div className="capability-actions">
                {cloudReady && onUseInCloud && skill && !error && (
                  <Button bare
                    type="button"
                    className="settings-action"
                    disabled={loading || busy === capability.id}
                    onClick={() => onUseInCloud(skill)}
                  >
                    {t('resourceActions.useInCloud')}
                  </Button>
                )}
                {!capability.is_builtin && capability.can_delete && <>
                  <Button bare
                    type="button"
                    className="settings-action"
                    disabled={busy === capability.id}
                    onClick={() => void toggle(capability)}
                  >
                    {capability.preference_status === 'enabled'
                      ? t('common.disable')
                      : t('common.enable')}
                  </Button>
                  <Button bare
                    type="button"
                    className="settings-action capability-danger"
                    disabled={busy === capability.id}
                    onClick={() => void remove(capability)}
                  >
                    {t('capabilities.remove')}
                  </Button>
                </>}
              </div>
            </article>
          )
        })}
        {tab === CapabilityTab.Marketplace && marketplace.map((item) => (
          <article className="capability-row" key={item.listing_id} aria-label={item.release.display_name || item.release.name}>
            <CapabilitySummary
              item={item}
              badges={<Badge variant="secondary" className="h-auto min-h-[18px] rounded-md bg-[color-mix(in_srgb,var(--ls-muted)_9%,transparent)] px-1.5 py-0 text-xs font-normal leading-4 text-[var(--ls-muted)]">{typeLabel(item.type)}</Badge>}
            />
            {item.installed_capability_id && !item.update_available ? (
              <span className="capability-installed">
                {t('common.installed')}
              </span>
            ) : (
              <Button bare
                type="button"
                className="settings-action"
                disabled={busy === item.listing_id}
                onClick={() => void install(item)}
              >
                {item.update_available
                  ? t('common.update')
                  : t('common.install')}
              </Button>
            )}
          </article>
        ))}
      </section>
    </LinkSenseManagementPage>
  )
}
