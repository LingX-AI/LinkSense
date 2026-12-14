import { useEffect, useState } from 'react'
import { ShieldCheckIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { WindowsSandboxStatus } from '../../shared/protocol'
import { SettingsSection } from './SettingsSection'

type Status = WindowsSandboxStatus | 'checking' | 'settingUp'

export function WindowsSandboxSettings() {
  const { t } = useTranslation()
  const [status, setStatus] = useState<Status>('checking')
  useEffect(() => {
    let current = true
    void window.linksense.windowsSandboxStatus().then(
      value => { if (current) setStatus(value) },
      () => { if (current) setStatus('failed') },
    )
    return () => { current = false }
  }, [])

  const busy = status === 'checking' || status === 'settingUp'
  const setup = status === 'notConfigured' || status === 'updateRequired'
  async function checkOrSetup() {
    if (busy) return
    setStatus(setup ? 'settingUp' : 'checking')
    try {
      setStatus(await (setup ? window.linksense.setupWindowsSandbox() : window.linksense.windowsSandboxStatus()))
    } catch {
      setStatus('failed')
    }
  }

  return (
    <SettingsSection id="settings-windows-sandbox" icon={ShieldCheckIcon}
      title={t('settings.windowsSandbox.heading')} description={t('settings.windowsSandbox.description')}>
      <div className="settings-card windows-sandbox" aria-busy={busy} data-status={status}>
        <div className="settings-row">
          <div className="settings-copy" role="status">
            <strong>{t(`settings.windowsSandbox.${status}`)}</strong>
            {(setup || status === 'settingUp') && <span>{t('settings.windowsSandbox.consent')}</span>}
          </div>
          {!busy && (
            <button type="button" className="settings-action" onClick={checkOrSetup}>
              {t(setup ? 'settings.windowsSandbox.setup' : 'settings.computer.recheck')}
            </button>
          )}
        </div>
      </div>
    </SettingsSection>
  )
}
