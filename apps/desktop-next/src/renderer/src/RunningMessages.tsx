import { ArrowUp, ChevronDown, Clock3, CornerUpRight, ListPlus, Undo2 } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { RunningMessageAction } from '../../shared/linksense'
import { Menu } from './Menu'
import { Button, IconButton } from '@/components/ui/button'

export function RunningMessageMenu({ disabled, canSteer, onSend }: {
  disabled: boolean
  canSteer: boolean
  onSend: (action: RunningMessageAction) => void
}) {
  const { t } = useTranslation()
  return <Menu
    className="running-message-menu"
    plain
    align="end"
    popoverClassName="w-[min(256px,var(--available-width,95vw))] [&_.popover-item-label]:whitespace-normal"
    triggerClassName="running-message-trigger"
    trigger={<ChevronDown size={14} aria-hidden="true" />}
    disabled={disabled}
    ariaLabel={t('runningMessages.sendOptions')}
    entries={[
      {
        id: 'queue',
        label: t('runningMessages.queue'),
        description: t('runningMessages.queueDescription'),
        icon: <ListPlus size={15} aria-hidden="true" />,
        onSelect: () => onSend('queue'),
      },
      {
        id: 'steer',
        label: t('runningMessages.steer'),
        description: t(canSteer ? 'runningMessages.steerDescription' : 'runningMessages.steerUnavailable'),
        icon: <CornerUpRight size={15} aria-hidden="true" />,
        disabled: !canSteer,
        onSelect: () => onSend('steer'),
      },
    ]}
  />
}

export interface QueuedMessageItem {
  id: string
  text: string
  attachmentCount: number
  state?: 'paused' | 'blocked' | 'steering'
  canRecall: boolean
}

export function QueuedMessages({ items, disabled, onRecall, onStart }: {
  items: readonly QueuedMessageItem[]
  disabled?: boolean
  onRecall: (id: string) => Promise<void>
  onStart?: (id: string) => Promise<void>
}) {
  const { t } = useTranslation()
  const [acting, setActing] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const listId = useId()
  const action = useRef<string | null>(null)
  if (!items.length) return null

  const run = async (id: string, perform: (id: string) => Promise<void>) => {
    if (action.current !== null) return
    action.current = id
    setActing(id)
    setError(null)
    try {
      await perform(id)
    } catch {
      setError(t('runningMessages.actionFailed'))
    } finally {
      action.current = null
      setActing(null)
    }
  }

  return (
    <section className="queued-messages" aria-label={t('runningMessages.pending')}>
      {items.length > 1 ? <Button bare type="button" className="queued-messages-heading queued-message-toggle"
        aria-expanded={expanded} aria-controls={expanded ? listId : undefined}
        onClick={() => setExpanded(value => !value)}>
        <ChevronDown size={14} aria-hidden="true" />
        {t('runningMessages.pending')} <span className="queued-message-meta">{items.length}</span>
      </Button> : <div className="queued-messages-heading">{t('runningMessages.pending')}</div>}
      {(items.length === 1 || expanded) && <ol id={listId}>
        {items.map((item, index) => {
          const previewId = `${listId}-${item.id}`
          const attachments = item.attachmentCount
            ? t('runningMessages.attachments', { count: item.attachmentCount }) : ''
          return <li key={item.id} className="queued-message" aria-busy={acting === item.id}>
            <Clock3 size={14} aria-hidden="true" />
            <div className="queued-message-copy">
              <span id={previewId} className="queued-message-text">
                {item.text || attachments || t('runningMessages.message', { index: index + 1 })}
              </span>
              {item.text && attachments && <span className="queued-message-meta">{attachments}</span>}
              {item.state && <span className="queued-message-meta">{t(`runningMessages.${item.state}`)}</span>}
            </div>
            {onStart && index === 0 && item.state !== 'steering' && <IconButton size="small"
              type="button" disabled={disabled || acting !== null}
              aria-label={t('runningMessages.startQueued')} aria-describedby={previewId}
              onClick={() => void run(item.id, onStart)}
            ><ArrowUp size={15} aria-hidden="true" /></IconButton>}
            {item.canRecall && <IconButton size="small"
              type="button" disabled={disabled || acting !== null}
              aria-label={t('runningMessages.recall')} aria-describedby={previewId}
              onClick={() => void run(item.id, onRecall)}
            ><Undo2 size={15} aria-hidden="true" /></IconButton>}
          </li>
        })}
      </ol>}
      {error && <p className="composer-hint is-error m-0 text-muted text-xs leading-[1.4] [overflow-wrap:anywhere]" role="alert">{error}</p>}
    </section>
  )
}
