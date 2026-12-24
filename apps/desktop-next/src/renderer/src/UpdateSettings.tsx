import { DownloadIcon, ExternalLinkIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  UpdateCheckResult,
  UpdateDownloadErrorCode,
  UpdateDownloadProgress,
} from '../../shared/model-providers'
import brandIcon from '../../main/assets/linksense.png?url'
import { SettingsSection } from './SettingsSection'
import { Button } from '@/components/ui/button'

type DownloadPhase = 'idle' | 'downloading' | 'done'

const downloadErrorKeys: Record<UpdateDownloadErrorCode, string> = {
  UPDATE_CHECK_FAILED: 'settings.updates.checkFailed',
  UPDATE_NOT_AVAILABLE: 'settings.updates.downloadUnavailable',
  UPDATE_DOWNLOAD_FAILED: 'settings.updates.downloadFailed',
  UPDATE_CHECKSUM_MISMATCH: 'settings.updates.verifyFailed',
  UPDATE_VERIFY_FAILED: 'settings.updates.verifyFailed',
  UPDATE_OPEN_FAILED: 'settings.updates.openFailed',
}

export function UpdateSettings() {
  const { t } = useTranslation()
  const [version, setVersion] = useState('')
  const [status, setStatus] = useState<UpdateCheckResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [downloadPhase, setDownloadPhase] = useState<DownloadPhase>('idle')
  const [downloadError, setDownloadError] = useState<UpdateDownloadErrorCode | null>(null)
  const [progress, setProgress] = useState<UpdateDownloadProgress | null>(null)

  useEffect(() => {
    void window.linksense
      .appVersion()
      .then(setVersion)
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    if (typeof window.linksense.onUpdateDownloadProgress !== 'function') return
    return window.linksense.onUpdateDownloadProgress(setProgress)
  }, [])

  const check = async () => {
    setBusy(true)
    setStatus(null)
    setDownloadPhase('idle')
    setDownloadError(null)
    setProgress(null)
    try {
      setStatus(await window.linksense.checkForUpdate())
    } catch {
      setStatus({ currentVersion: version, latestVersion: null, available: false, releaseUrl: null, error: 'UPDATE_CHECK_FAILED' })
    } finally {
      setBusy(false)
    }
  }

  const download = async () => {
    if (!status?.available || !status.latestVersion || !status.asset) return
    setDownloadPhase('downloading')
    setDownloadError(null)
    setProgress(null)
    try {
      const result = await window.linksense.downloadUpdate(status.latestVersion)
      if (result.ok) {
        setDownloadPhase('done')
      } else {
        setDownloadError(result.error)
        setDownloadPhase('idle')
      }
    } catch {
      setDownloadError('UPDATE_DOWNLOAD_FAILED')
      setDownloadPhase('idle')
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

  const displayStatus = () => {
    if (busy) return t('settings.updates.checking')
    if (downloadPhase === 'downloading') {
      if (progress && progress.total > 0 && progress.received >= progress.total) {
        return t('settings.updates.verifying')
      }
      if (progress && progress.total > 0) {
        const percent = Math.min(100, Math.max(0, Math.floor((progress.received / progress.total) * 100)))
        return t('settings.updates.downloadingProgress', { percent })
      }
      return t('settings.updates.downloading')
    }
    if (downloadError) return t(downloadErrorKeys[downloadError] ?? 'settings.updates.downloadFailed')
    if (downloadPhase === 'done') return t('settings.updates.downloaded')
    return statusText(status)
  }

  const downloading = downloadPhase === 'downloading'
  const downloadDisabled = busy || downloading || !status?.asset

  return (
    <SettingsSection id="settings-updates-heading" title={t('settings.updates.heading')}>
      <div className="settings-card">
        <div className="settings-row settings-update-row">
          <div className="settings-app-info">
            <img src={brandIcon} alt="" width={40} height={40} />
            <div className="settings-copy">
              <strong>{t('settings.updates.title', { version })}</strong>
              <span role="status" aria-live="polite">{displayStatus()}</span>
            </div>
          </div>
          <div className="settings-actions">
            {status?.available && status.asset && (
              <Button bare
                type="button"
                className="settings-action settings-primary"
                disabled={downloadDisabled}
                aria-busy={downloading}
                onClick={() => void download()}
              >
                {downloading ? (
                  <span className="settings-action-spinner" aria-hidden="true" />
                ) : (
                  <DownloadIcon size={15} aria-hidden="true" />
                )}
                {downloadPhase === 'done'
                  ? t('settings.updates.openDownloaded')
                  : t('settings.updates.downloadAndOpen')}
              </Button>
            )}
            {status?.available && status.releaseUrl && (
              <Button bare
                type="button"
                className={status.asset ? 'settings-action' : 'settings-action settings-primary'}
                onClick={() => void window.linksense.openExternal(status.releaseUrl!)}
              >
                <ExternalLinkIcon size={15} aria-hidden="true" />
                {t('settings.updates.download')}
              </Button>
            )}
            <Button bare
              type="button"
              className="settings-action"
              disabled={busy || downloading}
              aria-busy={busy}
              onClick={() => void check()}
            >
              {(busy || downloading) && <span className="settings-action-spinner" aria-hidden="true" />}
              {busy
                ? t('settings.updates.checking')
                : t('settings.updates.checkForUpdates')}
            </Button>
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