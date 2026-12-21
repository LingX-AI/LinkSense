import { useTranslation } from 'react-i18next'
import { diagnoseFailure, failureReason, failureSuggestionKey } from './failureDiagnosis'

/** Structured failure block: localized reason, recovery hint, and a settings shortcut when actionable. */
export function FailureNotice({ message, onManageModels }: {
  message?: string | null
  onManageModels?: () => void
}) {
  const { t } = useTranslation()
  const text = message?.trim()
  const diagnosis = text ? diagnoseFailure(text) : null
  const reason = diagnosis ? failureReason(diagnosis, t) : t('transcript.failed')
  const recovery = diagnosis?.recovery ?? 'retry'
  return (
    <div className="msg-error failure-notice" role="alert">
      <span className="failure-reason">{reason}</span>
      <span className="failure-suggestion">{t(failureSuggestionKey(recovery))}</span>
      {recovery === 'models' && onManageModels && (
        <button type="button" className="failure-action" onClick={onManageModels}>{t('chat.model.manage')}</button>
      )}
    </div>
  )
}
