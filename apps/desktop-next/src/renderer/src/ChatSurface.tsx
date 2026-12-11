import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

interface Props {
  /** Optional titlebar rendered above the transcript. */
  titlebar?: ReactNode
  /** Transcript content. The parent owns messages, streaming and approvals. */
  thread: ReactNode
  /** Composer for the current execution backend. */
  composer?: ReactNode
  /** Local new-chat layout; cloud keeps its own hero centering. */
  draft?: boolean
  className?: string
  ariaLabel?: string
}

/** Shared chat layout for local and cloud task backends. */
export function ChatSurface({
  titlebar,
  thread,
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
      {titlebar}
      <div className={`chat-view${draft ? ' is-draft' : ''}`}>
        <div className="chat-stage">{thread}</div>
        {composer}
      </div>
    </section>
  )
}
