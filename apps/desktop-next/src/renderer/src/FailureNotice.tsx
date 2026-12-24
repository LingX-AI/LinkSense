import { useTranslation } from 'react-i18next'
import { diagnoseFailure, failureReason, failureSuggestionKey } from './failureDiagnosis'
import { Button } from '@/components/ui/button'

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
    <div className="msg-error failure-notice flex flex-wrap items-center gap-x-2.5 gap-y-1 p-2 px-3 rounded-[var(--r-sm)] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] text-danger text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere]" role="alert">
      <span className="failure-reason flex-[1_1_100%] min-w-0 font-medium">{reason}</span>
      <span className="failure-suggestion flex-[1_1_200px] min-w-0 text-muted text-xs leading-[1.5] whitespace-normal">{t(failureSuggestionKey(recovery))}</span>
      {recovery === 'models' && onManageModels && (
        <Button bare type="button" className="failure-action flex-none min-h-[26px] px-[9px] py-0.5 rounded-[var(--r-sm)] bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] hover:bg-[color-mix(in_srgb,var(--danger)_20%,transparent)] text-danger font-[inherit] text-[12px] font-medium cursor-pointer" onClick={onManageModels}>{t('chat.model.manage')}</Button>
      )}
    </div>
  )
}
