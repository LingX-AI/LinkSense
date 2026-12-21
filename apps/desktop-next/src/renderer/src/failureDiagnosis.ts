import { knownAgentFailure } from './localAgentPresentation.ts'

export type FailureRecovery = 'models' | 'retry' | 'setup'

export interface FailureDiagnosis {
  /** i18n key for a recognized reason; null keeps the raw message as the reason. */
  key: string | null
  message: string
  recovery: FailureRecovery
}

/** Maps a runtime error message to its reason and a recovery category. */
export function diagnoseFailure(message: string): FailureDiagnosis {
  const raw = message.trim()
  const known = knownAgentFailure(raw)
  if (known) {
    return {
      key: known.messageKey,
      message: raw,
      recovery: known.actions.includes('models') ? 'models'
        : known.actions.includes('retry') ? 'retry' : 'setup',
    }
  }
  if (raw === 'CLAUDE_EFFORT_NOT_APPLIED') return { key: 'chat.model.save', message: raw, recovery: 'retry' }
  if (raw === 'CONTEXT_COMPACTION_UNAVAILABLE') return { key: 'contextUsage.updateFailed', message: raw, recovery: 'retry' }
  return { key: null, message: raw, recovery: 'retry' }
}

export function failureReason(diagnosis: FailureDiagnosis, t: (key: string) => string): string {
  return diagnosis.key ? t(diagnosis.key) : diagnosis.message
}

export function failureSuggestionKey(recovery: FailureRecovery): string {
  switch (recovery) {
    case 'models': return 'chat.failure.suggestionModels'
    case 'setup': return 'chat.failure.suggestionSetup'
    case 'retry': return 'chat.failure.suggestionRetry'
  }
}
