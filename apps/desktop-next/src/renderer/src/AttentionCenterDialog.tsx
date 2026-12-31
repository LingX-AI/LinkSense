import { useMemo } from 'react'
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
import { Button, IconButton } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Checkbox } from '@/components/ui/checkbox'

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
  const counts = useMemo(() => summarizeAttention(items), [items])
  const projectNames = useMemo(() => new Map(
    items.flatMap(item => item.projectId ? [[item.projectId, item.projectName ?? item.projectId] as const] : []),
  ), [items])
  const taskTitles = useMemo(() => new Map(items.map(item => [item.taskId, item.title])), [items])

  const dateFormatter = useMemo(() => new Intl.DateTimeFormat(i18n.language, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }), [i18n.language])

  const kindLabel = (kind: AttentionKind) => t(`attentionCenter.kind.${kind}`)
  const mutedCount = preferences.mutedTaskIds.length + preferences.mutedProjectIds.length +
    preferences.mutedKinds.length
  const label = t('attentionCenter.title')

  return (
    <Dialog open onOpenChange={next => { if (!next) onClose() }}>
      <DialogContent
        bare
        showCloseButton={false}
        aria-label={label}
        overlayClassName="bg-[rgb(12_26_55_/_22%)]"
        className="attention-center-dialog z-50 fixed inset-0"
      >
      <header className="attention-center-head">
        <div>
          <h2>{label}</h2>
          <p>{t('attentionCenter.subtitle')}</p>
        </div>
        <IconButton size="small"
          type="button"
          aria-label={t('attentionCenter.close')}
          onClick={onClose}
        >
          <X size={15} aria-hidden="true" />
        </IconButton>
      </header>

      <div className="attention-center-categories" role="group" aria-label={t('attentionCenter.categories')}>
        <span className="attention-center-categories-label">{t('attentionCenter.categories')}</span>
        {attentionKinds.map(kind => {
          const enabled = !preferences.mutedKinds.includes(kind)
          return (
            <label key={kind} className={`attention-center-category${enabled ? ' is-enabled' : ''}`}>
              <Checkbox
                checked={enabled}
                onCheckedChange={() => onToggleKind(kind)}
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
                <Button bare
                  type="button"
                  className="attention-center-open"
                  onClick={() => onOpen(item)}
                >
                  {t('attentionCenter.openTask')}
                  <ChevronRight size={14} aria-hidden="true" />
                </Button>
                <IconButton size="small"
                  type="button"
                  aria-label={t('attentionCenter.muteTask')}
                  onClick={() => onToggleTaskMute(item.taskId)}
                >
                  <BellOff size={14} aria-hidden="true" />
                </IconButton>
                {item.projectId && (
                  <IconButton size="small"
                    type="button"
                    aria-label={t('attentionCenter.muteProject')}
                    onClick={() => onToggleProjectMute(item.projectId as string)}
                  >
                    <span className="attention-center-mute-project" aria-hidden="true">P</span>
                  </IconButton>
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
            <Button bare type="button" className="attention-center-clear" onClick={onClearMutes}>
              {t('attentionCenter.clearMutes')}
            </Button>
          </div>
          <div className="attention-center-muted-chips">
            {preferences.mutedKinds.map(kind => (
              <Button bare key={`kind:${kind}`} type="button" onClick={() => onToggleKind(kind)}>
                {kindLabel(kind)} · {t('attentionCenter.unmute')}
              </Button>
            ))}
            {preferences.mutedTaskIds.map(taskId => (
              <Button bare key={`task:${taskId}`} type="button" onClick={() => onToggleTaskMute(taskId)}>
                {taskTitles.get(taskId) ?? taskId} · {t('attentionCenter.unmute')}
              </Button>
            ))}
            {preferences.mutedProjectIds.map(projectId => (
              <Button bare key={`project:${projectId}`} type="button" onClick={() => onToggleProjectMute(projectId)}>
                {projectNames.get(projectId) ?? projectId} · {t('attentionCenter.unmute')}
              </Button>
            ))}
          </div>
        </footer>
      )}
      </DialogContent>
    </Dialog>
  )
}