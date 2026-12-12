import { useCallback, useDeferredValue, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LinkSenseManagementHeading } from './LinkSenseManagementHeading'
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
import { IconBookOpen, IconSearch } from './icons'

interface Props {
  onOpenSettings: () => void
}

type LifecycleFilter = 'active' | 'archived' | 'all'

export function KnowledgePage({ onOpenSettings }: Props) {
  const { t, i18n } = useTranslation()
  const [status, setStatus] = useState<LinkSenseConnectionState | null>(null)
  const [scope, setScope] = useState<LinkSenseKnowledgeScope>('all')
  const [lifecycle, setLifecycle] = useState<LifecycleFilter>('active')
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search.trim())
  const [bases, setBases] = useState<LinkSenseKnowledgeBase[]>([])
  const [available, setAvailable] = useState(true)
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
    <div className="settings-page capabilities-page">
      <div className="settings-content">
        <LinkSenseManagementHeading
          title={t('knowledge.title')}
          editor="knowledge"
          signedIn={signedIn}
          onReturn={load}
        />

        <section className="settings-section">
          <div className="capabilities-toolbar">
            <div
              className="capabilities-tabs"
              role="tablist"
              aria-label={t('knowledge.scopeAria')}
            >
              {(
                [
                  ['all', t('knowledge.scopeAll')],
                  ['owned', t('knowledge.scopeMine')],
                  ['shared', t('knowledge.scopeShared')],
                ] as const
              ).map(([value, label]) => (
                <button
                  type="button"
                  role="tab"
                  key={value}
                  aria-selected={scope === value}
                  className={scope === value ? 'is-active' : ''}
                  onClick={() => setScope(value)}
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
                placeholder={t('knowledge.searchPlaceholder')}
                aria-label={t('knowledge.searchAria')}
                onChange={(event) => setSearch(event.currentTarget.value)}
              />
            </label>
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
              <button
                type="button"
                key={value}
                className={lifecycle === value ? 'is-active' : ''}
                aria-pressed={lifecycle === value}
                onClick={() => setLifecycle(value)}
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
        ) : !signedIn || !available ? (
          <section className="settings-card capabilities-gate">
            <span className="capabilities-gate-mark" aria-hidden="true">
              <IconBookOpen size={22} />
            </span>
            <strong>
              {signedIn
                ? t('knowledge.unavailableTitle')
                : t('common.signInTitle')}
            </strong>
            <p>
              {signedIn
                ? t('knowledge.unavailableDescription')
                : t('knowledge.signInDescription')}
            </p>
            {!signedIn && (
              <button type="button" className="settings-action" onClick={onOpenSettings}>
                {t('common.openSettings')}
              </button>
            )}
          </section>
        ) : (
          <section className="settings-card capabilities-list" aria-busy={loading}>
            {error && (
              <div className="settings-inline-error" role="alert">
                {error}
              </div>
            )}
            {loading && bases.length === 0 && (
              <div className="capabilities-state" role="status">
                {t('knowledge.loading')}
              </div>
            )}
            {!loading && !error && bases.length === 0 && (
              <div className="capabilities-state" role="status">
                {emptyMessage}
              </div>
            )}
            {bases.map((base) => (
              <div className="resource-row" key={base.id}>
                <span className={`resource-status status-${base.lifecycle_status}`}>
                  {base.lifecycle_status === 'archived'
                    ? t('common.archived')
                    : t('common.active')}
                </span>
                <div className="resource-copy">
                  <strong>{base.name}</strong>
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
                </div>
                {confirming === base.id ? (
                  <div className="resource-actions">
                    <button
                      type="button"
                      className="settings-action capability-danger"
                      disabled={busy === base.id}
                      onClick={() => void remove(base)}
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
                    {base.lifecycle_status === 'archived' &&
                      base.permissions.restore && (
                        <button
                          type="button"
                          className="settings-action"
                          disabled={busy === base.id}
                          onClick={() => void restore(base)}
                        >
                          {t('common.restore')}
                        </button>
                      )}
                    {base.lifecycle_status === 'active' && base.permissions.archive && (
                      <button
                        type="button"
                        className="settings-action"
                        disabled={busy === base.id}
                        onClick={() => void archive(base)}
                      >
                        {t('common.archive')}
                      </button>
                    )}
                    {base.permissions.delete && (
                      <button
                        type="button"
                        className="settings-action capability-danger"
                        disabled={busy === base.id}
                        onClick={() => setConfirming(base.id)}
                      >
                        {t('common.delete')}
                      </button>
                    )}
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
