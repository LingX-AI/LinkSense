import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react'
import { diagnoseFailure, failureReason, failureSuggestionKey } from './failureDiagnosis'
import { Button } from '@/components/ui/button'
import { CodeBlock, CodeBlockContent, CodeBlockCopyButton } from '@/components/ui/code-block'

/** Structured failure block: localized reason fallback, recovery hint, and expandable technical details. */
export function FailureNotice({ message, onManageModels }: {
  message?: string | null
  onManageModels?: () => void
}) {
  const { t } = useTranslation()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const text = message?.trim() ?? ''
  const diagnosis = text ? diagnoseFailure(text) : null
  const reason = diagnosis ? failureReason(diagnosis, t) : t('transcript.failed')
  const recovery = diagnosis?.recovery ?? 'retry'
  const details = diagnosis?.message !== reason ? diagnosis?.message : undefined
  return (
    <div className="msg-error failure-notice flex flex-wrap items-center gap-x-2.5 gap-y-1 p-2 px-3 rounded-[var(--r-sm)] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] text-danger text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere]" role="alert">
      <span className="failure-reason flex-[1_1_100%] min-w-0 font-medium">{reason}</span>
      <span className="failure-suggestion flex-[1_1_200px] min-w-0 text-muted text-xs leading-[1.5] whitespace-normal">{t(failureSuggestionKey(recovery))}</span>
      {recovery === 'models' && onManageModels && (
        <Button bare type="button" className="failure-action flex-none min-h-[26px] px-[9px] py-0.5 rounded-[var(--r-sm)] bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] hover:bg-[color-mix(in_srgb,var(--danger)_20%,transparent)] text-danger font-[inherit] text-[12px] font-medium cursor-pointer" onClick={onManageModels}>{t('chat.model.manage')}</Button>
      )}
      {details && (
        <div className="failure-details flex-[1_1_100%] min-w-0 flex flex-col items-start gap-1.5">
          <div className="failure-details-head flex w-full items-center justify-between gap-2">
            <button
              type="button"
              className="failure-details-toggle inline-flex items-center gap-1 border-0 bg-transparent p-0 text-muted hover:text-ink text-[11.5px] leading-4 cursor-pointer font-[inherit]"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen(open => !open)}
            >
              {detailsOpen ? <ChevronDownIcon size={12} aria-hidden="true" /> : <ChevronRightIcon size={12} aria-hidden="true" />}
              <span>{t(detailsOpen ? 'chat.failure.hideDetails' : 'chat.failure.showDetails')}</span>
            </button>
            {detailsOpen && (
              <CodeBlockCopyButton
                value={details}
                copyLabel={t('chat.failure.copyDetails')}
                copiedLabel={t('markdown.copied')}
                className="failure-details-copy size-6 rounded-[var(--r-sm)] text-muted hover:bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] hover:text-danger"
              />
            )}
          </div>
          {detailsOpen && (
            <CodeBlock variant="destructive" size="sm" className="failure-details-code w-full whitespace-normal">
              <CodeBlockContent wrap className="failure-details-content px-3 py-2.5 text-[11.5px] leading-[18px] font-mono whitespace-pre-wrap">{details}</CodeBlockContent>
            </CodeBlock>
          )}
        </div>
      )}
    </div>
  )
}
