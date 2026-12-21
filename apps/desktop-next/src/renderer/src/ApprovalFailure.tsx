import { useTranslation } from 'react-i18next'

/** Inline failure state for approval decisions that were not delivered; the card stays actionable. */
export function ApprovalFailure({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation()
  return (
    <div className="approval-failure">
      <span role="alert">{t('permission.card.submitFailed')}</span>
      <button type="button" onClick={onRetry}>{t('permission.card.retry')}</button>
    </div>
  )
}
