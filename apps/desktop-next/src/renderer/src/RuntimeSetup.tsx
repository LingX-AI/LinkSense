import { useId, useLayoutEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Download, ExternalLink, MonitorCheck, RefreshCw } from 'lucide-react'
import { localRuntimeCdn, localRuntimeVersions, type RuntimeFailure } from '../../shared/local-agents'
import type { Agent } from '../../shared/protocol'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Progress, ProgressIndicator, ProgressTrack } from '@/components/ui/progress'
import { Button } from '@/components/ui/button'

interface Props {
  agent: Agent
  onClose: () => void
  onGuide: () => void
  onReady: (rescan: boolean) => Promise<boolean>
}

export function RuntimeSetup({ agent, onClose, onGuide, onReady }: Props) {
  const { t, i18n } = useTranslation()
  const title = useId()
  const [percent, setPercent] = useState<number | null>(null)
  const [failure, setFailure] = useState<Exclude<RuntimeFailure, 'cancelled'> | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const { id, runtime, available } = agent
  const bytes = runtime?.downloadBytes
  const canDownload = !available && !!bytes
  const busy = percent !== null
  const source = id === 'claude' ? 'downloads.claude.ai' : 'GitHub · npm'
  const size = new Intl.NumberFormat(i18n.language, {
    style: 'unit', unit: 'megabyte', maximumFractionDigits: 1,
  }).format((bytes ?? 0) / 1_000_000)
  useLayoutEffect(() => {
    const unsubscribe = window.linksense.onRuntimeProgress(event => {
      if (event.agent === id) setPercent(Math.floor(100 * event.received / event.total))
    })
    return unsubscribe
  }, [id])

  async function proceed() {
    if (busy) return
    setFailure(null)
    setPercent(0)
    try {
      if (canDownload) {
        const result = await window.linksense.installLocalRuntime(id)
        if (!result.ok) {
          if (result.reason === 'cancelled') onClose()
          else setFailure(result.reason)
          return
        }
      }
      if (!await onReady(!canDownload)) setFailure('unsupported')
    } catch {
      setFailure('storage')
    } finally {
      setPercent(null)
      setCancelling(false)
    }
  }

  function cancel() {
    if (!busy) return onClose()
    if (cancelling || !canDownload) return
    setCancelling(true)
    void window.linksense.cancelLocalRuntime(id).catch(() => setCancelling(false))
  }

  return (
    <Dialog open onOpenChange={next => { if (!next) cancel() }}>
      <DialogContent
        bare
        showCloseButton={false}
        aria-labelledby={title}
        overlayClassName="bg-[rgb(12_26_55_/_22%)]"
        className="runtime-setup z-50 fixed inset-0 m-auto"
      >
      <header>
        {available ? <MonitorCheck /> : canDownload ? <Download /> : <RefreshCw />}
        <h2 id={title}>{agent.name}</h2>
        <span>{available ? runtime?.version : localRuntimeVersions[id]}</span>
      </header>
      {runtime?.source === 'incompatible' && <p className="runtime-notice">
        {t('runtimeSetup.incompatible')} {runtime.version}
      </p>}
      <p>{runtime?.source === 'missing-bash' ? t('runtimeSetup.gitBash') : available ? t('runtimeSetup.reuse') : canDownload ? t('runtimeSetup.private') :
        t('settings.localProviders.install', { name: agent.name })}</p>
      {canDownload && <>
        <div className="runtime-meta">
          <bdi>{localRuntimeCdn && 'LinkSense CDN · '}{source}</bdi>
          <span role="status">{busy ? percent === 100 ? t('runtimeSetup.verifying') : percent + '%' : size}</span>
        </div>
        {busy && <Progress aria-labelledby={title} value={percent} max={100} className="w-full"><ProgressTrack><ProgressIndicator /></ProgressTrack></Progress>}
      </>}
      {failure && <p role="alert">{t(`runtimeSetup.${failure}`)}</p>}
      <footer>
        {!busy && <Button bare type="button" className="runtime-link" onClick={onGuide}>
          {t('settings.localProviders.setupGuide')} <ExternalLink size={12} aria-hidden="true" />
        </Button>}
        <Button bare type="button" className="settings-action" disabled={busy && (!canDownload || cancelling)}
          onClick={cancel}>{t('common.cancel')}</Button>
        {!busy && runtime?.source !== 'missing-bash' && <Button bare type="button" className="settings-action settings-primary" onClick={() => void proceed()}>
          {t(available ? 'common.enable' : canDownload ? 'runtimeSetup.download' : 'settings.localProviders.rescan')}
        </Button>}
      </footer>
      </DialogContent>
    </Dialog>
  )
}
