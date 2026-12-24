import { useCallback, useDeferredValue, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LinkSenseManagementPage, ResourceSearch, ResourceState, ResourceSummary } from './LinkSenseManagementPage'
import {
  type LinkSenseAutomation,
  type LinkSenseAutomationStatus,
} from '../../shared/automations'
import type { LinkSenseConnectionState } from '../../shared/linksense'
import { formatAutomationSchedule } from './formatAutomationSchedule'
import { errorMessage as message, formatDateTime } from './format'
import { ZapIcon } from 'lucide-react'
import { Button, IconButton } from '@/components/ui/button'

interface Props {
  onOpenSettings: () => void
  onOpenCloudTask?: (conversationId: string) => void
}

type StatusFilter = 'all' | LinkSenseAutomationStatus

export function AutomationsPage({ onOpenSettings, onOpenCloudTask }: Props) {
  const { t, i18n } = useTranslation()
  const [status, setStatus] = useState<LinkSenseConnectionState | null>(null)
  const [filter, setFilter] = useState<StatusFilter>('all')
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search.trim().toLowerCase())
  const [automations, setAutomations] = useState<LinkSenseAutomation[]>([])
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
      setAutomations([])
      return
    }
    setLoading(true)
    setError(null)
    try {
      const result = await window.linksense.linksenseAutomations()
      setAutomations(result.items)
    } catch (loadError) {
      setError(message(loadError))
    } finally {
      setLoading(false)
    }
  }, [signedIn])

  useEffect(() => {
    void load()
  }, [load])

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

  const toggle = (automation: LinkSenseAutomation) =>
    run(automation.id, () =>
      window.linksense.linksenseSetAutomationStatus(
        automation.id,
        automation.status === 'active' ? 'paused' : 'active',
      ),
    )

  const runNow = (automation: LinkSenseAutomation) =>
    run(automation.id, () => window.linksense.linksenseRunAutomation(automation.id))

  const remove = (automation: LinkSenseAutomation) =>
    run(automation.id, () =>
      window.linksense.linksenseRemoveAutomation(automation.id),
    )

  const visible = automations.filter((automation) => {
    if (filter !== 'all' && automation.status !== filter) return false
    if (!deferredSearch) return true
    return `${automation.title} ${automation.conversation.title}`
      .toLowerCase()
      .includes(deferredSearch)
  })

  return (
    <LinkSenseManagementPage
      description={t('automations.signInDescription')}
      editor="automations"
      status={status}
      icon={ZapIcon}
      onConnect={onOpenSettings}
      onReload={load}
      filters={
        <>
          <div className="capabilities-toolbar">
            <div
              className="capabilities-filters"
              role="group"
              aria-label={t('automations.statusAria')}
            >
              {(
                [
                  ['all', t('common.all')],
                  ['active', t('common.active')],
                  ['paused', t('common.paused')],
                ] as const
              ).map(([value, label]) => (
                <IconButton bare
                  type="button"
                  key={value}
                  className={filter === value ? 'is-active' : ''}
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  {label}
                </IconButton>
              ))}
            </div>
            <ResourceSearch
              value={search}
              onChange={setSearch}
              placeholder={t('automations.searchPlaceholder')}
              label={t('automations.searchAria')}
            />
          </div>
        </>
      }
    >
      <section className="capabilities-list" aria-busy={loading}>
        {error && (
          <div className="settings-inline-error" role="alert">
            {error}
          </div>
        )}
        {loading && automations.length === 0 && (
          <ResourceState loading>{t('automations.loading')}</ResourceState>
        )}
        {!loading && !error && visible.length === 0 && (
          <ResourceState filtered={Boolean(deferredSearch || filter !== 'all')}>
            {deferredSearch
              ? t('automations.noMatches')
              : automations.length === 0
                ? t('automations.empty')
                : t('automations.filterEmpty')}
          </ResourceState>
        )}
        {visible.map((automation) => (
          <article className="resource-row" key={automation.id} aria-label={automation.title}>
            <ResourceSummary
              title={automation.title}
              icon={ZapIcon}
              badges={
                <span className={`resource-status status-${automation.status}`}>
                  {automation.status === 'active'
                    ? t('common.active')
                    : t('common.paused')}
                </span>
              }
            >
              <span>{automation.conversation.title}</span>
              <span className="resource-meta">
                {formatAutomationSchedule(automation.schedule, t)} ·{' '}
                {automation.schedule.time_zone} ·{' '}
                {automation.next_run_at
                  ? t('common.nextRun', {
                      date: formatDateTime(
                        automation.next_run_at,
                        automation.schedule.time_zone,
                        i18n.language,
                      ),
                    })
                  : t('common.noNextRun')}
                {automation.expires_on
                  ? ` · ${t('common.expires', {
                      date: automation.expires_on,
                    })}`
                  : ''}
                {automation.last_run_at
                  ? ` · ${t('common.lastRun', {
                      date: formatDateTime(
                        automation.last_run_at,
                        automation.schedule.time_zone,
                        i18n.language,
                      ),
                      status: t(
                        `automations.runStatus.${
                          automation.last_run_status ?? 'unknown'
                        }`,
                      ),
                    })}`
                  : ''}
                {automation.last_error_code
                  ? ` · ${automation.last_error_code}`
                  : ''}
              </span>
            </ResourceSummary>
            {confirming === automation.id ? (
              <div className="resource-actions">
                <Button bare
                  type="button"
                  className="settings-action capability-danger"
                  disabled={busy === automation.id}
                  onClick={() => void remove(automation)}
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
                {onOpenCloudTask && status?.bootstrap?.desktopCloudTasks && (
                  <Button bare
                    type="button"
                    className="settings-action"
                    disabled={loading || busy === automation.id}
                    onClick={() => onOpenCloudTask(automation.conversation.id)}
                  >
                    {t('resourceActions.runTask')}
                  </Button>
                )}
                <Button bare
                  type="button"
                  className="settings-action"
                  disabled={busy === automation.id}
                  onClick={() => void runNow(automation)}
                >
                  {t('common.runNow')}
                </Button>
                <Button bare
                  type="button"
                  className="settings-action"
                  disabled={busy === automation.id}
                  onClick={() => void toggle(automation)}
                >
                  {automation.status === 'active'
                    ? t('common.pause')
                    : t('common.resume')}
                </Button>
                <Button bare
                  type="button"
                  className="settings-action capability-danger"
                  disabled={busy === automation.id}
                  onClick={() => setConfirming(automation.id)}
                >
                  {t('common.delete')}
                </Button>
              </div>
            )}
          </article>
        ))}
      </section>
    </LinkSenseManagementPage>
  )
}
