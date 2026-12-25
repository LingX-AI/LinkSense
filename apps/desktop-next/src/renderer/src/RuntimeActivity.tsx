import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { NetworkIcon, TriangleAlertIcon } from 'lucide-react'
import type { Part } from '../../shared/protocol'
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace'
import { activitySummary } from './runtimePresentation'

export const RuntimeActivity = memo(function RuntimeActivity({ parts }: { parts: Part[] }) {
  const { t } = useTranslation()
  const { agents, running, additional, errors } = activitySummary(parts)
  if (!agents.length && !additional && !errors) return null
  return (
    <div className="runtime-activity grid gap-2 min-w-0 text-[13px] text-muted">
      {agents.length > 0 && (
        <TraceCollapsible className="runtime-agents">
          <TraceCollapsibleTrigger type="button" className="runtime-agents-trigger w-full min-h-[30px] hover:text-ink">
            <TraceLine status={running > 0 ? 'running' : undefined}>
              <TraceIcon>
                <NetworkIcon size={16} />
              </TraceIcon>
              <TraceTitle>
                {t('chat.runtime.summary', {
                  agents: t('chat.runtime.agents', { count: agents.length }),
                  running: t('chat.runtime.running', { count: running }),
                })}
              </TraceTitle>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="runtime-agents-body">
            <ul className="runtime-agent-list grid gap-0.5 m-0 [list-style:none]">
              {agents.map(agent => (
                <li
                  key={agent.id}
                  className="runtime-agent min-w-0"
                  data-depth={agent.depth}
                  style={agent.depth ? { marginInlineStart: agent.depth * 14 } : undefined}
                >
                  <TraceCollapsible className="runtime-agent-details">
                    <TraceCollapsibleTrigger
                      type="button"
                      className="runtime-agent-trigger w-full py-1.5 [overflow-wrap:anywhere]"
                    >
                      <TraceLine
                        status={agent.state === 'started' || agent.state === 'updated' ? 'running' : undefined}
                        className="runtime-agent-line w-full flex-wrap items-baseline gap-x-2.5 gap-y-1"
                      >
                        <TraceTitle className="runtime-agent-name text-ink">
                          {agent.label ?? t('transcript.subtask')}
                        </TraceTitle>
                        {agent.model && (
                          <small className="runtime-agent-model text-subtle text-[11.5px]" translate="no">
                            {agent.model}
                          </small>
                        )}
                        <span className="runtime-agent-status ms-auto text-xs" data-state={agent.state}>
                          {t(agent.state === 'interrupted' ? 'transcript.interrupted' : 'chat.message.toolStatus.' + agent.state)}
                        </span>
                      </TraceLine>
                    </TraceCollapsibleTrigger>
                    <TraceCollapsibleContent className="runtime-agent-body">
                      {agent.activities.length > 0 ? (
                        <ul className="runtime-agent-activity-list grid gap-0.5 m-0 [list-style:none]">
                          {agent.activities.map((activity, index) => (
                            <li
                              key={`${activity.kind}:${index}`}
                              className="runtime-agent-activity text-xs text-muted"
                              data-kind={activity.kind}
                            >
                              <TraceLine
                                status={activity.kind === 'failed' ? 'error' : activity.kind === 'started' || activity.kind === 'updated' ? 'running' : undefined}
                              >
                                <TraceTitle className="whitespace-normal [overflow-wrap:anywhere]">
                                  {t(`chat.runtime.activity.${activity.kind}`)}
                                </TraceTitle>
                              </TraceLine>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="runtime-agent-empty m-0 text-xs text-subtle">{t('chat.runtime.noActivity')}</p>
                      )}
                    </TraceCollapsibleContent>
                  </TraceCollapsible>
                </li>
              ))}
            </ul>
          </TraceCollapsibleContent>
        </TraceCollapsible>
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
