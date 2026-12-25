import { useCallback, useDeferredValue, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LinkSenseManagementPage, ResourceSearch, ResourceState, ResourceSummary } from './LinkSenseManagementPage'
import { cloudKnowledge, type CloudResource } from './cloudResources'
import { cloudAccount } from './useCloudHistory'
import type { LinkSenseConnectionState } from '../../shared/linksense'
import type {
  LinkSenseKnowledgeBase,
  LinkSenseKnowledgeScope,
} from '../../shared/knowledge'
import {
  errorMessage as message,
  formatBytes,
  formatDate,
} from './format'
import { LibraryBigIcon } from 'lucide-react'
import { Button, IconButton } from '@/components/ui/button'

interface Props {
  onOpenSettings: () => void
  onUseInCloud?: (resource: CloudResource) => void
}

type LifecycleFilter = 'active' | 'archived' | 'all'

export function KnowledgePage({ onOpenSettings, onUseInCloud }: Props) {
  const { t, i18n } = useTranslation()
  const [status, setStatus] = useState<LinkSenseConnectionState | null>(null)
  const [scope, setScope] = useState<LinkSenseKnowledgeScope>('all')
  const [lifecycle, setLifecycle] = useState<LifecycleFilter>('active')
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search.trim())
  const [bases, setBases] = useState<LinkSenseKnowledgeBase[]>([])
  const [available, setAvailable] = useState(true)
  const [searchAccount, setSearchAccount] = useState<string | null>(null)
  const [searchFailed, setSearchFailed] = useState(false)
  const [retry, setRetry] = useState(0)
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
  const cloudScope = onUseInCloud && status?.bootstrap?.desktopCloudTasks &&
    !status.bootstrap.selectionRequired ? cloudAccount(status) : null

  useEffect(() => {
    if (!cloudScope) return
    let current = true
    void window.linksense.linksenseKnowledgeSearchAvailable().then(enabled => {
      if (current) setSearchAccount(enabled ? cloudScope : null)
    }).catch(() => {
      if (current) setSearchFailed(true)
    })
    return () => { current = false }
  }, [cloudScope, retry])

  const load = useCallback(async () => {
    if (!signedIn) {
      setBases([])
      return
    }
    setLoading(true)
    setError(null)
    try {
      const result = await window.linksense.linksenseKnowledge({
        scope,
        lifecycleStatus: lifecycle,
        limit: 50,
        ...(deferredSearch ? { search: deferredSearch } : {}),
      })
      setBases(result.items)
      setAvailable(result.available)
    } catch (loadError) {
      setError(message(loadError))
    } finally {
      setLoading(false)
    }
  }, [signedIn, scope, lifecycle, deferredSearch])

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

  const archive = (base: LinkSenseKnowledgeBase) =>
    run(base.id, () => window.linksense.linksenseArchiveKnowledge(base.id))

  const restore = (base: LinkSenseKnowledgeBase) =>
    run(base.id, () => window.linksense.linksenseRestoreKnowledge(base.id))

  const remove = (base: LinkSenseKnowledgeBase) =>
    run(base.id, () => window.linksense.linksenseRemoveKnowledge(base.id))

  const emptyMessage = deferredSearch
    ? t('knowledge.noMatches')
    : lifecycle === 'archived'
      ? t('knowledge.noArchived')
      : scope === 'shared'
        ? t('knowledge.noShared')
        : t('knowledge.empty')

  return (
    <LinkSenseManagementPage
      description={t('knowledge.signInDescription')}
      editor="knowledge"
      status={status}
      icon={LibraryBigIcon}
      unavailable={available ? undefined : {
        title: t('knowledge.unavailableTitle'),
        description: t('knowledge.unavailableDescription'),
      }}
      onConnect={onOpenSettings}
      onReload={load}
      filters={
        <>
          <div className="capabilities-toolbar">
            <div
              className="capabilities-filters"
              role="group"
              aria-label={t('knowledge.scopeAria')}
            >
              {(
                [
                  ['all', t('knowledge.scopeAll')],
                  ['owned', t('knowledge.scopeMine')],
                  ['shared', t('knowledge.scopeShared')],
                ] as const
              ).map(([value, label]) => (
                <IconButton bare
                  type="button"
                  key={value}
                  aria-pressed={scope === value}
                  className={scope === value ? 'is-active' : ''}
                  onClick={() => setScope(value)}
                >
                  {label}
                </IconButton>
              ))}
            </div>
            <ResourceSearch
              value={search}
              onChange={setSearch}
              placeholder={t('knowledge.searchPlaceholder')}
              label={t('knowledge.searchAria')}
            />
          </div>
          <div
            className="capabilities-filters"
            role="group"
            aria-label={t('knowledge.lifecycleAria')}
          >
            {(
              [
                ['active', t('common.active')],
                ['archived', t('common.archived')],
                ['all', t('common.all')],
              ] as const
            ).map(([value, label]) => (
              <IconButton bare
                type="button"
                key={value}
                className={lifecycle === value ? 'is-active' : ''}
                aria-pressed={lifecycle === value}
                onClick={() => setLifecycle(value)}
              >
                {label}
              </IconButton>
            ))}
          </div>
        </>
      }
    >
      <section className="capabilities-list" aria-busy={loading}>
        {cloudScope && searchFailed && (
          <div className="settings-inline-error" role="alert">
            {t('cloud.resources.failed')}
            <Button bare type="button" className="settings-action" onClick={() => {
              setSearchFailed(false)
              setRetry(value => value + 1)
            }}>
              {t('cloud.list.retry')}
            </Button>
          </div>
        )}
        {error && (
          <div className="settings-inline-error" role="alert">
            {error}
          </div>
        )}
        {loading && bases.length === 0 && (
          <ResourceState loading>{t('knowledge.loading')}</ResourceState>
        )}
        {!loading && !error && bases.length === 0 && (
          <ResourceState filtered={Boolean(deferredSearch || scope !== 'all' || lifecycle !== 'active')}>
            {emptyMessage}
          </ResourceState>
        )}
        {bases.map((base) => (
          <article className="resource-row" key={base.id} aria-label={base.name}>
            <ResourceSummary
              title={base.name}
              icon={LibraryBigIcon}
              badges={
                <span className={`resource-status status-${base.lifecycle_status}`}>
                  {base.lifecycle_status === 'archived'
                    ? t('common.archived')
                    : t('common.active')}
                </span>
              }
            >
              <span>
                {base.description ||
                  (base.is_owner
                    ? t('common.ownedByYou')
                    : t('common.ownedBy', {
                        name: base.owner.name,
                      }))}
              </span>
              <span className="resource-meta">
                {t('common.documentsReady', {
                  ready: base.ready_document_count,
                  total: base.document_count,
                })}{' '}
                ·{' '}
                {t('common.storageOf', {
                  used: formatBytes(base.storage_used_bytes),
                  quota: formatBytes(base.storage_quota_bytes),
                })}{' '}
                ·{' '}
                {t('common.updated', {
                  date: formatDate(base.updated_at, i18n.language),
                })}
                {base.availability_status === 'disabled'
                  ? ` · ${t('common.disabled')}`
                  : ''}
              </span>
            </ResourceSummary>
            {confirming === base.id ? (
              <div className="resource-actions">
                <Button bare
                  type="button"
                  className="settings-action capability-danger"
                  disabled={busy === base.id}
                  onClick={() => void remove(base)}
                >
                  {t('common.confirmDelete')}
                </Button>
                <Button bare
                  type="button"
                  className="settings-action"
                  onClick={() => setConfirming(null)}
                >
                  {t('common.cancel')}
                </Button>
              </div>
            ) : (
              <div className="resource-actions">
                {onUseInCloud && cloudScope && searchAccount === cloudScope &&
                  !searchFailed && !error && !cloudKnowledge(base).unavailable && (
                    <Button bare
                      type="button"
                      className="settings-action"
                      disabled={loading || busy === base.id}
                      onClick={() => onUseInCloud(cloudKnowledge(base))}
                    >
                      {t('resourceActions.useInCloud')}
                    </Button>
                  )}
                {base.lifecycle_status === 'archived' &&
                  base.permissions.restore && (
                    <Button bare
                      type="button"
                      className="settings-action"
                      disabled={busy === base.id}
                      onClick={() => void restore(base)}
                    >
                      {t('common.restore')}
                    </Button>
                  )}
                {base.lifecycle_status === 'active' && base.permissions.archive && (
                  <Button bare
                    type="button"
                    className="settings-action"
                    disabled={busy === base.id}
                    onClick={() => void archive(base)}
                  >
                    {t('common.archive')}
                  </Button>
                )}
                {base.permissions.delete && (
                  <Button bare
                    type="button"
                    className="settings-action capability-danger"
                    disabled={busy === base.id}
                    onClick={() => setConfirming(base.id)}
                  >
                    {t('common.delete')}
                  </Button>
                )}
              </div>
            )}
          </article>
        ))}
      </section>
    </LinkSenseManagementPage>
  )
}
