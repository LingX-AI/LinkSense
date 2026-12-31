import { agentFailure } from './localAgentPresentation.ts'

export type FailureRecovery = 'models' | 'retry' | 'setup'

export interface FailureDiagnosis {
  /** i18n key for a recognized reason; null keeps the raw message as the reason. */
  key: string | null
  /** Stable machine code when the error is structured as `CODE\\ndetail`. */
  code: string | null
  /** Concrete reason shown on the card. The copyable message also includes the code. */
  detail: string
  message: string
  recovery: FailureRecovery
}

/** Maps a runtime error message to its reason and a recovery category. */
export function diagnoseFailure(message: string): FailureDiagnosis {
  const { raw, code, reason, recovery } = agentFailure(message)
  return {
    key: reason ? null : recovery?.messageKey ?? null,
    code,
    detail: reason || raw,
    message: raw,
    recovery: recovery?.actions.includes('models') ? 'models'
      : recovery && !recovery.actions.includes('retry') ? 'setup' : 'retry',
  }
}

export function failureReason(diagnosis: FailureDiagnosis, t: (key: string) => string): string {
  return diagnosis.key ? t(diagnosis.key) : diagnosis.detail || diagnosis.message || t('transcript.failed')
}

export function failureSuggestionKey(recovery: FailureRecovery): string {
  switch (recovery) {
    case 'models': return 'chat.failure.suggestionModels'
    case 'setup': return 'chat.failure.suggestionSetup'
    case 'retry': return 'chat.failure.suggestionRetry'
  }
}
