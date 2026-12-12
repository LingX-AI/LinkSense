import { useCallback, useDeferredValue, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LinkSenseManagementHeading } from './LinkSenseManagementHeading'
import type { LinkSenseConnectionState } from '../../shared/linksense'
import type { LinkSenseSite, LinkSenseSiteStatus } from '../../shared/sites'
import { errorMessage as message, formatBytes, formatDate } from './format'
import { IconDesktop, IconSearch } from './icons'

interface Props {
  onOpenSettings: () => void
}

type StatusFilter = 'all' | LinkSenseSiteStatus

export function SitesPage({ onOpenSettings }: Props) {
  const { t, i18n } = useTranslation()
  const [status, setStatus] = useState<LinkSenseConnectionState | null>(null)
  const [filter, setFilter] = useState<StatusFilter>('all')
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search.trim())
  const [sites, setSites] = useState<LinkSenseSite[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)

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
      setSites([])
      return
    }
    setLoading(true)
    setError(null)
    try {
      const result = await window.linksense.linksenseSites({
        limit: 50,
        ...(filter === 'all' ? {} : { status: filter }),
        ...(deferredSearch ? { search: deferredSearch } : {}),
      })
      setSites(result.items)
    } catch (loadError) {
      setError(message(loadError))
    } finally {
      setLoading(false)
    }
  }, [signedIn, filter, deferredSearch])

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), deferredSearch ? 250 : 0)
    return () => window.clearTimeout(timer)
  }, [load, deferredSearch])

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key)
    setError(null)
    try {
      await action()
      setConfirming(null)
      await load()
    } catch (actionError) {
      setError(message(actionError))
    } finally {
      setBusy(null)
    }
  }

  const open = (site: LinkSenseSite) => {
    const url =
      site.url ??
      (status?.origin ? new URL(site.url_path, status.origin).toString() : null)
    if (!url) {
      setError(t('sites.publicUrlMissing'))
      return
    }
    void window.linksense.openExternal(url).catch((openError) => {
      setError(message(openError))
    })
  }

  const toggle = (site: LinkSenseSite) =>
    run(site.id, () =>
      window.linksense.linksenseSetSiteStatus(
        site.id,
        site.status === 'published' ? 'disabled' : 'published',
      ),
    )

  const remove = (site: LinkSenseSite) =>
    run(site.id, () => window.linksense.linksenseRemoveSite(site.id))

  return (
    <div className="settings-page capabilities-page">
      <div className="settings-content">
        <LinkSenseManagementHeading
          title={t('sites.title')}
          editor="sites"
          signedIn={signedIn}
          onReturn={load}
        />

        <section className="settings-section">
          <div className="capabilities-toolbar">
            <div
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
                <button
                  type="button"
                  key={value}
                  className={filter === value ? 'is-active' : ''}
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            <label className="capabilities-search">
              <IconSearch size={14} aria-hidden="true" />
              <input
                type="search"
                value={search}
                placeholder={t('sites.searchPlaceholder')}
                aria-label={t('sites.searchAria')}
                onChange={(event) => setSearch(event.currentTarget.value)}
              />
            </label>
          </div>
        </section>

        {!status ? (
          <div className="capabilities-state" role="status">
            {t('common.loadingLinkSense')}
          </div>
        ) : !signedIn ? (
          <section className="settings-card capabilities-gate">
            <span className="capabilities-gate-mark" aria-hidden="true">
              <IconDesktop size={22} />
            </span>
            <strong>{t('common.signInTitle')}</strong>
            <p>{t('sites.signInDescription')}</p>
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
            {loading && sites.length === 0 && (
              <div className="capabilities-state" role="status">
                {t('sites.loading')}
              </div>
            )}
            {!loading && !error && sites.length === 0 && (
              <div className="capabilities-state" role="status">
                {deferredSearch
                  ? t('sites.noMatches')
                  : t('sites.empty')}
              </div>
            )}
            {sites.map((site) => (
              <div className="resource-row" key={site.id}>
                <span className={`resource-status status-${site.status}`}>
                  {site.status === 'published'
                    ? t('common.published')
                    : t('common.disabled')}
                </span>
                <div className="resource-copy">
                  <strong>{site.name}</strong>
                  <span>{site.description || site.source_task_title || site.slug}</span>
                  <span className="resource-meta">
                    {t('sites.meta', {
                      slug: site.slug,
                      files: t('common.files', { count: site.file_count }),
                      size: formatBytes(site.size_bytes),
                      date: formatDate(site.updated_at, i18n.language),
                    })}
                  </span>
                </div>
                {confirming === site.id ? (
                  <div className="resource-actions">
                    <button
                      type="button"
                      className="settings-action capability-danger"
                      disabled={busy === site.id}
                      onClick={() => void remove(site)}
                    >
                      {t('common.confirmDelete')}
                    </button>
                    <button
                      type="button"
                      className="settings-action"
                      onClick={() => setConfirming(null)}
                    >
                      {t('common.cancel')}
                    </button>
                  </div>
                ) : (
                  <div className="resource-actions">
                    <button
                      type="button"
                      className="settings-action"
                      onClick={() => open(site)}
                    >
                      {t('common.open')}
                    </button>
                    <button
                      type="button"
                      className="settings-action"
                      disabled={busy === site.id}
                      onClick={() => void toggle(site)}
                    >
                      {site.status === 'published'
                        ? t('common.disable')
                        : t('common.publish')}
                    </button>
                    <button
                      type="button"
                      className="settings-action capability-danger"
                      disabled={busy === site.id}
                      onClick={() => setConfirming(site.id)}
                    >
                      {t('common.delete')}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </section>
        )}
      </div>
    </div>
  )
}
