import { BellIcon, ChevronRightIcon, LanguagesIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  notificationKinds,
  type NotificationKind,
  type NotificationPreferences,
} from '../../shared/notification-preferences'
import { LanguageSetting } from './LanguageSetting'
import { SettingsSection } from './SettingsSection'

export function GeneralSettings({ signedIn, onOpen }: { signedIn: boolean; onOpen(): void }) {
  const { t } = useTranslation()
  const [notifications, setNotifications] = useState<NotificationPreferences | null>(null)
  const [saving, setSaving] = useState<NotificationKind | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    let active = true
    void window.linksense.notificationPreferences().then(
      next => { if (active) setNotifications(next) },
      () => { if (active) setError(true) },
    )
    return () => { active = false }
  }, [])

  const change = async (kind: NotificationKind) => {
    if (!notifications || saving) return
    setSaving(kind)
    setError(false)
    try {
      setNotifications(await window.linksense.setNotificationPreference(kind, !notifications[kind]))
    } catch {
      setError(true)
    } finally {
      setSaving(null)
    }
  }

  return (
    <>
      <SettingsSection
        id="settings-language-heading"
        title={t('appearance.language')}
        description={t('appearance.languageDescription')}
        icon={LanguagesIcon}
      >
        <div className="settings-card">
          <div className="settings-row">
            <LanguageSetting />
          </div>
          {signedIn && (
            <div className="settings-row">
              <div className="settings-copy">
                <strong>{t('settings.webGeneral')}</strong>
                <span>{t('settings.webPreferences')}</span>
              </div>
              <button type="button" className="settings-action" onClick={onOpen}>
                {t('settings.editor.open')}
                <ChevronRightIcon size={15} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </SettingsSection>
      <SettingsSection
        id="settings-notification-heading"
        title={t('settings.notifications.title')}
        description={t('settings.notifications.description')}
        icon={BellIcon}
      >
        <div className="settings-card">
          {notificationKinds.map(kind => (
            <div className="settings-row" key={kind}>
              <div className="settings-copy">
                <strong id={`settings-notification-${kind}`}>{t(`settings.notifications.${kind}`)}</strong>
              </div>
              <button
                type="button"
                role="switch"
                className="settings-switch"
                aria-checked={notifications?.[kind] === true}
                aria-labelledby={`settings-notification-${kind}`}
                aria-busy={saving === kind}
                disabled={!notifications || saving !== null}
                onClick={() => void change(kind)}
              ><span className="settings-switch-knob" /></button>
            </div>
          ))}
          {error && <div className="settings-inline-error" role="alert">{t('settings.notifications.error')}</div>}
        </div>
      </SettingsSection>
    </>
  )
}
