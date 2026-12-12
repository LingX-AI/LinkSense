import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  Agent,
  AgentId,
  AgentStatus,
  CodexHostCapabilities,
  ComputerStatus,
  LinkSenseConnectionState,
  LinkSenseInstance,
  ThemePreference,
} from '../../shared/protocol'
import { ModelProviderSettings } from './ModelProviderSettings'
import { UpdateSettings } from './UpdateSettings'
import { DesktopHandoffSettings } from './DesktopHandoffSettings'
import { LanguageSetting } from './LanguageSetting'

interface Props {
  agents: Agent[]
  enabled: Record<AgentId, boolean>
  statusByAgent: Partial<Record<AgentId, AgentStatus | null>>
  scanning: boolean
  providerChangesLocked: boolean
  theme: ThemePreference
  onEnabledChange: (id: AgentId, enabled: boolean) => void
  onRescan: () => void
  onOpenSetup: (id: AgentId) => void
  onThemeChange: (theme: ThemePreference) => void
  projectPath: string | null
  category: SettingsCategory
  fallbackNavigation?: ReactNode
}

const categories = ['connection', 'models', 'appearance', 'device', 'updates'] as const
export type SettingsCategory = typeof categories[number]

export function SettingsNavigation({ category, onChange }: {
  category: SettingsCategory
  onChange(category: SettingsCategory): void
}) {
  const { t } = useTranslation()
  return (
    <nav className="settings-category-list" aria-label={t('nav.settings')}>
      {categories.map((entry) => (
        <button
          key={entry}
          className="nav-item"
          aria-pressed={category === entry}
          aria-controls={`settings-panel-${entry}`}
          type="button"
          onClick={() => onChange(entry)}
        >
          {t(`settings.categories.${entry}`)}
        </button>
      ))}
    </nav>
  )
}

const LINKSENSE_ORIGIN_KEY = 'linksense.server.origin'

function readLinkSenseOrigin(): string {
  try {
    return localStorage.getItem(LINKSENSE_ORIGIN_KEY) ?? ''
  } catch {
    return ''
  }
}

