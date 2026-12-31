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
import type { ModelProviderSummary } from '../../shared/model-providers'
import { agentRecoveryLabels, agentSettingsIssue, type AgentRecoveryAction } from './localAgentPresentation'
import { UpdateSettings } from './UpdateSettings'
import { DesktopHandoffSettings } from './DesktopHandoffSettings'
import { AppearanceSettings } from './AppearanceSettings'
import { ConnectionSettings } from './ConnectionSettings'
import { SettingsSection, SettingsSelect } from './SettingsSection'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { ComputerAccessSettings } from './ComputerAccess'
import { WindowsSandboxSettings } from './WindowsSandboxSettings'
import { LocalCapabilitySettings } from './LocalCapabilitySettings'
import { GeneralSettings } from './GeneralSettings'
import { AccountSettings } from './AccountSettings'
import { InlineEditor } from './InlineEditor'
import { cloudAccount } from './useCloudHistory'
import type { SettingsCategory } from './SettingsNavigation'
import { isLinkSenseAccountSettings, type RunningMessageAction } from '../../shared/linksense'
import { Button } from '@/components/ui/button'
import { motion } from 'motion/react'
import { motionTransition } from '@/lib/motion'

interface Props {
  agents: Agent[]
  localDefault: AgentId | null
  runningMessageAction: RunningMessageAction
  onRunningMessageActionChange: (action: RunningMessageAction) => Promise<void>
  nextStepSuggestionsEnabled: boolean
  onNextStepSuggestionsChange: (enabled: boolean) => void
  onChooseDefault: (id: AgentId) => void
  enabled: Record<AgentId, boolean>
  statusByAgent: Partial<Record<AgentId, AgentStatus | null>>
  defaultModelProvider?: ModelProviderSummary | null
  onRecoverAgent: (agent: AgentId, action: AgentRecoveryAction) => void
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
  nextStepSuggestionsEnabled,
  onNextStepSuggestionsChange,
  onChooseDefault,
  enabled,
  statusByAgent,
  defaultModelProvider,
  onRecoverAgent,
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
    <div className={`settings-page desktop-settings min-h-0 flex-1 overflow-y-auto bg-[var(--bg)]${inline ? ' has-inline-editor' : ''}`} ref={pageRef}>
      <div className="settings-content min-w-0">
        {fallbackNavigation && <div className="settings-compact-nav max-w-[260px] mt-0 mx-0 mb-3">{fallbackNavigation}</div>}
        {!inline && (
          <motion.header className="settings-page-header" key={category}
            initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={motionTransition.fast}>
            <h1 className="text-[var(--ls-heading)]">{t(`settings.categories.${category}`)}</h1>
            <p className="text-[var(--ls-muted)]">{t(`settings.categoryDescription.${category}`)}</p>
          </motion.header>
        )}

        {isLinkSenseAccountSettings(category) && (
          <div className="settings-panel min-w-0" id={`settings-panel-${category}`}>
            {!connection && !connectionError
              ? <div role="status">{t('common.loadingLinkSense')}</div>
              : <AccountSettings target={category} connection={connection} onConnect={onConnect} />}
          </div>
        )}

        <motion.div className="settings-panel min-w-0" id="settings-panel-general" hidden={category !== 'general'}
          initial={false} animate={{ opacity: category === 'general' ? 1 : 0 }} transition={motionTransition.fast}>
          {webGeneral && scope
            ? <InlineEditor target="general" accountScope={scope} onBack={() => setGeneralEditor(false)} />
            : <GeneralSettings signedIn={!!scope} onOpen={() => setGeneralEditor(true)}
              runningMessageAction={runningMessageAction} onRunningMessageActionChange={onRunningMessageActionChange}
              nextStepSuggestionsEnabled={nextStepSuggestionsEnabled}
              onNextStepSuggestionsChange={onNextStepSuggestionsChange} />}
        </motion.div>

        {category === 'connection' && (
          <motion.div className="settings-panel min-w-0" id="settings-panel-connection"
            initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={motionTransition.fast}>
            <ConnectionSettings
              onDraftStateChange={onDraftStateChange}
              connection={connection}
              connectionError={connectionError}
              onConnectionChange={state => {
                setConnectionError(null)
                setConnection(state)
              }}
            />
          </motion.div>
        )}

        {category === 'models' && (
          <motion.div className="settings-panel min-w-0" id="settings-panel-models"
            initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={motionTransition.fast}>
            <ModelProviderSettings
              signedIn={connection?.signedIn}
              onDraftStateChange={onDraftStateChange}
            />
          </motion.div>
        )}

        <motion.div className="settings-panel min-w-0" id="settings-panel-appearance" hidden={category !== 'appearance'}
          initial={false} animate={{ opacity: category === 'appearance' ? 1 : 0 }} transition={motionTransition.fast}>
          <AppearanceSettings theme={theme} onThemeChange={onThemeChange} />
        </motion.div>

        <motion.div className="settings-panel min-w-0" id="settings-panel-device" hidden={category !== 'device'}
          initial={false} animate={{ opacity: category === 'device' ? 1 : 0 }} transition={motionTransition.fast}>
          <DesktopHandoffSettings signedIn={connection?.signedIn === true} />
          {category === 'device' && navigator.platform.startsWith('Win') &&
            agents.some(agent => agent.id === 'codex' && agent.available) && <WindowsSandboxSettings />}
          {category === 'device' && <ComputerAccessSettings />}

