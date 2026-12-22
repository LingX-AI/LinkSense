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
          <ul className="runtime-agent-list">
            {agents.map(agent => (
              <li
                key={agent.id}
                className="runtime-agent"
                data-depth={agent.depth}
                style={agent.depth ? { marginInlineStart: agent.depth * 14 } : undefined}
              >
                <details className="runtime-agent-details">
                  <summary>
                    <span className="runtime-agent-name">{agent.label ?? t('transcript.subtask')}</span>
                    {agent.model && <small className="runtime-agent-model" translate="no">{agent.model}</small>}
                    <span className="runtime-agent-status" data-state={agent.state}>
                      {t(agent.state === 'interrupted' ? 'transcript.interrupted' : 'chat.message.toolStatus.' + agent.state)}
                    </span>
                    <ChevronRightIcon size={13} className="tool-caret" aria-hidden="true" />
                  </summary>
                  {agent.activities.length > 0 ? (
                    <ul className="runtime-agent-activity-list">
                      {agent.activities.map((activity, index) => (
                        <li
                          key={`${activity.kind}:${index}`}
                          className="runtime-agent-activity"
                          data-kind={activity.kind}
                        >
                          {t(`chat.runtime.activity.${activity.kind}`)}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="runtime-agent-empty">{t('chat.runtime.noActivity')}</p>
                  )}
                </details>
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
