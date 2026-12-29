import { knownAgentFailure } from './localAgentPresentation.ts'
import { splitFailureMessage } from '../../shared/failure-message.ts'
import { sideChatTimeoutCode } from '../../shared/side-chat.ts'

export type FailureRecovery = 'models' | 'retry' | 'setup'

export interface FailureDiagnosis {
  /** i18n key for a recognized reason; null keeps the raw message as the reason. */
  key: string | null
  /** Stable machine code when the error is structured as `CODE\\ndetail`. */
  code: string | null
  /** Upstream technical detail, shown in the expandable error details panel. */
  detail: string
  message: string
  recovery: FailureRecovery
}

/** Maps a runtime error message to its reason and a recovery category. */
export function diagnoseFailure(message: string): FailureDiagnosis {
  const raw = message.trim()
  const { code, detail } = splitFailureMessage(raw)
  const known = code ? knownAgentFailure(code) : knownAgentFailure(raw)
  if (known) {
    return {
      key: known.messageKey,
      code,
      detail: detail || raw,
      message: raw,
      recovery: known.actions.includes('models') ? 'models'
        : known.actions.includes('retry') ? 'retry' : 'setup',
    }
  }
  if (code === sideChatTimeoutCode)
    return { key: 'conversationActions.timeout', code, detail: detail || raw, message: raw, recovery: 'retry' }
  if (code === 'CLAUDE_EFFORT_NOT_APPLIED')
    return { key: 'chat.model.save', code, detail: detail || raw, message: raw, recovery: 'retry' }
  if (code === 'CONTEXT_COMPACTION_UNAVAILABLE')
    return { key: 'contextUsage.updateFailed', code, detail: detail || raw, message: raw, recovery: 'retry' }
  return { key: null, code, detail: detail || raw, message: raw, recovery: 'retry' }
}

export function failureReason(diagnosis: FailureDiagnosis, t: (key: string) => string): string {
  return diagnosis.key ? t(diagnosis.key) : diagnosis.detail || diagnosis.message
}

export function failureSuggestionKey(recovery: FailureRecovery): string {
  switch (recovery) {
    case 'models': return 'chat.failure.suggestionModels'
    case 'setup': return 'chat.failure.suggestionSetup'
    case 'retry': return 'chat.failure.suggestionRetry'
  }
}
