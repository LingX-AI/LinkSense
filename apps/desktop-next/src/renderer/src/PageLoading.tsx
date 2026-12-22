import { useTranslation } from 'react-i18next'

/** Quiet status placeholder shown while a code-split screen chunk loads. */
export function PageLoading() {
  const { t } = useTranslation()
  return (
    <div className="page-loading" role="status" aria-live="polite">
      {t('app.pageLoading')}
    </div>
  )
}