          <SettingsSection
            id="settings-local-heading"
            title={t('settings.localProviders.heading')}
          >
            <div className="settings-card">
              <div className="settings-row">
                <label className="settings-copy" htmlFor="settings-default-agent">{t('models.defaultAgent')}</label>
                <SettingsSelect id="settings-default-agent" value={localDefault ?? ''}
                  placeholder={!localDefault ? t('models.noRuntime') : undefined}
                  disabled={providerChangesLocked || !agents.some(item => enabled[item.id] && item.available)}
                  options={agents.filter(item => enabled[item.id] || item.id === localDefault).map(item => ({
                    value: item.id, label: item.name, disabled: !item.available,
                  }))}
                  onChange={value => {
                    const agent = agents.find(item => item.id === value && item.available)
                    if (agent && enabled[agent.id]) onChooseDefault(agent.id)
                  }} />
              </div>
              {agents.map(agent => {
                const isEnabled = enabled[agent.id]
                const status = statusByAgent[agent.id]
                const issue = agentSettingsIssue(agent, isEnabled, status, defaultModelProvider)
                const incompatible = agent.runtime?.source === 'incompatible'
                const builtin = agent.runtime?.source === 'builtin'
                const installed = builtin || agent.runtime?.source === 'system' || agent.runtime?.source === 'managed'
                const issueText = issue && (issue.reason ?? t(issue.messageKey))
                return (
                  <div className="settings-row provider-row" key={agent.id}>
                    <div className="settings-copy">
                      <span className="settings-provider-name">
                        <strong>{agent.name}</strong>
                        {isEnabled && agent.available && localDefault === agent.id &&
                          <Badge variant="secondary" className="h-auto rounded-[5px] bg-[var(--ls-selection)] px-1.5 py-px text-xs font-medium leading-[18px] text-[var(--ls-primary)]">{t('models.defaultAgent')}</Badge>}
                      </span>
                      {agent.runtime?.version && <span>
                        {t(builtin ? 'runtimeSetup.builtin' : agent.runtime.source === 'managed' ? 'runtimeSetup.managed' : 'runtimeSetup.system',
                          { version: agent.runtime.version })}
                      </span>}
                      {!agent.available && <span className={incompatible || installed ? 'provider-error' : undefined}>
                        {t(agent.runtime?.source === 'missing-bash' ? 'runtimeSetup.gitBash' : incompatible ? 'runtimeSetup.incompatible' : installed
                          ? 'settings.localProviders.runtimeUnavailable' : 'settings.localProviders.notInstalled')}
                      </span>}
                      {agent.available && isEnabled && status?.state === 'starting' &&
                        <span role="status">{t('settings.localProviders.starting')}</span>}
                      {issue && <div className="provider-diagnostic">
                        <span className="provider-error" role="alert">
                          {issue.scope === 'conversation' ? t('settings.localProviders.conversationIssue', { reason: issueText }) : issueText}
                        </span>
                        <div className="provider-recovery-actions">
                          {issue.actions.map(action => (
                            <Button bare key={action} type="button" className="settings-action"
                              disabled={action === 'retry' && (scanning || providerChangesLocked)}
                              aria-label={t('settings.localProviders.agentAction', { name: agent.name, action: t(agentRecoveryLabels[action]) })}
                              onClick={() => onRecoverAgent(agent.id, action)}>
                              {t(agentRecoveryLabels[action])}
                            </Button>
                          ))}
                        </div>
                      </div>}
                    </div>
                    {agent.available ? (
                      <Switch
                        aria-label={t(isEnabled ? 'settings.localProviders.disableProvider' : 'settings.localProviders.enableProvider',
                          { name: agent.name })}
                        checked={isEnabled}
                        disabled={providerChangesLocked}
                        onCheckedChange={next => onEnabledChange(agent.id, next)}
                      />
                    ) : builtin ? null : (
                      <Button bare type="button" className="settings-action"
                        disabled={installed && scanning}
                        onClick={() => installed ? onRescan() : onOpenSetup(agent.id)}>
                        {t(installed ? 'settings.localProviders.rescan' : agent.runtime?.downloadBytes
                          ? 'runtimeSetup.download' : 'settings.localProviders.setupGuide')}
                      </Button>
                    )}
                  </div>
                )
              })}

              <div className="settings-row">
                <div className="settings-copy">
                  <strong>{t('settings.localProviders.rescanHeading')}</strong>
                  <span>{t('settings.localProviders.rescanDescription')}</span>
                </div>
                <Button bare
                  type="button"
                  className={`settings-action settings-rescan${scanning ? ' is-loading' : ''}`}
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
                </Button>
              </div>
            </div>
          </SettingsSection>

          {category === 'device' && (
            <LocalCapabilitySettings
              key={`${projectPath}:${agents.some(agent => agent.id === 'codex' && agent.available)}`}
              projectPath={projectPath}
            />
          )}
        </motion.div>
        <motion.div className="settings-panel min-w-0" id="settings-panel-updates" hidden={category !== 'updates'}
          initial={false} animate={{ opacity: category === 'updates' ? 1 : 0 }} transition={motionTransition.fast}>
          <UpdateSettings />
        </motion.div>
      </div>
    </div>
  )
}
