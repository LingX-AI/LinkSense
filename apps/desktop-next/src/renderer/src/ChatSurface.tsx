import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

interface Props {
  /** Transcript content. The parent owns messages, streaming and approvals. */
  thread: ReactNode
  /** Persistent background work summary rendered above the composer. */
  aboveComposer?: ReactNode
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
  aboveComposer,
  composer,
  draft = false,
  className,
  ariaLabel,
}: Props) {
  const { t } = useTranslation()
  return (
    <section
      className={`chat-workspace${className ? ` ${className}` : ''}`}
      aria-label={ariaLabel ?? t('chat.surfaceAria')}
    >
      <div className={`chat-view${draft ? ' is-draft' : ''}`}>
        <div className="chat-stage">{thread}</div>
        {aboveComposer}
        {composer}
      </div>
    </section>
  )
}
