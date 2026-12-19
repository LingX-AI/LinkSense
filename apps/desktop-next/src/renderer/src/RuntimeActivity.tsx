import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRightIcon, NetworkIcon, TriangleAlertIcon } from 'lucide-react'
import type { Part } from '../../shared/protocol'
import { activitySummary } from './runtimePresentation'

export const RuntimeActivity = memo(function RuntimeActivity({ parts }: { parts: Part[] }) {
  const { t } = useTranslation()
  const { agents, running, additional, errors } = activitySummary(parts)
  if (!agents.length && !additional && !errors) return null
  return (
    <div className="runtime-activity">
      {agents.length > 0 && (
        <details className="runtime-agents">
          <summary>
            <NetworkIcon size={16} aria-hidden="true" />
            {t('chat.runtime.summary', {
              agents: t('chat.runtime.agents', { count: agents.length }),
              running: t('chat.runtime.running', { count: running }),
            })}
            <ChevronRightIcon size={14} className="tool-caret" aria-hidden="true" />
          </summary>
          <ul>
            {agents.map(agent => (
              <li key={agent.id} className="runtime-agent">
                <span>{agent.label ?? t('transcript.subtask')}</span>
                {agent.model && <small translate="no">{agent.model}</small>}
                <span className="runtime-agent-status" data-state={agent.state}>
                  {t(agent.state === 'interrupted' ? 'transcript.interrupted' : 'chat.message.toolStatus.' + agent.state)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {additional > 0 && <span>{t('chat.runtime.additional', { count: additional })}</span>}
      {errors > 0 && (
        <div className="msg-error" role="status">
          <TriangleAlertIcon size={15} aria-hidden="true" /> {t('transcript.runtimeError')}
        </div>
      )}
    </div>
  )
})
