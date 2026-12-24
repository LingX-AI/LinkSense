import { ChevronRightIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  notificationKinds,
  type NotificationKind,
  type NotificationPreferences,
} from '../../shared/notification-preferences'
import { LanguageSetting } from './LanguageSetting'
import { SettingsSection, SettingsSelect } from './SettingsSection'
import type { RunningMessageAction } from '../../shared/linksense'
import { runningMessageActions } from './useComposer'

export function GeneralSettings({ signedIn, onOpen, runningMessageAction, onRunningMessageActionChange,
  nextStepSuggestionsEnabled, onNextStepSuggestionsChange }: {
  signedIn: boolean
  onOpen(): void
  runningMessageAction: RunningMessageAction
  onRunningMessageActionChange: (action: RunningMessageAction) => Promise<void>
  nextStepSuggestionsEnabled: boolean
  onNextStepSuggestionsChange: (enabled: boolean) => void
}) {
  const { t } = useTranslation()
  const [notifications, setNotifications] = useState<NotificationPreferences | null>(null)
  const [saving, setSaving] = useState<NotificationKind | null>(null)
  const [error, setError] = useState(false)
  const [trayEnabled, setTrayEnabled] = useState<boolean | null>(null)
  const [traySaving, setTraySaving] = useState(false)
  const [trayError, setTrayError] = useState(false)
  const [savingAction, setSavingAction] = useState<RunningMessageAction | null>(null)
  const [actionError, setActionError] = useState(false)

  useEffect(() => {
    let active = true
    void window.linksense.notificationPreferences().then(
      next => { if (active) setNotifications(next) },
      () => { if (active) setError(true) },
    )
    void window.linksense.trayEnabled().then(
      next => { if (active) setTrayEnabled(next) },
      () => { if (active) setTrayError(true) },
    )
    return () => { active = false }
  }, [])

  const changeTray = async () => {
    if (trayEnabled === null || traySaving) return
    setTraySaving(true)
    setTrayError(false)
    try {
      setTrayEnabled(await window.linksense.setTrayEnabled(!trayEnabled))
    } catch {
      setTrayError(true)
    } finally {
      setTraySaving(false)
    }
  }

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

  const changeAction = async (action: RunningMessageAction) => {
    if (savingAction || action === runningMessageAction) return
    setSavingAction(action)
    setActionError(false)
    try {
      await onRunningMessageActionChange(action)
    } catch {
      setActionError(true)
    } finally {
      setSavingAction(null)
    }
  }

  return (
    <>
      <SettingsSection
        id="settings-language-heading"
        title={t('appearance.language')}
        description={t('appearance.languageDescription')}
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
        id="settings-message-delivery-heading"
        title={t('app.chat')}
      >
        <div className="settings-card">
          <div className="settings-row">
            <div className="settings-copy">
              <strong id="settings-next-step-suggestions">{t('nextStepSuggestions.title')}</strong>
              <span id="settings-next-step-suggestions-description">{t('nextStepSuggestions.description')}</span>
            </div>
            <button
              type="button"
              role="switch"
              className="settings-switch"
              aria-checked={nextStepSuggestionsEnabled}
              aria-labelledby="settings-next-step-suggestions"
              aria-describedby="settings-next-step-suggestions-description"
              onClick={() => onNextStepSuggestionsChange(!nextStepSuggestionsEnabled)}
            ><span className="settings-switch-knob" /></button>
          </div>
          <div className="settings-row">
            <div className="settings-copy">
              <label htmlFor="settings-running-message-action"><strong>{t('runningMessages.preference')}</strong></label>
              <span id="settings-running-message-description">{t('runningMessages.preferenceDescription')}</span>
            </div>
            <SettingsSelect
              id="settings-running-message-action"
              aria-describedby="settings-running-message-description"
              aria-busy={savingAction !== null}
              disabled={savingAction !== null}
              value={savingAction ?? runningMessageAction}
              onChange={event => {
                const value = event.currentTarget.value
                if (value === 'queue' || value === 'steer') void changeAction(value)
              }}
            >
              {runningMessageActions.map(action => <option key={action} value={action}>{t(`runningMessages.${action}`)}</option>)}
            </SettingsSelect>
          </div>
          {actionError && <div className="settings-inline-error" role="alert">{t('runningMessages.preferenceFailed')}</div>}
        </div>
      </SettingsSection>
      <SettingsSection
        id="settings-menu-bar-heading"
        title={t('settings.menuBar.title')}
        description={t('settings.menuBar.description')}
      >
        <div className="settings-card">
          <div className="settings-row">
            <div className="settings-copy">
              <strong id="settings-menu-bar-icon">{t('settings.menuBar.showIcon')}</strong>
            </div>
            <button
              type="button"
              role="switch"
              className="settings-switch"
              aria-checked={trayEnabled === true}
              aria-labelledby="settings-menu-bar-icon"
              aria-busy={traySaving}
              disabled={trayEnabled === null || traySaving}
              onClick={() => void changeTray()}
            ><span className="settings-switch-knob" /></button>
          </div>
          {trayError && <div className="settings-inline-error" role="alert">{t('settings.menuBar.error')}</div>}
        </div>
      </SettingsSection>
      <SettingsSection
        id="settings-notification-heading"
        title={t('settings.notifications.title')}
        description={t('settings.notifications.description')}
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
