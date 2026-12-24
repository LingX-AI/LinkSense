import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { aiHarnessKindSchema } from '@linksense/shared'
import type { LinkSenseConnectionState, LinkSenseInstance } from '../../shared/protocol'
import { CircleCheckIcon, LogInIcon, LogOutIcon } from 'lucide-react'
import { SettingsSection } from './SettingsSection'
import { cloudAgentName } from './taskStart'
import { cleanSettingsUrl, instanceFailure, type DraftState } from './providerForm'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'

const ORIGIN_KEY = 'linksense.server.origin'

function readOrigin(): string {
  try {
    return cleanSettingsUrl(localStorage.getItem(ORIGIN_KEY) ?? '', 'server') ?? ''
  } catch {
    return ''
  }
}

interface Props {
  onDraftStateChange?: (state: DraftState) => void
  connection: LinkSenseConnectionState | null
  connectionError: string | null
  onConnectionChange: (state: LinkSenseConnectionState) => void
}

export function ConnectionSettings({ connection, connectionError, onConnectionChange, onDraftStateChange }: Props) {
  const { t } = useTranslation()
  const [savedOrigin, setSavedOrigin] = useState(readOrigin)
  const [editedOrigin, setEditedOrigin] = useState<string | null>(null)
  const initialOrigin = savedOrigin || connection?.origin || ''
  const serverOrigin = editedOrigin ?? initialOrigin
  const dirty = serverOrigin.trim() !== initialOrigin
  const input = useRef<HTMLInputElement>(null)
  const checkRequest = useRef(0)
  useLayoutEffect(() => { onDraftStateChange?.(dirty ? 'dirty' : 'clean') }, [dirty, onDraftStateChange])
  useLayoutEffect(() => () => onDraftStateChange?.('clean'), [onDraftStateChange])
  useLayoutEffect(() => () => { checkRequest.current++ }, [])
  const [instance, setInstance] = useState<LinkSenseInstance | null>(null)
  const [instanceError, setInstanceError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [authBusy, setAuthBusy] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)

  const connected = connection?.signedIn && (!instance || connection.origin === instance.origin)
    ? connection
    : null
  const switching = !!(connection?.signedIn && instance && connection.origin !== instance.origin)
  const user = connected?.user
  const bootstrap = connected?.bootstrap
  const accountError = authError ?? (connectionError ? t('providerForm.accountFailed') : null)

  const inspect = async () => {
    if (checking || authBusy) return
    const origin = cleanSettingsUrl(serverOrigin, 'server')
    if (!origin) {
      setInstanceError(t(serverOrigin.trim() ? 'providerForm.invalidOrigin' : 'settings.linksense.enterServerUrl'))
      input.current?.focus()
      return
    }
    const request = ++checkRequest.current
    setChecking(true)
    setInstanceError(null)
    setAuthError(null)
    try {
      const inspected = await window.linksense.inspectLinkSenseInstance(origin)
      if (checkRequest.current !== request) return
      setInstance(inspected)
      setSavedOrigin(inspected.origin)
      setEditedOrigin(null)
      try {
        localStorage.setItem(ORIGIN_KEY, inspected.origin)
      } catch {
        // The connection still works for this session.
      }
    } catch (error) {
      if (checkRequest.current !== request) return
      setInstance(null)
      const { key, version } = instanceFailure(error)
      setInstanceError(t(key, { version }))
      input.current?.focus()
    } finally {
      setChecking(false)
    }
  }

  const authenticate = async () => {
    if (authBusy || checking || (!user && !instance)) return
    setAuthBusy(true)
    setAuthError(null)
    try {
      if (user) {
        await window.linksense.linksenseLogout()
        onConnectionChange(await window.linksense.linksenseStatus())
      } else if (instance) {
        onConnectionChange(await window.linksense.linksenseLogin(instance.origin))
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      setAuthError(t(detail.includes('DESKTOP_LOGIN_CANCELLED') ? 'start.cancelled'
        : detail.includes('sign-in timed out') ? 'providerForm.loginTimeout'
        : user ? 'providerForm.logoutFailed' : 'providerForm.loginFailed'))
    } finally {
      setAuthBusy(false)
    }
  }

  return (
    <>
      <SettingsSection
        id="settings-server-heading"
        title={t('settings.linksense.serverInstance')}
        description={t('settings.linksense.serverDescription')}
      >
        <div className="settings-card">
          <form
            className="settings-fields"
            aria-labelledby="settings-server-heading"
            noValidate
            onSubmit={event => {
              event.preventDefault()
              void inspect()
            }}
          >
            <label className="settings-field-label" htmlFor="settings-server-origin">
              {t('settings.linksense.serverUrlAria')}
            </label>
            <div className="settings-url-control">
              <Input
                className="settings-text-input"
                id="settings-server-origin"
                ref={input}
                name="serverOrigin"
                required
                type="text"
                inputMode="url"
                autoComplete="url"
                spellCheck={false}
                placeholder={t('settings.linksense.serverUrlPlaceholder')}
                aria-invalid={Boolean(instanceError)}
                aria-describedby={instanceError ? 'settings-server-error' : 'settings-server-heading-description'}
                value={serverOrigin}
                readOnly={checking || authBusy}
                onBlur={() => {
                  if (editedOrigin === null) return
                  const normalized = cleanSettingsUrl(editedOrigin, 'server')
                  if (normalized) setEditedOrigin(normalized)
                }}
                onChange={event => {
                  setEditedOrigin(event.currentTarget.value)
                  setInstance(null)
                  setInstanceError(null)
                  setAuthError(null)
                }}
              />
              <Button bare
                type="submit"
                className="settings-action settings-primary"
                disabled={checking || authBusy}
                aria-busy={checking}
              >
                {checking && <span className="settings-action-spinner" aria-hidden="true" />}
                {t('settings.linksense.checkInstance')}
              </Button>
            </div>
            {instanceError && (
              <div className="settings-inline-error" id="settings-server-error" role="alert">
                {instanceError}
              </div>
            )}
          </form>

          {instance && (
            <dl className="linksense-instance settings-metadata" aria-live="polite">
              <div>
                <dt>{t('settings.linksense.instance')}</dt>
                <dd className="settings-verified"><CircleCheckIcon aria-hidden="true" size={16} />{instance.descriptor.display_name}</dd>
              </div>
              <div>
                <dt>{t('settings.linksense.origin')}</dt>
                <dd>{instance.origin}</dd>
              </div>
              <div>
                <dt>{t('settings.linksense.instanceId')}</dt>
                <dd><code>{instance.descriptor.instance_id}</code></dd>
              </div>
              <div>
                <dt>{t('settings.linksense.minimumDesktop')}</dt>
                <dd>{instance.descriptor.minimum_desktop_version}</dd>
              </div>
            </dl>
          )}
          {instance?.insecure && (
            <p className="linksense-warning" role="status">{t('settings.linksense.insecureWarning')}</p>
          )}
        </div>
      </SettingsSection>

      <SettingsSection
        id="settings-account-heading"
        title={t('settings.linksense.desktopSignIn')}
        description={t('settings.linksense.desktopSignInDescription')}
      >
        <div className="settings-card">
          {switching && (
            <p className="settings-row settings-switch-notice" role="status">
              {t('settings.switchServer', { from: connection?.origin, to: instance?.origin })}
            </p>
          )}
          <div className="settings-row settings-account">
            <div className="settings-copy">
              <strong>{user?.name ?? t('cloud.account.notConnected')}</strong>
              {user && <span>{user.email}</span>}
              {user && !instance && connected?.origin && <span>{connected.origin}</span>}
            </div>
            <Button bare
              type="button"
              className={user ? 'settings-action' : 'settings-action settings-primary'}
              aria-busy={authBusy}
              disabled={authBusy || checking || (!user && !instance)}
              onClick={() => void authenticate()}
            >
              {authBusy ? <span className="settings-action-spinner" aria-hidden="true" /> : user
                ? <LogOutIcon size={15} aria-hidden="true" />
                : <LogInIcon size={15} aria-hidden="true" />}
              {user
                ? t(authBusy ? 'settings.linksense.signingOut' : 'settings.linksense.signOut')
                : t(authBusy ? 'settings.linksense.waitingForBrowser' : 'settings.linksense.signIn')}
            </Button>
          </div>

          {bootstrap && (
            <>
              <dl className="linksense-instance settings-metadata">
                <div>
                  <dt>{t('settings.linksense.system')}</dt>
                  <dd>{bootstrap.systemName}</dd>
                </div>
                <div>
                  <dt>{t('settings.linksense.cloudTasks')}</dt>
                  <dd>{t(bootstrap.desktopCloudTasks ? 'settings.linksense.available' : 'settings.linksense.unavailable')}</dd>
                </div>
                <div>
                  <dt>{t('settings.linksense.aiHarness')}</dt>
                  <dd>{bootstrap.aiHarness && !bootstrap.selectionRequired
                    ? cloudAgentName[bootstrap.aiHarness] : t('settings.linksense.notSelected')}</dd>
                </div>
                {bootstrap.availableAiHarnesses.length > 0 && (
                  <div>
                    <dt>{t('settings.linksense.availableHarnesses')}</dt>
                    <dd>{bootstrap.availableAiHarnesses.map(id => {
                      const known = aiHarnessKindSchema.safeParse(id)
                      return known.success ? cloudAgentName[known.data] : id
                    }).join(', ')}</dd>
                  </div>
                )}
              </dl>
              {bootstrap.selectionRequired && (
                <p className="linksense-warning" role="status">{t('settings.linksense.selectionRequired')}</p>
              )}
            </>
          )}
          {accountError && <div className="settings-inline-error" role="alert">{accountError}</div>}
        </div>
      </SettingsSection>
    </>
  )
}
