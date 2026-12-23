import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

interface Props {
  /** Transcript content. The parent owns messages, streaming and approvals. */
  thread: ReactNode
  /** Composer for the current execution backend. */
  composer?: ReactNode
  /** Center the opening prompt and composer together for a new task. */
  draft?: boolean
  className?: string
  ariaLabel?: string
}

/** Shared chat layout for local and cloud task backends. */
export function ChatSurface({
  thread,
  composer,
  draft = false,
  className,
  ariaLabel,
}: Props) {
  const { t } = useTranslation()
  return (
    <section
      className={`chat-workspace min-w-0 min-h-0 flex flex-col${className ? ` ${className}` : ''}`}
      aria-label={ariaLabel ?? t('chat.surfaceAria')}
    >
      <div className={`chat-view flex-1 min-h-0 flex flex-col${draft ? ' is-draft' : ''}`}>
        <div className="chat-stage flex-1 min-h-0 flex relative">{thread}</div>
        {composer}
      </div>
    </section>
  )
}
