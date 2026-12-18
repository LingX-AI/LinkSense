import { sharedEndpointFor, type ModelProviderSummary } from '../../shared/model-providers.ts'
import type { Agent, AgentStatus } from '../../shared/protocol.ts'

export const agentRecoveryLabels = {
  config: 'settings.localProviders.viewConfig',
  models: 'chat.model.manage',
  'login-guide': 'settings.localProviders.loginGuide',
  retry: 'settings.localProviders.retryConnection',
} as const
export type AgentRecoveryAction = keyof typeof agentRecoveryLabels

interface Recovery {
  messageKey: string
  actions: readonly AgentRecoveryAction[]
}

interface AgentIssue extends Recovery {
  scope: 'device' | 'conversation'
}

const nativeConfigRecovery: Recovery = { messageKey: 'settings.localProviders.configInvalid', actions: ['config'] }
const providerKeyRecovery: Recovery = { messageKey: 'models.keyUnavailable', actions: ['models'] }

const knownFailures = new Map<string, Recovery>([
  ['CLI_MODEL_CONFIG_INVALID', { ...nativeConfigRecovery, actions: ['config', 'retry'] }],
  ['DSH_ACCOUNT_REQUIRED', { messageKey: 'models.dshLogin', actions: ['login-guide', 'retry'] }],
  ['DSH_UNAVAILABLE', { messageKey: 'models.dshFailed', actions: ['retry'] }],
  ['PI_UNAVAILABLE', { messageKey: 'models.piFailed', actions: ['retry'] }],
  ['MAGPIE_UNAVAILABLE', { messageKey: 'models.magpieOffline', actions: ['retry'] }],
  ['MAGPIE_MODEL_MISSING', { messageKey: 'models.magpieMissing', actions: ['models'] }],
  ['MODEL_PROVIDER_INCOMPATIBLE', { messageKey: 'models.sharedIncompatible', actions: ['models'] }],
  ['MODEL_PROVIDER_MODEL_MISSING', { messageKey: 'models.sharedMissing', actions: ['models'] }],
  ['MODEL_PROVIDER_SETTINGS_UNREADABLE', { messageKey: 'models.unreadable', actions: ['models'] }],
  ['MODEL_PROVIDER_DRAFT_ONLY', { messageKey: 'models.sharedDraftOnly', actions: ['models'] }],
  ['MODEL_PROVIDER_KEY_UNAVAILABLE', providerKeyRecovery],
  ['MODEL_PROVIDER_SAVE_FAILED', { messageKey: 'providerForm.saveFailed', actions: ['retry'] }],
  ['native runtime startup timed out', { messageKey: 'settings.localProviders.connectionTimeout', actions: ['retry'] }],
  ['native runtime exited', { messageKey: 'settings.localProviders.connectionInterrupted', actions: ['retry'] }],
])

export function knownAgentFailure(message: string): Recovery | undefined {
  const exact = knownFailures.get(message.trim())
  if (exact) return exact
  const code = message.match(/\b(?:MODEL_PROVIDER_[A-Z_]+|CLI_MODEL_CONFIG_INVALID)\b/u)?.[0]
  return code ? knownFailures.get(code) : undefined
}

export function agentConnectionIssue(status: AgentStatus | null | undefined): AgentIssue | null {
  if (status?.state !== 'exited' || !status.detail?.trim()) return null
  return {
    scope: 'conversation',
    ...(knownAgentFailure(status.detail) ?? {
      messageKey: 'settings.localProviders.connectionFailed',
      actions: ['retry'],
    }),
  }
}

export function agentSettingsIssue(
  agent: Agent, enabled: boolean, status: AgentStatus | null | undefined,
  defaultProvider: ModelProviderSummary | null | undefined,
): AgentIssue | null {
  if (!agent.available || !enabled) return null
  const connection = agentConnectionIssue(status)
  if (connection) return connection
  if (defaultProvider === undefined) return null
  if (defaultProvider && sharedEndpointFor(agent.id, defaultProvider)) {
    return defaultProvider.apiKeyNeedsReentry
      ? { scope: 'device', ...providerKeyRecovery }
      : null
  }
  if (agent.cliModel?.unreadable) {
    return { scope: 'device', ...nativeConfigRecovery }
  }
  return null
}
