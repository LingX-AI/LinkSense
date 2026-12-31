import { providerFailureCode, safeFailureText, splitFailureMessage } from '../../shared/failure-message.ts'
import { sideChatTimeoutCode } from '../../shared/side-chat.ts'
import type { ModelProviderSummary } from '../../shared/model-providers.ts'
import type { Agent, AgentStatus } from '../../shared/protocol.ts'

export const agentRecoveryLabels = {
  models: 'chat.model.manage',
  retry: 'settings.localProviders.retryConnection',
} as const
export type AgentRecoveryAction = keyof typeof agentRecoveryLabels

interface Recovery {
  reason?: string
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

const turnFailure: Recovery = { messageKey: 'transcript.failed', actions: ['retry'] }
const runtimeFailure: Recovery = { messageKey: 'settings.localProviders.connectionInterrupted', actions: ['retry'] }

const knownFailures = new Map<string, Recovery>([
  ['MODEL_PROVIDER_REQUIRED', { messageKey: 'models.required', actions: ['models'] }],
  ['MODEL_PROVIDER_SELECTION_REQUIRED', { messageKey: 'models.selectForHistory', actions: ['models'] }],
  ['DSH_UNAVAILABLE', { messageKey: 'models.dshFailed', actions: ['retry'] }],
  ['HARNESS_WINDOWS_BASH_REQUIRED', { messageKey: 'runtimeSetup.gitBash', actions: [] }],
  ['HARNESS_WINDOWS_PATH_UNSUPPORTED', { messageKey: 'runtimeSetup.drivePath', actions: [] }],
  ['HARNESS_TURN_FAILED', turnFailure],
  ['HARNESS_TURN_INCOMPLETE', turnFailure],
  ['MAGPIE_UNAVAILABLE', { messageKey: 'models.magpieOffline', actions: ['retry'] }],
  ['MAGPIE_MODEL_MISSING', { messageKey: 'models.magpieMissing', actions: ['models'] }],
  ['MODEL_PROVIDER_INCOMPATIBLE', { messageKey: 'models.sharedIncompatible', actions: ['models'] }],
  ['MODEL_PROVIDER_MODEL_MISSING', { messageKey: 'models.sharedMissing', actions: ['models'] }],
  ['MODEL_PROVIDER_AUTHENTICATION_FAILED', { messageKey: 'models.authenticationFailed', actions: ['models'] }],
  ['MODEL_PROVIDER_RATE_LIMITED', { messageKey: 'models.rateLimited', actions: ['models'] }],
  ['MODEL_PROVIDER_SETTINGS_UNREADABLE', { messageKey: 'models.unreadable', actions: ['models'] }],
  ['MODEL_PROVIDER_DRAFT_ONLY', { messageKey: 'models.sharedDraftOnly', actions: ['models'] }],
  ['MODEL_PROVIDER_KEY_UNAVAILABLE', providerKeyRecovery],
  ['MODEL_PROVIDER_SAVE_FAILED', { messageKey: 'providerForm.saveFailed', actions: ['retry'] }],
  ['native runtime startup timed out', { messageKey: 'settings.localProviders.connectionTimeout', actions: ['retry'] }],
  ['native runtime exited', runtimeFailure],
  [sideChatTimeoutCode, { messageKey: 'conversationActions.timeout', actions: ['retry'] }],
  ['CLAUDE_EFFORT_NOT_APPLIED', { messageKey: 'chat.model.save', actions: ['retry'] }],
  ['CONTEXT_COMPACTION_UNAVAILABLE', { messageKey: 'contextUsage.updateFailed', actions: ['retry'] }],
])

/** Recovery hints may be localized. A concrete reason always takes precedence. */
export function agentFailure(message: string) {
  const raw = safeFailureText(message)
  const { code, detail } = splitFailureMessage(raw)
  const exact = knownFailures.get(raw)
  const category = code ?? raw.match(/\bMODEL_PROVIDER_[A-Z_]+\b/u)?.[0]
  const known = category ? knownFailures.get(category) : undefined
  let recovery = exact ?? known
  if (!recovery || recovery === turnFailure) {
    const providerCode = providerFailureCode(detail)
    if (providerCode) recovery = knownFailures.get(providerCode)
  }
  const reason = exact ? undefined : detail || raw
  return { raw, code, reason, recovery }
}

export function agentConnectionIssue(status: AgentStatus | null | undefined): AgentIssue | null {
  if (status?.state !== 'exited' || !status.detail?.trim()) return null
  const { reason, recovery } = agentFailure(status.detail)
  return {
    scope: 'conversation',
    ...(recovery ?? { messageKey: 'settings.localProviders.connectionFailed', actions: ['retry'] }),
    ...(reason && { reason }),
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
