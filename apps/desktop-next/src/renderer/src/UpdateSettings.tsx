import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { UpdateCheckResult } from '../../shared/model-providers'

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
    try {
      setStatus(await window.linksense.checkForUpdate())
    } finally {
      setBusy(false)
    }
  }
  const statusText = (status: UpdateCheckResult | null) => {
    if (!status) return t('settings.updates.idle')
    if (status.error) {
      return t('settings.updates.checkFailed', { error: status.error })
    }
    if (status.available) {
      return t('settings.updates.available', {
        version: status.latestVersion,
      })
    }
    return t('settings.updates.upToDate')
  }

  return (
    <section className="settings-section" aria-labelledby="settings-updates-heading">
      <h2 id="settings-updates-heading">{t('settings.updates.heading')}</h2>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-copy">
            <strong>
              {t('settings.updates.title', { version: version || '' })}
            </strong>
            <span>{statusText(status)}</span>
          </div>
          <div className="model-provider-actions">
            {status?.available && status.releaseUrl && (
              <button
                type="button"
                className="settings-action"
                onClick={() => void window.linksense.openExternal(status.releaseUrl!)}
              >
                {t('settings.updates.download')}
              </button>
            )}
            <button
              type="button"
              className="settings-action"
              disabled={busy}
              onClick={() => void check()}
            >
              {busy
                ? t('settings.updates.checking')
                : t('settings.updates.checkForUpdates')}
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}
