import { useTranslation } from 'react-i18next'
import { diagnoseFailure, failureReason, failureSuggestionKey } from './failureDiagnosis'
import { Button } from '@/components/ui/button'
import { CodeBlockCopyButton } from '@/components/ui/code-block'

export function FailureNotice({ message, onManageModels }: {
  message?: string | null
  onManageModels?: () => void
}) {
  const { t } = useTranslation()
  const text = message?.trim() ?? ''
  const diagnosis = text ? diagnoseFailure(text) : null
  const reason = diagnosis ? failureReason(diagnosis, t) : t('transcript.failed')
  const recovery = diagnosis?.recovery ?? 'retry'
  const reference = diagnosis?.code ?? diagnosis?.message
  return (
    <div className="msg-error failure-notice flex flex-wrap items-center gap-x-2.5 gap-y-1 p-2 px-3 rounded-[var(--r-sm)] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] text-danger text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere]" role="alert">
      <span className="failure-reason flex-[1_1_100%] min-w-0 font-medium">{reason}</span>
      <span className="failure-suggestion flex-[1_1_200px] min-w-0 text-muted text-xs leading-[1.5] whitespace-normal">{t(failureSuggestionKey(recovery))}</span>
      {recovery === 'models' && onManageModels && (
        <Button bare type="button" className="failure-action flex-none min-h-[26px] px-[9px] py-0.5 rounded-[var(--r-sm)] bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] hover:bg-[color-mix(in_srgb,var(--danger)_20%,transparent)] text-danger font-[inherit] text-[12px] font-medium cursor-pointer" onClick={onManageModels}>{t('chat.model.manage')}</Button>
      )}
      {diagnosis && reference && reference !== reason && (
        <div className="failure-details flex-[1_1_100%] min-w-0 flex items-center gap-1.5 text-muted">
          <code className="failure-details-content min-w-0 font-mono text-[11.5px] leading-4">{reference}</code>
          <CodeBlockCopyButton
            value={diagnosis.message}
            copyLabel={t('chat.failure.copyDetails')}
            copiedLabel={t('markdown.copied')}
            className="failure-details-copy size-6 rounded-[var(--r-sm)] text-muted hover:bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] hover:text-danger"
          />
        </div>
      )}
    </div>
  )
}