export function Settings({
  agents,
  enabled,
  statusByAgent,
  scanning,
  providerChangesLocked,
  theme,
  onEnabledChange,
  onRescan,
  onOpenSetup,
  onThemeChange,
  projectPath,
  category,
  fallbackNavigation,
}: Props) {
  const { t } = useTranslation()
  const providerDescription = (agent: Agent) =>
    agent.available
      ? t('settings.localProviders.uses', { name: agent.name })
      : t('settings.localProviders.install', { name: agent.name })
  const providerStatus = (
    agent: Agent,
    isEnabled: boolean,
    status: AgentStatus | null | undefined,
  ) => {
    if (!agent.available) return t('settings.localProviders.notInstalled')
    if (!isEnabled) return t('settings.localProviders.disabled')
    if (status?.state === 'starting') return t('settings.localProviders.starting')
    if (status?.state === 'exited') {
      return t('settings.localProviders.needsAttention')
    }
    if (status?.state === 'ready') return t('settings.localProviders.ready')
    return t('settings.localProviders.installed')
  }
  const [capabilities, setCapabilities] = useState<CodexHostCapabilities | null>(null)
  const [capabilityError, setCapabilityError] = useState<string | null>(null)
  const [loadingCapabilities, setLoadingCapabilities] = useState(false)
  const [changingCapability, setChangingCapability] = useState<string | null>(null)
  const [serverOrigin, setServerOrigin] = useState(readLinkSenseOrigin)
  const [instance, setInstance] = useState<LinkSenseInstance | null>(null)
  const [instanceError, setInstanceError] = useState<string | null>(null)
  const [inspectingInstance, setInspectingInstance] = useState(false)
  const [connection, setConnection] = useState<LinkSenseConnectionState | null>(null)
  const [authBusy, setAuthBusy] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)
  const [computer, setComputer] = useState<ComputerStatus | null>(null)
  const [computerError, setComputerError] = useState<string | null>(null)
  const [computerBusy, setComputerBusy] = useState<'request' | 'guide' | null>(null)

  useEffect(() => {
    let active = true
    void window.linksense
      .linksenseStatus()
      .then((state) => {
        if (active) setConnection(state)
      })
      .catch((error) => {
        if (active) setAuthError(error instanceof Error ? error.message : String(error))
      })
    const unsubscribe = window.linksense.onLinkSenseStatus((state) => {
      if (active) setConnection(state)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const refreshComputer = useCallback(async () => {
    setComputerError(null)
    try {
      setComputer(await window.linksense.computerStatus())
    } catch (error) {
      setComputerError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  useEffect(() => {
    if (category === 'device') void refreshComputer()
  }, [category, refreshComputer])

  const inspectInstance = useCallback(async () => {
    const origin = serverOrigin.trim()
    if (!origin) {
      setInstance(null)
      setInstanceError(t('settings.linksense.enterServerUrl'))
      return
    }
    setInspectingInstance(true)
    setInstanceError(null)
    try {
      const inspected = await window.linksense.inspectLinkSenseInstance(origin)
      setInstance(inspected)
      try {
        localStorage.setItem(LINKSENSE_ORIGIN_KEY, inspected.origin)
      } catch {
        // The connection still works for this session.
      }
    } catch (error) {
      setInstance(null)
      setInstanceError(error instanceof Error ? error.message : String(error))
    } finally {
      setInspectingInstance(false)
    }
  }, [serverOrigin, t])

  const signIn = useCallback(async () => {
    if (!instance) return
    setAuthBusy(true)
    setAuthError(null)
    try {
      setConnection(await window.linksense.linksenseLogin(instance.origin))
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : String(error))
    } finally {
      setAuthBusy(false)
    }
  }, [instance])

  const signOut = useCallback(async () => {
    setAuthBusy(true)
    setAuthError(null)
    try {
      await window.linksense.linksenseLogout()
      setConnection(await window.linksense.linksenseStatus())
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : String(error))
    } finally {
      setAuthBusy(false)
    }
  }, [])

  const signedInHere =
    !!instance &&
    connection?.origin === instance.origin &&
    connection.signedIn &&
    !!connection.user
  const signedInConnection = signedInHere ? connection : null
  const sessionUser = signedInConnection?.user ?? null

  const refreshCapabilities = useCallback(async () => {
    setLoadingCapabilities(true)
    setCapabilityError(null)
    try {
      setCapabilities(await window.linksense.codexCapabilities(projectPath))
    } catch (error) {
      setCapabilityError(error instanceof Error ? error.message : String(error))
    } finally {
      setLoadingCapabilities(false)
    }
  }, [projectPath])

  useEffect(() => {
    if (category !== 'device' || !agents.some((agent) => agent.id === 'codex' && agent.available)) return
    const timer = window.setTimeout(() => void refreshCapabilities(), 0)
    return () => window.clearTimeout(timer)
  }, [agents, category, refreshCapabilities])

  const mutate = async (key: string, action: () => Promise<unknown>) => {
    setChangingCapability(key)
    setCapabilityError(null)
    try {
      await action()
      await refreshCapabilities()
    } catch (error) {
      setCapabilityError(error instanceof Error ? error.message : String(error))
    } finally {
      setChangingCapability(null)
    }
  }

  return (
    <div className="settings-page">
      <div className="settings-content">
        <h1 className="sr-only">{t('nav.settings')}</h1>
        {fallbackNavigation}
        <div className="settings-panel" id="settings-panel-connection" hidden={category !== 'connection'}>

        <section className="settings-section" aria-labelledby="settings-linksense-heading">
          <h2 id="settings-linksense-heading">
            {t('settings.linksense.heading')}
          </h2>
          <div className="settings-card">
            <div className="settings-row linksense-server-row">
              <div className="settings-copy">
                <strong>{t('settings.linksense.serverInstance')}</strong>
                <span>{t('settings.linksense.serverDescription')}</span>
              </div>
              <div className="linksense-origin-form">
                <input
                  className="settings-text-input"
                  type="url"
                  inputMode="url"
                  spellCheck={false}
                  autoComplete="url"
                  placeholder={t('settings.linksense.serverUrlPlaceholder')}
                  aria-label={t('settings.linksense.serverUrlAria')}
                  value={serverOrigin}
                  disabled={inspectingInstance}
                  onChange={(event) => {
                    setServerOrigin(event.target.value)
                    setInstance(null)
                    setInstanceError(null)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void inspectInstance()
                  }}
                />
                <button
                  type="button"
                  className={`settings-action settings-rescan${inspectingInstance ? ' is-loading' : ''}`}
                  disabled={inspectingInstance}
                  aria-busy={inspectingInstance}
                  onClick={() => void inspectInstance()}
                >
                  {inspectingInstance ? (
                    <span className="settings-action-spinner" aria-hidden="true" />
                  ) : (
                    t('settings.linksense.checkInstance')
                  )}
                </button>
              </div>
            </div>
            {instanceError && (
              <div className="settings-inline-error" role="alert">{instanceError}</div>
            )}
            {instance && (
              <div className="linksense-instance" aria-live="polite">
                <div>
                  <span>{t('settings.linksense.instance')}</span>
                  <strong>{instance.descriptor.display_name}</strong>
                </div>
                <div>
                  <span>{t('settings.linksense.origin')}</span>
                  <strong>{instance.origin}</strong>
                </div>
                <div>
                  <span>{t('settings.linksense.instanceId')}</span>
                  <code>{instance.descriptor.instance_id.slice(0, 12)}…</code>
                </div>
                <div>
                  <span>{t('settings.linksense.minimumDesktop')}</span>
                  <code>{instance.descriptor.minimum_desktop_version}</code>
                </div>
                {instance.insecure && (
                  <p className="linksense-warning" role="status">
                    {t('settings.linksense.insecureWarning')}
                  </p>
                )}
              </div>
            )}
            {instance && (
              <div className="linksense-auth">
                {signedInConnection && sessionUser ? (
                  <>
                    <div className="linksense-auth-heading">
                      <div>
                        <strong>{sessionUser.name}</strong>
                        <span>{sessionUser.email}</span>
                      </div>
                      <button
                        type="button"
                        className="settings-action"
                        disabled={authBusy}
                        onClick={() => void signOut()}
                      >
                        {authBusy
                          ? t('settings.linksense.signingOut')
                          : t('settings.linksense.signOut')}
                      </button>
                    </div>
                    {signedInConnection.bootstrap && (
                      <div className="linksense-instance">
                        <div>
                          <span>{t('settings.linksense.system')}</span>
                          <strong>{signedInConnection.bootstrap.systemName}</strong>
                        </div>
                        <div>
                          <span>{t('settings.linksense.cloudTasks')}</span>
                          <strong>
                            {signedInConnection.bootstrap.desktopCloudTasks
                              ? t('settings.linksense.available')
                              : t('settings.linksense.unavailable')}
                          </strong>
                        </div>
                        <div>
                          <span>{t('settings.linksense.aiHarness')}</span>
                          <code>
                            {signedInConnection.bootstrap.aiHarness ??
                              t('settings.linksense.notSelected')}
                          </code>
                        </div>
                        {signedInConnection.bootstrap.availableAiHarnesses.length > 0 && (
                          <div>
                            <span>
                              {t('settings.linksense.availableHarnesses')}
                            </span>
                            <code>{signedInConnection.bootstrap.availableAiHarnesses.join(', ')}</code>
                          </div>
                        )}
                        {signedInConnection.bootstrap.selectionRequired && (
                          <p className="linksense-warning" role="status">
                            {t('settings.linksense.selectionRequired')}
                          </p>
                        )}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="linksense-auth-heading">
                    <div>
                      <strong>{t('settings.linksense.desktopSignIn')}</strong>
                      <span>
                        {t('settings.linksense.desktopSignInDescription')}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="settings-action"
                      disabled={authBusy}
                      onClick={() => void signIn()}
                    >
                      {authBusy
                        ? t('settings.linksense.waitingForBrowser')
                        : t('settings.linksense.signIn')}
                    </button>
                  </div>
                )}
                {authError && (
                  <div className="settings-inline-error" role="alert">{authError}</div>
                )}
              </div>
            )}
          </div>
        </section>

        </div>

        <div className="settings-panel" id="settings-panel-models" hidden={category !== 'models'}>
          <ModelProviderSettings />
        </div>

        <div className="settings-panel" id="settings-panel-appearance" hidden={category !== 'appearance'}>
        <section className="settings-section" aria-labelledby="settings-appearance-heading">
          <h2 id="settings-appearance-heading">{t('appearance.heading')}</h2>
          <div className="settings-card">
            <div className="settings-row">
              <div className="settings-copy">
                <strong>{t('appearance.theme')}</strong>
                <span>{t('appearance.themeDescription')}</span>
              </div>
              <div
                className="settings-segmented"
                aria-label={t('appearance.themeAria')}
              >
                {(
                  [
                    ['system', 'appearance.system'],
                    ['light', 'appearance.light'],
                    ['dark', 'appearance.dark'],
                  ] as const
                ).map(([choice, label]) => (
                  <button
                    key={choice}
                    type="button"
                    className={theme === choice ? 'selected' : ''}
                    data-tooltip-ignore="true"
                    aria-pressed={theme === choice}
                    onClick={() => onThemeChange(choice)}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
            </div>
            <LanguageSetting />
          </div>
        </section>

        </div>
        <div className="settings-panel" id="settings-panel-device" hidden={category !== 'device'}>
        <DesktopHandoffSettings signedIn={connection?.signedIn === true} />
        <section className="settings-section" aria-labelledby="settings-computer-heading">
          <div className="settings-section-heading">
            <div>
              <h2 id="settings-computer-heading">
                {t('settings.computer.heading')}
              </h2>
              <p>{t('settings.computer.description')}</p>
            </div>
            <button
              type="button"
              className={`settings-action settings-rescan${computerBusy ? ' is-loading' : ''}`}
              disabled={computerBusy !== null}
              onClick={() => void refreshComputer()}
            >
              {computerBusy ? (
                <span className="settings-action-spinner" />
              ) : (
                t('settings.computer.refresh')
              )}
            </button>
          </div>
          <div className="settings-card">
            <div className="settings-row computer-overview">
              <div className="settings-copy">
                <strong>
                  {computer?.available
                    ? t('settings.computer.ready')
                    : t('settings.computer.unavailable')}
                </strong>
                <span>
                  {computer?.error ??
                    t('settings.computer.defaultDescription')}
                </span>
              </div>
              <span className={`computer-runtime-state${computer?.available ? ' is-ready' : ''}`}>
                {computer?.version
                  ? `agent-desktop ${computer.version}`
                  : t('settings.computer.runtimeOffline')}
              </span>
            </div>
            {computer && computer.available && (
              <div className="computer-permissions" aria-live="polite">
                {([
                  [
                    'accessibility',
                    t('settings.computer.accessibility'),
                    t('settings.computer.accessibilityDescription'),
                  ],
                  [
                    'screenRecording',
                    t('settings.computer.screenRecording'),
                    t('settings.computer.screenRecordingDescription'),
                  ],
                  [
                    'automation',
                    t('settings.computer.automation'),
                    t('settings.computer.automationDescription'),
                  ],
                ] as const).map(([key, label, description]) => {
                  const state = computer.permissions[key]
                  return (
                    <div className="computer-permission-row" key={key}>
                      <div>
                        <strong>{label}</strong>
                        <span>{description}</span>
                      </div>
                      <span className={`computer-permission-status is-${state}`}>
                        {state === 'granted'
                          ? t('settings.computer.granted')
                          : state === 'missing'
                            ? t('settings.computer.needsAccess')
                            : t('settings.computer.unknown')}
                      </span>
                    </div>
                  )
                })}
                <div className="computer-identity">
                  <span>{t('settings.computer.permissionIdentity')}</span>
                  <code>{computer.bundleIdentifier}</code>
                </div>
              </div>
            )}
            <div className="computer-actions">
              <button
                type="button"
                className="settings-action"
                disabled={computerBusy !== null || !computer?.available}
                onClick={() => {
                  setComputerBusy('request')
                  setComputerError(null)
                  void window.linksense
                    .computerRequestPermissions()
                    .then(setComputer)
                    .catch((error) => setComputerError(error instanceof Error ? error.message : String(error)))
                    .finally(() => setComputerBusy(null))
                }}
              >
                {computerBusy === 'request'
                  ? t('settings.computer.waitingForMacos')
                  : t('settings.computer.requestPermissions')}
              </button>
              <button
                type="button"
                className="settings-action"
                disabled={computerBusy !== null || !computer?.available}
                onClick={() => {
                  setComputerBusy('guide')
                  setComputerError(null)
                  void window.linksense
                    .computerOpenPermissionGuide()
                    .then(setComputer)
                    .catch((error) => setComputerError(error instanceof Error ? error.message : String(error)))
                    .finally(() => setComputerBusy(null))
                }}
              >
                {t('settings.computer.openSystemSettings')}
              </button>
            </div>
            {computerError && <div className="settings-inline-error" role="alert">{computerError}</div>}
          </div>
        </section>

        <section className="settings-section" aria-labelledby="settings-local-heading">
          <h2 id="settings-local-heading">
            {t('settings.localProviders.heading')}
          </h2>
          <div className="settings-card">
            {agents.map((agent) => {
              const isEnabled = enabled[agent.id]
              const status = statusByAgent[agent.id]
              const statusLabel = providerStatus(agent, isEnabled, status)
              return (
                <div className="settings-row provider-row" key={agent.id}>
                  <div className="settings-copy">
                    <strong>{agent.name}</strong>
                    <span>{providerDescription(agent)}</span>
                    {status?.state === 'exited' && status.detail && (
                      <span className="provider-error">{status.detail}</span>
                    )}
                  </div>
                  <div className="provider-control">
                    <span
                      className={`provider-status${status?.state === 'exited' ? ' is-error' : ''}`}
                    >
                      {statusLabel}
                    </span>
                    {agent.available ? (
                      <button
                        type="button"
                        role="switch"
                        className={`settings-switch${isEnabled ? ' is-on' : ''}`}
                        aria-label={
                          isEnabled
                            ? t('settings.localProviders.disableProvider', {
                                name: agent.name,
                              })
                            : t('settings.localProviders.enableProvider', {
                                name: agent.name,
                              })
                        }
                        aria-checked={isEnabled}
                        disabled={providerChangesLocked}
                        onClick={() => onEnabledChange(agent.id, !isEnabled)}
                      >
                        <span className="settings-switch-knob" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="settings-action"
                        data-tooltip-ignore="true"
                        onClick={() => onOpenSetup(agent.id)}
                      >
                        {t('settings.localProviders.setupGuide')}
                      </button>
                    )}
                  </div>
                </div>
              )
            })}

            <div className="settings-row">
              <div className="settings-copy">
                <strong>{t('settings.localProviders.rescanHeading')}</strong>
                <span>{t('settings.localProviders.rescanDescription')}</span>
              </div>
              <button
                type="button"
                className={`settings-action settings-rescan${scanning ? ' is-loading' : ''}`}
                data-tooltip-ignore="true"
                disabled={scanning}
                aria-busy={scanning}
                aria-label={
                  scanning
                    ? t('settings.localProviders.rescanning')
                    : t('settings.localProviders.rescan')
                }
                onClick={onRescan}
              >
                {scanning ? (
                  <span className="settings-action-spinner" aria-hidden="true" />
                ) : (
                  t('settings.localProviders.rescan')
                )}
              </button>
            </div>
          </div>
        </section>

        {agents.some((agent) => agent.id === 'codex' && agent.available) && (
          <section className="settings-section" aria-labelledby="settings-codex-host-heading">
            <div className="settings-section-heading">
              <div>
                <h2 id="settings-codex-host-heading">
                  {t('settings.codexCapabilities.heading')}
                </h2>
                <p>{t('settings.codexCapabilities.description')}</p>
              </div>
              <button
                type="button"
                className={`settings-action settings-rescan${loadingCapabilities ? ' is-loading' : ''}`}
                disabled={loadingCapabilities || changingCapability !== null}
                onClick={() => void refreshCapabilities()}
              >
                {loadingCapabilities ? (
                  <span className="settings-action-spinner" />
                ) : (
                  t('settings.codexCapabilities.refresh')
                )}
              </button>
            </div>

            {capabilityError && <div className="settings-inline-error">{capabilityError}</div>}
            {capabilities && (
              <>
                <div
                  className="capability-summary"
                  aria-label={t('settings.codexCapabilities.summaryAria')}
                >
                  <span>
                    {t('settings.codexCapabilities.skills', {
                      count: capabilities.skills.length,
                    })}
                  </span>
                  <span>
                    {t('settings.codexCapabilities.mcpServers', {
                      count: capabilities.mcpServers.length,
                    })}
                  </span>
                  <span>
                    {t('settings.codexCapabilities.apps', {
                      count: capabilities.appCount,
                    })}
                  </span>
                </div>

                <details className="capability-details">
                  <summary>
                    {t('settings.codexCapabilities.skillsHeading', {
                      count: capabilities.skills.length,
                    })}
                  </summary>
                  <div className="settings-card capability-card">
                    {capabilities.skills.map((skill) => (
                      <div className="settings-row provider-row" key={skill.path}>
                        <div className="settings-copy">
                          <strong>${skill.name}</strong>
                          <span>{skill.description}</span>
                          {skill.pluginId && <span className="capability-source">{skill.pluginId}</span>}
                        </div>
                        <button
                          type="button"
                          role="switch"
                          className={`settings-switch${skill.enabled ? ' is-on' : ''}`}
                          aria-checked={skill.enabled}
                          disabled={changingCapability !== null}
                          onClick={() => void mutate(
                            `skill:${skill.path}`,
                            () => window.linksense.setCodexSkillEnabled(skill.path, !skill.enabled),
                          )}
                        >
                          <span className="settings-switch-knob" />
                        </button>
                      </div>
                    ))}
                  </div>
                </details>

                <details className="capability-details">
                  <summary>
                    {t('settings.codexCapabilities.mcpHeading', {
                      count: capabilities.mcpServers.length,
                    })}
                  </summary>
                  <div className="settings-card capability-card">
                    {capabilities.mcpServers.map((server) => (
                      <div className="settings-row" key={server.name}>
                        <div className="settings-copy">
                          <strong>{server.name}</strong>
                          <span>
                            {t('settings.codexCapabilities.tools', {
                              count: server.toolCount,
                            })}
                            {server.pluginId ? ` · ${server.pluginId}` : ''}
                          </span>
                        </div>
                        <span className="provider-status">{server.status}</span>
                      </div>
                    ))}
                  </div>
                </details>

                {capabilities.errors.length > 0 && (
                  <div className="settings-inline-error">
                    {t('settings.codexCapabilities.loadErrors', {
                      errors: capabilities.errors.join(' · '),
                    })}
                  </div>
                )}
              </>
            )}
          </section>
        )}

        </div>
        <div className="settings-panel" id="settings-panel-updates" hidden={category !== 'updates'}>
          <UpdateSettings />
        </div>
      </div>
    </div>
  )
}
