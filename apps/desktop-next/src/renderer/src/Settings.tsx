import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  Agent,
  AgentId,
  AgentStatus,
  CodexHostCapabilities,
  LinkSenseConnectionState,
  ThemePreference,
} from '../../shared/protocol'
import type { DraftState } from './providerForm'
import { ModelProviderSettings } from './ModelProviderSettings'
import { UpdateSettings } from './UpdateSettings'
import { DesktopHandoffSettings } from './DesktopHandoffSettings'
import { AppearanceSettings } from './AppearanceSettings'
import { ConnectionSettings } from './ConnectionSettings'
import { SettingsSection } from './SettingsSection'
import { ComputerAccessSettings } from './ComputerAccess'
import { WindowsSandboxSettings } from './WindowsSandboxSettings'
import { BotIcon, BoxesIcon, ChevronDownIcon } from 'lucide-react'
import { GeneralSettings } from './GeneralSettings'
import { AccountSettings } from './AccountSettings'
import { InlineEditor } from './InlineEditor'
import { cloudAccount } from './useCloudHistory'
import type { SettingsCategory } from './SettingsNavigation'
import { isLinkSenseAccountSettings } from '../../shared/linksense'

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
  onConnect(): void
  onDraftStateChange: (state: DraftState) => void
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
  onConnect,
  onDraftStateChange,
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
  const [connection, setConnection] = useState<LinkSenseConnectionState | null>(null)
  const [connectionError, setConnectionError] = useState<string | null>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const scope = cloudAccount(connection)
  const [generalEditor, setGeneralEditor] = useState(false)
  const webGeneral = category === 'general' && generalEditor && scope !== null
  const inline = (isLinkSenseAccountSettings(category) && !!scope) || webGeneral
  useEffect(() => {
    let active = true
    void window.linksense
      .linksenseStatus()
      .then((state) => {
        if (active) setConnection(state)
      })
      .catch((error) => {
        if (active) setConnectionError(error instanceof Error ? error.message : String(error))
      })
    const unsubscribe = window.linksense.onLinkSenseStatus(state => {
      if (!active) return
      setConnectionError(null)
      setConnection(state)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  useLayoutEffect(() => {
    if (category !== 'general' || !scope) setGeneralEditor(false)
    pageRef.current?.scrollTo(0, 0)
  }, [category, scope])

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
    <div className={`settings-page desktop-settings${inline ? ' has-inline-editor' : ''}`} ref={pageRef}>
      <div className="settings-content">
        {fallbackNavigation && <div className="settings-compact-nav">{fallbackNavigation}</div>}
        {!inline && (
          <header className="settings-page-header">
            <h1>{t(`settings.categories.${category}`)}</h1>
            <p>{t(`settings.categoryDescription.${category}`)}</p>
          </header>
        )}

        {isLinkSenseAccountSettings(category) && (
          <div className="settings-panel" id={`settings-panel-${category}`}>
            {!connection && !connectionError
              ? <div role="status">{t('common.loadingLinkSense')}</div>
              : <AccountSettings target={category} connection={connection} onConnect={onConnect} />}
          </div>
        )}

        <div className="settings-panel" id="settings-panel-general" hidden={category !== 'general'}>
          {webGeneral && scope
            ? <InlineEditor target="general" accountScope={scope} onBack={() => setGeneralEditor(false)} />
            : <GeneralSettings signedIn={!!scope} onOpen={() => setGeneralEditor(true)} />}
        </div>

        {category === 'connection' && (
          <div className="settings-panel" id="settings-panel-connection">
            <ConnectionSettings
              onDraftStateChange={onDraftStateChange}
              connection={connection}
              connectionError={connectionError}
              onConnectionChange={state => {
                setConnectionError(null)
                setConnection(state)
              }}
            />
          </div>
        )}

        {category === 'models' && (
          <div className="settings-panel" id="settings-panel-models">
            <ModelProviderSettings signedIn={connection?.signedIn} onDraftStateChange={onDraftStateChange} />
          </div>
        )}

        <div className="settings-panel" id="settings-panel-appearance" hidden={category !== 'appearance'}>
          <AppearanceSettings theme={theme} onThemeChange={onThemeChange} />
        </div>

        <div className="settings-panel" id="settings-panel-device" hidden={category !== 'device'}>
          <DesktopHandoffSettings signedIn={connection?.signedIn === true} />
          {category === 'device' && navigator.platform.startsWith('Win') && <WindowsSandboxSettings />}
          {category === 'device' && <ComputerAccessSettings />}

          <SettingsSection
            id="settings-local-heading"
            icon={BotIcon}
            title={t('settings.localProviders.heading')}
          >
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
          </SettingsSection>

          {agents.some(agent => agent.id === 'codex' && agent.available) && (
            <SettingsSection
              id="settings-codex-host-heading"
              icon={BoxesIcon}
              title={t('settings.codexCapabilities.heading')}
              description={t('settings.codexCapabilities.description')}
            >
              {capabilityError && <div className="settings-inline-error" role="alert">{capabilityError}</div>}
              <div className="settings-card">
                <div className="settings-capability-summary">
                  {capabilities && (
                    <div className="capability-summary" aria-label={t('settings.codexCapabilities.summaryAria')}>
                      <span>{t('settings.codexCapabilities.skills', { count: capabilities.skills.length })}</span>
                      <span>{t('settings.codexCapabilities.mcpServers', { count: capabilities.mcpServers.length })}</span>
                      <span>{t('settings.codexCapabilities.apps', { count: capabilities.appCount })}</span>
                    </div>
                  )}
                  <button
                    type="button"
                    className="settings-action"
                    disabled={loadingCapabilities || changingCapability !== null}
                    aria-busy={loadingCapabilities}
                    onClick={() => void refreshCapabilities()}
                  >
                    {loadingCapabilities && <span className="settings-action-spinner" aria-hidden="true" />}
                    {t('settings.codexCapabilities.refresh')}
                  </button>
                </div>
                {capabilities && capabilities.skills.length > 0 && (
                  <details className="capability-details">
                    <summary>
                      {t('settings.codexCapabilities.skillsHeading', {
                        count: capabilities.skills.length,
                      })}
                      <ChevronDownIcon size={16} aria-hidden="true" />
                    </summary>
                    <div className="capability-card">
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
                            aria-label={skill.name}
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
                )}
                {capabilities && capabilities.mcpServers.length > 0 && (
                  <details className="capability-details">
                    <summary>
                      {t('settings.codexCapabilities.mcpHeading', {
                        count: capabilities.mcpServers.length,
                      })}
                      <ChevronDownIcon size={16} aria-hidden="true" />
                    </summary>
                    <div className="capability-card">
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
                )}
              </div>
              {capabilities && capabilities.errors.length > 0 && (
                <div className="settings-inline-error">
                  {t('settings.codexCapabilities.loadErrors', {
                    errors: capabilities.errors.join(' · '),
                  })}
                </div>
              )}
            </SettingsSection>
          )}
        </div>
        <div className="settings-panel" id="settings-panel-updates" hidden={category !== 'updates'}>
          <UpdateSettings />
        </div>
      </div>
    </div>
  )
}
