import { AppWindowIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { LinkSenseApplication } from '../../shared/applications'
import { canOpenLinkSenseEditor, type LinkSenseConnectionState } from '../../shared/linksense'
import { launchApplication } from './applicationLaunch'
import { ResourceEditorContext, ResourceSummary } from './LinkSenseManagementPage'
import { Button } from '@/components/ui/button'

interface Props {
  applications: LinkSenseApplication[]
  accountScope: string
  status: LinkSenseConnectionState
  loading: boolean
  onOpenCloudTask?: (conversationId: string) => void
}

export function ApplicationList({ applications, accountScope, status, loading, onOpenCloudTask }: Props) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const active = useRef(false)
  const pending = useRef(false)
  const pendingForms = useRef(new Map<string, string>())
  const openResource = useContext(ResourceEditorContext)
  const cloudReady = status.bootstrap?.desktopCloudTasks && !status.bootstrap.selectionRequired
  const editorReady = openResource !== null && canOpenLinkSenseEditor(status.origin)

  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const open = async (app: LinkSenseApplication, trigger: HTMLButtonElement) => {
    if (pending.current) return
    pending.current = true
    setBusy(app.id)
    setError(null)
    let openingEditor = false
    try {
      await launchApplication(app, {
        accountScope, active: () => active.current, pendingForms: pendingForms.current,
        start: (scope, id) => window.linksense.linksenseStartApplication(scope, id),
        openTask: onOpenCloudTask,
        openEditor: async target => {
          openingEditor = true
          if (!openResource) throw new Error('EDITOR_UNAVAILABLE')
          await openResource(target, trigger)
        },
      })
    } catch (cause) {
      if (openingEditor && cause instanceof DOMException && cause.name === 'AbortError') return
      if (active.current) setError(t(openingEditor ? 'common.linkSenseEditorError' : 'resourceActions.startFailed'))
    } finally {
      pending.current = false
      if (active.current) setBusy(null)
    }
  }

  return (
    <>
      {error && <div className="settings-inline-error" role="alert">{error}</div>}
      {applications.map(app => {
        const start = app.state === 'ready'
        const useTask = start && app.kind === 'standard'
        const needsWeb = !useTask
        const action = useTask ? 'startTask' : start ? 'openForm' : app.state === 'publicKnowledge' ? 'viewLogs' : 'manage'
        const blocked = start && (!cloudReady || (useTask && !onOpenCloudTask))
        return (
          <article className="resource-row" key={app.id} aria-label={app.name}>
            <ResourceSummary
              title={app.name}
              icon={AppWindowIcon}
              badges={<Badge variant="secondary" className="h-auto min-h-[18px] rounded-md bg-[color-mix(in_srgb,var(--ls-muted)_9%,transparent)] px-1.5 py-0 text-xs font-normal leading-4 text-[var(--ls-muted)]">{t(`resourceActions.${app.kind}`)}</Badge>}
            >
              {app.description && <span>{app.description}</span>}
              <span className="resource-meta">
                {app.isOwner ? t('common.ownedByYou') : t('common.ownedBy', { name: app.ownerName })}
                {!start && app.state !== 'publicKnowledge' && ` · ${t(`resourceActions.${app.state}`)}`}
              </span>
              {needsWeb && !editorReady && <span>{t('resourceActions.secureOnly')}</span>}
              {blocked && <span>{t(status.bootstrap?.selectionRequired ? 'cloud.blocker.selectHarness' : 'cloud.blocker.disabled')}</span>}
            </ResourceSummary>
            <Button bare
              type="button"
              className="settings-action"
              disabled={loading || busy !== null || blocked || (needsWeb && !editorReady)}
              aria-busy={busy === app.id}
              onClick={event => void open(app, event.currentTarget)}
            >
              {busy === app.id ? t('resourceActions.opening') : t(`resourceActions.${action}`)}
            </Button>
          </article>
        )
      })}
    </>
  )
}
