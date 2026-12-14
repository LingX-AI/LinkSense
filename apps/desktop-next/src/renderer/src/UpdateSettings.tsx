import { ExternalLinkIcon, RefreshCwIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { UpdateCheckResult } from '../../shared/model-providers'
import brandIcon from '../../main/assets/linksense.png?url'
import { SettingsSection } from './SettingsSection'

export function UpdateSettings() {
  const { t } = useTranslation()
  const [version, setVersion] = useState('')
  const [status, setStatus] = useState<UpdateCheckResult | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void window.linksense
      .appVersion()
      .then(setVersion)
      .catch(() => undefined)
  }, [])

  const check = async () => {
    setBusy(true)
    setStatus(null)
    try {
      setStatus(await window.linksense.checkForUpdate())
    } catch {
      setStatus({ currentVersion: version, latestVersion: null, available: false, releaseUrl: null, error: 'UPDATE_CHECK_FAILED' })
    } finally {
      setBusy(false)
    }
  }
  const statusText = (status: UpdateCheckResult | null) => {
    if (!status) return t('settings.updates.idle')
    if (status.error) return t('settings.updates.checkFailed')
    if (!status.latestVersion) return t('settings.updates.noRelease')
    if (status.available) {
      return t('settings.updates.available', {
        version: status.latestVersion,
      })
    }
    return t('settings.updates.upToDate')
  }

  return (
    <SettingsSection id="settings-updates-heading" title={t('settings.updates.heading')} icon={RefreshCwIcon}>
      <div className="settings-card">
        <div className="settings-row settings-update-row">
          <div className="settings-app-info">
            <img src={brandIcon} alt="" width={40} height={40} />
            <div className="settings-copy">
              <strong>{t('settings.updates.title', { version })}</strong>
              <span role="status">{busy ? t('settings.updates.checking') : statusText(status)}</span>
            </div>
          </div>
          <div className="settings-actions">
            {status?.available && status.releaseUrl && (
              <button
                type="button"
                className="settings-action settings-primary"
                onClick={() => void window.linksense.openExternal(status.releaseUrl!)}
              >
                <ExternalLinkIcon size={15} aria-hidden="true" />
                {t('settings.updates.download')}
              </button>
            )}
            <button
              type="button"
              className="settings-action"
              disabled={busy}
              aria-busy={busy}
              onClick={() => void check()}
            >
              {busy && <span className="settings-action-spinner" aria-hidden="true" />}
              {busy
                ? t('settings.updates.checking')
                : t('settings.updates.checkForUpdates')}
            </button>
          </div>
        </div>
        {__OPPO_SANS_LICENSE__ && (
          <div className="settings-row">
            <details className="settings-copy settings-font-notice">
              <summary><strong>{t('settings.updates.fontNotice')}</strong></summary>
              <div lang="en">{__OPPO_SANS_LICENSE__}</div>
            </details>
          </div>
        )}
      </div>
    </SettingsSection>
  )
}
