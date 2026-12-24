import { useTranslation } from 'react-i18next'
import type { RecoveredLocalTask } from './sessionRecoveryPresentation'
import { Button } from '@/components/ui/button'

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
    <section className="session-recovery-banner flex-none flex items-center justify-between max-[900px]:items-start max-[900px]:flex-col gap-3 px-4 py-[9px] border-b border-divider bg-[color-mix(in_srgb,var(--bg-elevated)_72%,var(--bg-selected))] text-ink text-[12.5px]" role="status" aria-label={t('sessionRecovery.title', { count: interrupted.length })}>
      <div className="session-recovery-copy flex flex-col gap-0.5 min-w-0">
        <strong className="font-medium">{t('sessionRecovery.title', { count: interrupted.length })}</strong>
        <span className="text-muted leading-[1.4]">{t('sessionRecovery.description')}</span>
      </div>
      <div className="session-recovery-actions flex items-center justify-end max-[900px]:justify-start flex-wrap gap-1.5 min-w-0">
        {interrupted.slice(0, 3).map(task => (
          <Button bare
            key={task.id}
            type="button"
            className={`btn recovery-task max-w-[220px] overflow-hidden text-ellipsis whitespace-nowrap${currentTaskId === task.id ? ' is-current' : ''}`}
            aria-label={t('sessionRecovery.openTaskAria', { title: task.title })}
            onClick={() => onOpen(task)}
          >
            {t('sessionRecovery.openTask', { title: task.title })}
          </Button>
        ))}
        {interrupted.length > 3 && (
          <span className="recovery-more text-subtle whitespace-nowrap">{t('sessionRecovery.more', { count: interrupted.length - 3 })}</span>
        )}
        <Button
          type="button"
          variant="ghost"
          className="recovery-dismiss text-muted"
          aria-label={t('sessionRecovery.dismissAria')}
          onClick={onDismiss}
        >
          {t('sessionRecovery.dismiss')}
        </Button>
      </div>
    </section>
  )
}