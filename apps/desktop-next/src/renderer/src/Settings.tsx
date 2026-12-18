import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  Agent,
  AgentId,
  AgentStatus,
  LinkSenseConnectionState,
  ThemePreference,
} from '../../shared/protocol'
import type { DraftState } from './providerForm'
import { ModelProviderSettings } from './ModelProviderSettings'
import { localRuntimeError } from './modelPresentation'
import { UpdateSettings } from './UpdateSettings'
import { DesktopHandoffSettings } from './DesktopHandoffSettings'
import { AppearanceSettings } from './AppearanceSettings'
import { ConnectionSettings } from './ConnectionSettings'
import { SettingsSection } from './SettingsSection'
import { ComputerAccessSettings } from './ComputerAccess'
import { WindowsSandboxSettings } from './WindowsSandboxSettings'
import { LocalCapabilitySettings } from './LocalCapabilitySettings'
import { GeneralSettings } from './GeneralSettings'
import { AccountSettings } from './AccountSettings'
import { InlineEditor } from './InlineEditor'
import { cloudAccount } from './useCloudHistory'
import type { SettingsCategory } from './SettingsNavigation'
import { isLinkSenseAccountSettings, type RunningMessageAction } from '../../shared/linksense'

interface Props {
  agents: Agent[]
  localDefault: AgentId | null
  runningMessageAction: RunningMessageAction
  onRunningMessageActionChange: (action: RunningMessageAction) => Promise<void>
  onChooseDefault: (id: AgentId) => void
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
  localDefault,
  runningMessageAction,
  onRunningMessageActionChange,
  onChooseDefault,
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
    agent.id === 'pi' ? t(agent.available ? 'models.piAccount' : 'models.piSetup') :
    agent.id === 'dsh' ? t(agent.available ? 'models.dshAccount' : 'models.dshSetup') :
    agent.available
      ? t('settings.localProviders.uses', { name: agent.name })
      : t('settings.localProviders.install', { name: agent.name })
  const providerStatus = (
    agent: Agent,
    isEnabled: boolean,
    status: AgentStatus | null | undefined,
  ) => {
    if (agent.runtime?.source === 'incompatible') return t('runtimeSetup.incompatible')
    if (!agent.available) return t('settings.localProviders.notInstalled')
    if (!isEnabled) return t('settings.localProviders.disabled')
    if (status?.state === 'starting') return t('settings.localProviders.starting')
    if (status?.state === 'exited') {
      return t('settings.localProviders.needsAttention')
    }
    if (status?.state === 'ready') return t('settings.localProviders.ready')
    return t('settings.localProviders.installed')
  }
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
            : <GeneralSettings signedIn={!!scope} onOpen={() => setGeneralEditor(true)}
              runningMessageAction={runningMessageAction} onRunningMessageActionChange={onRunningMessageActionChange} />}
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
            <ModelProviderSettings
              signedIn={connection?.signedIn}
              onDraftStateChange={onDraftStateChange}
              agents={agents.filter(agent => enabled[agent.id] && (agent.available || agent.id === localDefault))}
              localDefault={localDefault}
              onChooseDefault={onChooseDefault}
            />
          </div>
        )}

        <div className="settings-panel" id="settings-panel-appearance" hidden={category !== 'appearance'}>
          <AppearanceSettings theme={theme} onThemeChange={onThemeChange} />
        </div>

        <div className="settings-panel" id="settings-panel-device" hidden={category !== 'device'}>
          <DesktopHandoffSettings signedIn={connection?.signedIn === true} />
          {category === 'device' && navigator.platform.startsWith('Win') &&
            agents.some(agent => agent.id === 'codex' && agent.available) && <WindowsSandboxSettings />}
          {category === 'device' && <ComputerAccessSettings />}

          <SettingsSection
            id="settings-local-heading"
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
                      <span>{agent.available && agent.cliModel?.unreadable
                        ? t('models.cliUnreadable', { name: agent.name })
                        : agent.available && agent.cliModel?.model
                          ? t('models.cliDefault', { model: agent.cliModel.model })
                          : providerDescription(agent)}</span>
                      {agent.runtime?.version && <span>
                        {t(agent.runtime.source === 'managed' ? 'runtimeSetup.managed' : 'runtimeSetup.system',
                          { version: agent.runtime.version })}
                      </span>}
                      {isEnabled && agent.available && localDefault === agent.id && <span>{t('models.selectedRuntime')}</span>}
                      {status?.state === 'exited' && status.detail && (
                        <span className="provider-error">{agent.id === 'dsh'
                          ? t(status.detail === 'DSH_ACCOUNT_REQUIRED' ? 'models.dshLogin' : 'models.dshFailed')
                          : localRuntimeError(status.detail, t)}</span>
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
                          {t(agent.runtime?.downloadBytes ? 'runtimeSetup.download' : 'settings.localProviders.setupGuide')}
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

          {category === 'device' && agents.some(agent => agent.id === 'codex' && agent.available) && (
            <LocalCapabilitySettings key={projectPath} projectPath={projectPath} />
          )}
        </div>
        <div className="settings-panel" id="settings-panel-updates" hidden={category !== 'updates'}>
          <UpdateSettings />
        </div>
      </div>
    </div>
  )
}
