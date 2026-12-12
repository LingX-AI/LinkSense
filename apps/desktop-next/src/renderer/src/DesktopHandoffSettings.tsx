import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DesktopHandoffState } from '../../shared/linksense'

export function DesktopHandoffSettings({ signedIn }: { signedIn: boolean }) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<DesktopHandoffState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)

  useEffect(() => {
    let active = true
    let received = false
    const unsubscribe = window.linksense.onDesktopHandoffStatus(next => {
      received = true
      if (active) setStatus(next)
    })
    void window.linksense.desktopHandoffStatus().then(next => {
      if (active && !received) setStatus(next)
    }).catch(() => {
      if (active && !received) setError(true)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const toggle = async () => {
    if (!signedIn || !status || busy) return
    setBusy(true)
    setError(false)
    try {
      setStatus(await window.linksense.setDesktopHandoffEnabled(!status.enabled))
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-section" aria-labelledby="settings-handoff-heading">
      <h2 id="settings-handoff-heading">{t('settings.handoff.heading')}</h2>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-copy">
            <strong>{t('settings.handoff.label')}</strong>
            <span>{t('settings.handoff.description')}</span>
            <span role="status">
              {!signedIn ? t('settings.handoff.signIn')
                : status?.enabled
                  ? t(status.connected ? 'settings.handoff.connected' : 'settings.handoff.disconnected',
                      { name: status.deviceName })
                  : undefined}
            </span>
            {status?.enabled && <span>{t('settings.handoff.revocation')}</span>}
          </div>
          <button
            type="button"
            className="settings-action"
            disabled={!signedIn || !status || busy}
            aria-busy={busy}
            onClick={() => void toggle()}
          >
            {t(status?.enabled ? 'settings.handoff.disable' : 'settings.handoff.enable')}
          </button>
        </div>
        {error && <div className="settings-inline-error" role="alert">{t('settings.handoff.error')}</div>}
      </div>
    </section>
  )
}
