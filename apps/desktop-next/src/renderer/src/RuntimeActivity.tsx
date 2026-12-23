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
    <div className="runtime-activity grid gap-2 min-w-0 text-[13px] text-muted">
      {agents.length > 0 && (
        <details className="runtime-agents">
          <summary className="flex items-center gap-2 min-h-[30px] cursor-pointer hover:text-ink focus-visible:outline-2 focus-visible:outline-muted">
            <NetworkIcon size={16} aria-hidden="true" />
            {t('chat.runtime.summary', {
              agents: t('chat.runtime.agents', { count: agents.length }),
              running: t('chat.runtime.running', { count: running }),
            })}
            <ChevronRightIcon size={14} className="tool-caret" aria-hidden="true" />
          </summary>
          <ul className="runtime-agent-list mt-1 ml-[7px] ps-4 border-s border-edge">
            {agents.map(agent => (
              <li
                key={agent.id}
                className="runtime-agent min-w-0"
                data-depth={agent.depth}
                style={agent.depth ? { marginInlineStart: agent.depth * 14 } : undefined}
              >
                <details className="runtime-agent-details">
                  <summary className="flex flex-wrap gap-x-2.5 gap-y-1 items-baseline py-1.5 [list-style:none] cursor-pointer [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-muted">
                    <span className="runtime-agent-name text-ink">{agent.label ?? t('transcript.subtask')}</span>
                    {agent.model && <small className="runtime-agent-model text-subtle text-[11.5px]" translate="no">{agent.model}</small>}
                    <span className="runtime-agent-status ms-auto text-xs" data-state={agent.state}>
                      {t(agent.state === 'interrupted' ? 'transcript.interrupted' : 'chat.message.toolStatus.' + agent.state)}
                    </span>
                    <ChevronRightIcon size={13} className="tool-caret" aria-hidden="true" />
                  </summary>
                  {agent.activities.length > 0 ? (
                    <ul className="runtime-agent-activity-list grid gap-0.5 mt-0 mb-1 ml-[7px] ps-4 border-s border-edge [list-style:none]">
                      {agent.activities.map((activity, index) => (
                        <li
                          key={`${activity.kind}:${index}`}
                          className="runtime-agent-activity text-xs text-muted"
                          data-kind={activity.kind}
                        >
                          {t(`chat.runtime.activity.${activity.kind}`)}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="runtime-agent-empty m-0 mb-1.5 ml-[23px] text-xs text-subtle">{t('chat.runtime.noActivity')}</p>
                  )}
                </details>
              </li>
            ))}
          </ul>
        </details>
      )}
      {additional > 0 && <span>{t('chat.runtime.additional', { count: additional })}</span>}
      {errors > 0 && (
        <div className="msg-error p-2 px-3 rounded-[var(--r-sm)] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] text-danger text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere]" role="status">
          <TriangleAlertIcon size={15} aria-hidden="true" /> {t('transcript.runtimeError')}
        </div>
      )}
    </div>
  )
})
