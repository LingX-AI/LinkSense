import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Download, ExternalLink, MonitorCheck, RefreshCw } from 'lucide-react'
import { localRuntimeCdn, localRuntimeVersions, type RuntimeFailure } from '../../shared/local-agents'
import type { Agent } from '../../shared/protocol'

interface Props {
  agent: Agent
  onClose: () => void
  onGuide: () => void
  onReady: (rescan: boolean) => Promise<boolean>
}

export function RuntimeSetup({ agent, onClose, onGuide, onReady }: Props) {
  const { t, i18n } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const [percent, setPercent] = useState<number | null>(null)
  const [failure, setFailure] = useState<Exclude<RuntimeFailure, 'cancelled'> | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const { id, runtime, available } = agent
  const bytes = runtime?.downloadBytes
  const canDownload = !available && !!bytes
  const busy = percent !== null
  const source = id === 'claude' ? 'downloads.claude.ai' : id === 'codex' ? 'GitHub · npm' : 'GitHub'
  const size = new Intl.NumberFormat(i18n.language, {
    style: 'unit', unit: 'megabyte', maximumFractionDigits: 1,
  }).format((bytes ?? 0) / 1_000_000)
  useLayoutEffect(() => {
    const el = dialog.current
    el?.showModal()
    const unsubscribe = window.linksense.onRuntimeProgress(event => {
      if (event.agent === id) setPercent(Math.floor(100 * event.received / event.total))
    })
    return () => { unsubscribe(); el?.close() }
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
    <dialog ref={dialog} className="runtime-setup" aria-labelledby={title}
      onCancel={event => { event.preventDefault(); cancel() }}>
      <header>
        {available ? <MonitorCheck /> : canDownload ? <Download /> : <RefreshCw />}
        <h2 id={title}>{agent.name}</h2>
        <span>{available ? runtime?.version : localRuntimeVersions[id]}</span>
      </header>
      {runtime?.source === 'incompatible' && <p className="runtime-notice">
        {t('runtimeSetup.incompatible')} {runtime.version}
      </p>}
      <p>{available ? t('runtimeSetup.reuse') : canDownload ? t('runtimeSetup.private') :
        id === 'dsh' ? t('runtimeSetup.dsh') : t('settings.localProviders.install', { name: agent.name })}</p>
      {id === 'pi' && <p>{t('models.piAccount')}</p>}
      {canDownload && <>
        <div className="runtime-meta">
          <bdi>{localRuntimeCdn && 'LinkSense CDN · '}{source}</bdi>
          <span role="status">{busy ? percent === 100 ? t('runtimeSetup.verifying') : percent + '%' : size}</span>
        </div>
        {busy && <progress aria-labelledby={title} value={percent} max={100} />}
      </>}
      {failure && <p role="alert">{t(`runtimeSetup.${failure}`)}</p>}
      <footer>
        {!busy && <button type="button" className="runtime-link" onClick={onGuide}>
          {t('settings.localProviders.setupGuide')} <ExternalLink size={12} aria-hidden="true" />
        </button>}
        <button type="button" className="settings-action" disabled={busy && (!canDownload || cancelling)}
          onClick={cancel}>{t('common.cancel')}</button>
        {!busy && <button type="button" className="settings-action settings-primary" onClick={() => void proceed()}>
          {t(available ? 'common.enable' : canDownload ? 'runtimeSetup.download' : 'settings.localProviders.rescan')}
        </button>}
      </footer>
    </dialog>
  )
}
