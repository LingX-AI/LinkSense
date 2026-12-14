import { CheckIcon, MonitorCogIcon, RefreshCwIcon, ShieldCheckIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ComputerPermissionTarget } from '../../shared/computer-permissions'
import { SettingsSection } from './SettingsSection'
import { type ComputerAccess, useComputerAccess } from './useComputerAccess'

function GuideAction({ access, permission }: { access: ComputerAccess; permission: ComputerPermissionTarget }) {
  const { t } = useTranslation()
  const active = access.guiding === permission
  const label = t(active ? 'settings.computer.stopGuide' : 'settings.computer.grant')
  return (
    <button type="button" className="settings-action computer-guide-action"
      aria-label={`${t(`settings.computer.${permission}`)} · ${label}`}
      disabled={!active && (access.checking || !!access.guiding)}
      onClick={() => active ? access.stop() : void access.guide(permission)}>
      {label}
    </button>
  )
}

function Recheck({ access }: { access: ComputerAccess }) {
  const { t } = useTranslation()
  const label = t('settings.computer.recheck')
  return (
    <button type="button" className="icon-btn settings-refresh" disabled={access.checking}
      onClick={access.recheck} aria-label={label} title={label}>
      <RefreshCwIcon size={14} aria-hidden="true" />
    </button>
  )
}

export function ComputerAccessSettings() {
  const { t } = useTranslation()
  const access = useComputerAccess('settings')
  const { status, message, guiding, error } = access
  return (
    <SettingsSection id="settings-computer-heading" icon={MonitorCogIcon}
      title={t('settings.computer.heading')} description={t('settings.computer.description')}>
      <div className="settings-card computer-permissions" aria-busy={access.checking}>
        {message || !status ? (
          <div className="settings-row">
            <div className="settings-copy" role="status"><span>{message && t(`settings.computer.${message}`)}</span></div>
            {message !== 'nonMac' && <Recheck access={access} />}
          </div>
        ) : (
          <>
            {(['accessibility', 'screenRecording', 'automation'] as const).map(permission => {
              const state = status.permissions[permission]
              const granted = state === 'granted'
              const active = guiding === permission
              return (
                <div className="settings-row" key={permission} data-permission={permission}>
                  <div className="settings-copy">
                    <strong>{t(`settings.computer.${permission}`)}</strong>
                    <span>{t(`settings.computer.${permission}Description`)}</span>
                    {state === 'unknown' && permission !== 'automation' && !active && (
                      <span>{t('settings.computer.checkFailed')}</span>
                    )}
                    {active && <span className="computer-guidance" role="status">{t('settings.computer.guidance')}</span>}
                  </div>
                  {granted && !active ? (
                    <span className="computer-granted" role="status">
                      <CheckIcon size={14} aria-hidden="true" />{t('settings.computer.granted')}
                    </span>
                  ) : permission === 'automation' ? (
                    <span className="computer-optional">{t('settings.computer.optional')}</span>
                  ) : (
                    <GuideAction access={access} permission={permission} />
                  )}
                </div>
              )
            })}
            <div className="settings-row computer-identity">
              <span>{t('settings.computer.permissionIdentity')} <code>{status.bundleIdentifier}</code></span>
              {status.version && <span>agent-desktop {status.version}</span>}
              <Recheck access={access} />
            </div>
          </>
        )}
      </div>
      {error && <div className="settings-inline-error" role="alert">{t(`settings.computer.${error}`)}</div>}
    </SettingsSection>
  )
}

export function ComputerApprovalAccess({ permission, access }: {
  permission: ComputerPermissionTarget
  access: ComputerAccess
}) {
  const { t } = useTranslation()
  const name = t(`settings.computer.${permission}`)
  const { status, guiding, message, error } = access
  const granted = !message && status?.permissions[permission] === 'granted' && !guiding
  if (granted && !access.needed) return null
  return (
    <div className="approval-access">
      <ShieldCheckIcon size={15} aria-hidden="true" />
      <div role="status">
        {message ? t(`settings.computer.${message}`) : granted ? (
          <>
            <strong>{t('settings.computer.taskGranted', { permission: name })}</strong>
            <span>{t('settings.computer.review')}</span>
          </>
        ) : (
          <>
            <strong>{t('settings.computer.taskNeeds', { permission: name })}</strong>
            {guiding && <span>{t('settings.computer.guidance')}</span>}
            {error && <span role="alert">{t(`settings.computer.${error}`)}</span>}
          </>
        )}
      </div>
      {!message && !granted && <GuideAction access={access} permission={permission} />}
      {message !== 'nonMac' && !granted && <Recheck access={access} />}
    </div>
  )
}
