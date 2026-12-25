import type { ModelProviderSummary } from '../../shared/model-providers.ts'
import type { Agent, AgentStatus } from '../../shared/protocol.ts'

export const agentRecoveryLabels = {
  models: 'chat.model.manage',
  retry: 'settings.localProviders.retryConnection',
} as const
export type AgentRecoveryAction = keyof typeof agentRecoveryLabels

interface Recovery {
  messageKey: string
  actions: readonly AgentRecoveryAction[]
}

export interface AgentIssue extends Recovery {
  scope: 'device' | 'conversation'
}

export interface ComposerAgentNotice {
  kind: 'error' | 'idle'
  issue: AgentIssue
}

const providerKeyRecovery: Recovery = { messageKey: 'models.keyUnavailable', actions: ['models'] }

const runtimeFailure: Recovery = { messageKey: 'settings.localProviders.connectionInterrupted', actions: ['retry'] }

const knownFailures = new Map<string, Recovery>([
  ['MODEL_PROVIDER_REQUIRED', { messageKey: 'models.required', actions: ['models'] }],
  ['MODEL_PROVIDER_SELECTION_REQUIRED', { messageKey: 'models.selectForHistory', actions: ['models'] }],
  ['DSH_UNAVAILABLE', { messageKey: 'models.dshFailed', actions: ['retry'] }],
  ['PI_UNAVAILABLE', runtimeFailure],
  ['RUNTIME_CHECKPOINT_SAVE_FAILED', runtimeFailure],
  ['RUNTIME_CHECKPOINT_INVALID', runtimeFailure],
  ['HARNESS_WINDOWS_BASH_REQUIRED', { messageKey: 'runtimeSetup.gitBash', actions: [] }],
  ['HARNESS_WINDOWS_PATH_UNSUPPORTED', { messageKey: 'runtimeSetup.drivePath', actions: [] }],
  ['HARNESS_TURN_FAILED', runtimeFailure],
  ['HARNESS_TURN_INCOMPLETE', runtimeFailure],
  ['MAGPIE_UNAVAILABLE', { messageKey: 'models.magpieOffline', actions: ['retry'] }],
  ['MAGPIE_MODEL_MISSING', { messageKey: 'models.magpieMissing', actions: ['models'] }],
  ['MODEL_PROVIDER_INCOMPATIBLE', { messageKey: 'models.sharedIncompatible', actions: ['models'] }],
  ['MODEL_PROVIDER_MODEL_MISSING', { messageKey: 'models.sharedMissing', actions: ['models'] }],
  ['MODEL_PROVIDER_RATE_LIMITED', { messageKey: 'models.rateLimited', actions: ['models'] }],
  ['MODEL_PROVIDER_SETTINGS_UNREADABLE', { messageKey: 'models.unreadable', actions: ['models'] }],
  ['MODEL_PROVIDER_DRAFT_ONLY', { messageKey: 'models.sharedDraftOnly', actions: ['models'] }],
  ['MODEL_PROVIDER_KEY_UNAVAILABLE', providerKeyRecovery],
  ['MODEL_PROVIDER_SAVE_FAILED', { messageKey: 'providerForm.saveFailed', actions: ['retry'] }],
  ['native runtime startup timed out', { messageKey: 'settings.localProviders.connectionTimeout', actions: ['retry'] }],
  ['native runtime exited', runtimeFailure],
])

export function knownAgentFailure(message: string): Recovery | undefined {
  const exact = knownFailures.get(message.trim())
  if (exact) return exact
  const code = message.match(/\bMODEL_PROVIDER_[A-Z_]+\b/u)?.[0]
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

export function composerAgentNotice(status: AgentStatus | null | undefined): ComposerAgentNotice | null {
  const issue = agentConnectionIssue(status)
  if (issue) return { kind: 'error', issue }
  if (status?.state !== 'exited') return null
  return {
    kind: 'idle',
    issue: {
      scope: 'conversation',
      messageKey: 'settings.localProviders.connectionIdle',
      actions: ['retry'],
    },
  }
}

export function agentSettingsIssue(
  agent: Agent, enabled: boolean, status: AgentStatus | null | undefined,
  defaultProvider: ModelProviderSummary | null | undefined,
): AgentIssue | null {
  if (!agent.available || !enabled) return null
  const connection = agentConnectionIssue(status)
  if (connection) return connection
  return defaultProvider?.apiKeyNeedsReentry ? { scope: 'device', ...providerKeyRecovery } : null
}
