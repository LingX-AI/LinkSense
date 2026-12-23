import { useTranslation } from 'react-i18next'

/** Quiet status placeholder shown while a code-split screen chunk loads. */
export function PageLoading() {
  const { t } = useTranslation()
  return (
    <div className="page-loading flex-1 min-w-0 min-h-0 flex items-center justify-center p-6 text-muted text-[13px]" role="status" aria-live="polite">
      {t('app.pageLoading')}
    </div>
  )
}