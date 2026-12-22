import { useTranslation } from 'react-i18next'
import type { RecoveredLocalTask } from './sessionRecoveryPresentation'

export function SessionRecoveryBanner({
  interrupted,
  currentTaskId,
  onOpen,
  onDismiss,
}: {
  interrupted: RecoveredLocalTask[]
  currentTaskId: string | null
  onOpen: (task: RecoveredLocalTask) => void
  onDismiss: () => void
}) {
  const { t } = useTranslation()
  if (!interrupted.length) return null
  return (
    <section className="session-recovery-banner" role="status" aria-label={t('sessionRecovery.title', { count: interrupted.length })}>
      <div className="session-recovery-copy">
        <strong>{t('sessionRecovery.title', { count: interrupted.length })}</strong>
        <span>{t('sessionRecovery.description')}</span>
      </div>
      <div className="session-recovery-actions">
        {interrupted.slice(0, 3).map(task => (
          <button
            key={task.id}
            type="button"
            className={`btn recovery-task${currentTaskId === task.id ? ' is-current' : ''}`}
            aria-label={t('sessionRecovery.openTaskAria', { title: task.title })}
            title={task.title}
            onClick={() => onOpen(task)}
          >
            {t('sessionRecovery.openTask', { title: task.title })}
          </button>
        ))}
        {interrupted.length > 3 && (
          <span className="recovery-more">{t('sessionRecovery.more', { count: interrupted.length - 3 })}</span>
        )}
        <button
          type="button"
          className="btn btn-ghost recovery-dismiss"
          aria-label={t('sessionRecovery.dismissAria')}
          onClick={onDismiss}
        >
          {t('sessionRecovery.dismiss')}
        </button>
      </div>
    </section>
  )
}