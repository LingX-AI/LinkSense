import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DesktopHandoffState } from '../../shared/linksense'
import { SettingsSection } from './SettingsSection'
import { Button } from '@/components/ui/button'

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
    <SettingsSection
      id="settings-handoff-heading"
      title={t('settings.handoff.heading')}
      description={t('settings.handoff.description')}
    >
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-copy">
            <strong>{t('settings.handoff.label')}</strong>
            {(!signedIn || status?.enabled) && <span role="status">
              {!signedIn ? t('settings.handoff.signIn')
                : status?.enabled
                  ? t(status.connected ? 'settings.handoff.connected' : 'settings.handoff.disconnected',
                      { name: status.deviceName })
                  : undefined}
            </span>}
            {status?.enabled && <span>{t('settings.handoff.revocation')}</span>}
            {signedIn && status?.reauthorizationRequired && (
              <span role="status">{t('settings.handoff.reauthorize')}</span>
            )}
          </div>
          <Button bare
            type="button"
            className={status?.enabled ? 'settings-action' : 'settings-action settings-primary'}
            disabled={!signedIn || !status || busy}
            aria-busy={busy}
            onClick={() => void toggle()}
          >
            {t(status?.enabled ? 'settings.handoff.disable' : 'settings.handoff.enable')}
          </Button>
        </div>
        {error && <div className="settings-inline-error" role="alert">{t('settings.handoff.error')}</div>}
      </div>
    </SettingsSection>
  )
}
