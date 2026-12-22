import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import {
  BellOff,
  BellRing,
  CheckCircle2,
  ChevronRight,
  MessageCircleQuestion,
  ShieldAlert,
  X,
} from 'lucide-react'
import {
  attentionKinds,
  summarizeAttention,
  type AttentionItem,
  type AttentionKind,
  type AttentionPreferences,
} from '../../shared/attention-center'
import './attentionCenter.css'

export function AttentionCenterDialog({
  items,
  preferences,
  onClose,
  onOpen,
  onToggleTaskMute,
  onToggleProjectMute,
  onToggleKind,
  onClearMutes,
}: {
  items: readonly AttentionItem[]
  preferences: AttentionPreferences
  onClose: () => void
  onOpen: (item: AttentionItem) => void
  onToggleTaskMute: (taskId: string) => void
  onToggleProjectMute: (projectId: string) => void
  onToggleKind: (kind: AttentionKind) => void
  onClearMutes: () => void
}) {
  const { t, i18n } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const counts = useMemo(() => summarizeAttention(items), [items])
  const projectNames = useMemo(() => new Map(
    items.flatMap(item => item.projectId ? [[item.projectId, item.projectName ?? item.projectId] as const] : []),
  ), [items])
  const taskTitles = useMemo(() => new Map(items.map(item => [item.taskId, item.title])), [items])

  useLayoutEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const dateFormatter = useMemo(() => new Intl.DateTimeFormat(i18n.language, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }), [i18n.language])

  const kindLabel = (kind: AttentionKind) => t(`attentionCenter.kind.${kind}`)
  const mutedCount = preferences.mutedTaskIds.length + preferences.mutedProjectIds.length +
    preferences.mutedKinds.length
  const label = t('attentionCenter.title')

  return createPortal(
    <dialog
      className="attention-center-dialog"
      aria-label={label}
      ref={dialog}
      onCancel={event => { event.preventDefault(); onClose() }}
      onClick={event => { if (event.target === event.currentTarget) onClose() }}
    >
      <header className="attention-center-head">
        <div>
          <h2>{label}</h2>
          <p>{t('attentionCenter.subtitle')}</p>
        </div>
        <button
          type="button"
          className="icon-btn small"
          aria-label={t('attentionCenter.close')}
          onClick={onClose}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </header>

      <div className="attention-center-categories" role="group" aria-label={t('attentionCenter.categories')}>
        <span className="attention-center-categories-label">{t('attentionCenter.categories')}</span>
        {attentionKinds.map(kind => {
          const enabled = !preferences.mutedKinds.includes(kind)
          return (
            <label key={kind} className={`attention-center-category${enabled ? ' is-enabled' : ''}`}>
              <input
                type="checkbox"
                checked={enabled}
                onChange={() => onToggleKind(kind)}
              />
              <span>{kindLabel(kind)}</span>
            </label>
          )
        })}
      </div>

      <div className="attention-center-list">
        {items.length === 0 ? (
          <div className="attention-center-empty">
            <CheckCircle2 size={26} aria-hidden="true" />
            <strong>{t('attentionCenter.emptyTitle')}</strong>
            <p>{counts.total === 0 && mutedCount > 0
              ? t('attentionCenter.emptyAllMuted')
              : t('attentionCenter.emptyBody')}</p>
          </div>
        ) : items.map(item => {
          const Icon = item.kind === 'approval'
            ? ShieldAlert
            : item.kind === 'question'
              ? MessageCircleQuestion
              : item.kind === 'waiting'
                ? BellRing
                : CheckCircle2
          return (
            <article key={item.id} className={`attention-center-item is-${item.kind}`}>
              <span className="attention-center-icon" aria-hidden="true"><Icon size={16} /></span>
              <div className="attention-center-main">
                <div className="attention-center-title">
                  <span className={`attention-center-kind is-${item.kind}`}>{kindLabel(item.kind)}</span>
                  <strong>{item.title}</strong>
                  {item.updatedAt && (
                    <time dateTime={item.updatedAt}>
                      {dateFormatter.format(new Date(item.updatedAt))}
                    </time>
                  )}
                </div>
                {item.detail && <p className="attention-center-detail">{item.detail}</p>}
                <div className="attention-center-meta">
                  <span>{t(`attentionCenter.source.${item.source}`)}</span>
                  {item.projectName && <span>{item.projectName}</span>}
                </div>
              </div>
              <div className="attention-center-actions">
                <button
                  type="button"
                  className="attention-center-open"
                  onClick={() => onOpen(item)}
                >
                  {t('attentionCenter.openTask')}
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-btn small"
                  title={t('attentionCenter.muteTask')}
                  aria-label={t('attentionCenter.muteTask')}
                  onClick={() => onToggleTaskMute(item.taskId)}
                >
                  <BellOff size={14} aria-hidden="true" />
                </button>
                {item.projectId && (
                  <button
                    type="button"
                    className="icon-btn small"
                    title={t('attentionCenter.muteProject')}
                    aria-label={t('attentionCenter.muteProject')}
                    onClick={() => onToggleProjectMute(item.projectId as string)}
                  >
                    <span className="attention-center-mute-project" aria-hidden="true">P</span>
                  </button>
                )}
              </div>
            </article>
          )
        })}
      </div>

      {mutedCount > 0 && (
        <footer className="attention-center-muted">
          <div className="attention-center-muted-head">
            <span>{t('attentionCenter.mutedTitle')}</span>
            <button type="button" className="attention-center-clear" onClick={onClearMutes}>
              {t('attentionCenter.clearMutes')}
            </button>
          </div>
          <div className="attention-center-muted-chips">
            {preferences.mutedKinds.map(kind => (
              <button key={`kind:${kind}`} type="button" onClick={() => onToggleKind(kind)}>
                {kindLabel(kind)} · {t('attentionCenter.unmute')}
              </button>
            ))}
            {preferences.mutedTaskIds.map(taskId => (
              <button key={`task:${taskId}`} type="button" onClick={() => onToggleTaskMute(taskId)}>
                {taskTitles.get(taskId) ?? taskId} · {t('attentionCenter.unmute')}
              </button>
            ))}
            {preferences.mutedProjectIds.map(projectId => (
              <button key={`project:${projectId}`} type="button" onClick={() => onToggleProjectMute(projectId)}>
                {projectNames.get(projectId) ?? projectId} · {t('attentionCenter.unmute')}
              </button>
            ))}
          </div>
        </footer>
      )}
    </dialog>,
    document.body,
  )
}