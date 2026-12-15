import { ArrowDown, ArrowUp, Bot, Cpu, Folder, Gauge } from 'lucide-react'
import { memo, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ConversationSessionStats } from '@linksense/shared'
import type { AgentEvent, AgentId, Message } from '../../shared/protocol'
import { ContextUsageIndicator } from './ContextUsageIndicator'
import type { ContextUsage } from './contextUsage'
import { selectSessionFooterStats, type SessionFooterStats } from './session-footer-stats'
import './sessionFooter.css'

interface FooterIdentity {
  agentName?: string | null
  project: string | null
  projectHint?: string | null
  modelName?: string | null
  catalogWindow?: number | null
  context?: ContextUsage | null
  onOpenUsage?: () => void
}

function IdentityReading({ icon, name, value, hint, className }: {
  icon: ReactNode; name: string; value: string; hint?: string | null; className?: string
}) {
  return (
    <span className={`session-footer-identity-reading${className ? ` ${className}` : ''}`}
      title={hint ? `${name} · ${value}\n${hint}` : `${name} · ${value}`}>
      {icon}<span className="context-usage-sr">{name} </span><bdi>{value}</bdi>
    </span>
  )
}

export const SessionFooter = memo(function SessionFooter({
  agentName, project, projectHint, modelName, catalogWindow, context, onOpenUsage, stats,
}: FooterIdentity & { stats?: SessionFooterStats | null }) {
  const { t, i18n } = useTranslation()
  const numbers = useMemo(() => new Intl.NumberFormat(i18n.language, { notation: 'compact', maximumFractionDigits: 1 }), [i18n.language])
  const exactNumbers = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language])
  const speedNumbers = useMemo(() => new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 }), [i18n.language])
  const tokens = stats?.tokens
  const speed = stats?.tokensPerSecond
  const speedText = speed != null ? t('sessionFooter.rate', { amount: speedNumbers.format(speed) }) : '—'
  const tokenSummary = tokens ? t('sessionFooter.tokenSummary', {
    input: exactNumbers.format(tokens.input), output: exactNumbers.format(tokens.output),
  }) : t('sessionFooter.tokensUnavailable')

  return (
    <footer className="session-footer" role="region" aria-label={t('sessionFooter.title')}>
      <div className="session-footer-identity">
        <IdentityReading icon={<Bot size={13} aria-hidden="true" />} name={t('sessionFooter.agent')}
          value={agentName || t('sessionFooter.agentUnknown')} className={agentName ? 'session-agent' : undefined} />
        <IdentityReading icon={<Folder size={13} aria-hidden="true" />} name={t('sessionFooter.project')}
          value={project || t('nav.noProject')} hint={projectHint} />
        <IdentityReading icon={<Cpu size={13} aria-hidden="true" />} name={t('chat.model.label')}
          value={modelName || t('sessionFooter.modelUnknown')} className="session-footer-model" />
      </div>
      <div className="session-footer-measurements">
        <span className="session-footer-reading session-footer-speed"
          title={speed != null ? t('sessionFooter.speedSummary', { rate: speedText }) : t('sessionFooter.speedUnavailable')}>
          <Gauge size={13} aria-hidden="true" />
          <span className="context-usage-sr">{speed != null
            ? t('sessionFooter.speedSummary', { rate: speedText }) : t('sessionFooter.speedUnavailable')}</span>
          <bdi aria-hidden="true">{speedText}</bdi>
        </span>
        <span className="session-footer-reading session-footer-tokens" title={tokenSummary}>
          <span className="context-usage-sr">{tokenSummary}</span>
          <span aria-hidden="true"><ArrowUp size={12} />{tokens ? numbers.format(tokens.input) : '—'}</span>
          <span aria-hidden="true"><ArrowDown size={12} />{tokens ? numbers.format(tokens.output) : '—'}</span>
        </span>
        <ContextUsageIndicator usage={context} catalogWindow={catalogWindow} onOpenUsage={onOpenUsage} />
      </div>
    </footer>
  )
})

export function LocalSessionFooter({ taskId, agent, messages, backgroundEvents, ...identity }: FooterIdentity & {
  taskId: string | null
  agent: AgentId | null
  messages: readonly Message[]
  backgroundEvents: readonly AgentEvent[]
}) {
  const settled = messages.findLast(message => message.role === 'assistant' && message.status !== 'streaming')
  const backgroundUsage = agent === 'codex' ? backgroundEvents.findLast(event =>
    event.task_id === taskId && event.agent === agent && event.kind === 'usage.updated') : undefined
  const [reading, setReading] = useState<{ taskId: string; agent: AgentId; stats: SessionFooterStats } | null>(null)
  const collect = useEffectEvent(() => {
    if (taskId && agent && (settled || backgroundUsage)) {
      setReading({ taskId, agent, stats: selectSessionFooterStats(messages, taskId, agent, backgroundUsage) })
    } else {
      setReading(null)
    }
  })
  useEffect(() => {
    collect()
  }, [taskId, agent, settled, messages.length, backgroundUsage])

  const stats = reading?.taskId === taskId && reading?.agent === agent ? reading?.stats : null
  return <SessionFooter {...identity} stats={stats} />
}

export function useCloudSessionStats(id: string | null, account: string | null, enabled: boolean, running: boolean) {
  const scope = id && account ? `${account}:${id}` : null
  const observed = useRef<string | null>(null)
  const [result, setResult] = useState<{ scope: string; stats: ConversationSessionStats | null } | null>(null)
  useEffect(() => {
    if (!enabled || !scope || !id || !account || (running && observed.current === scope)) return
    let active = true
    void window.linksense.linksenseCloudSessionStats(id, account).then(stats => {
      if (!active) return
      observed.current = scope
      setResult({ scope, stats })
    }, () => {
      // Optional read. A usage request can never block the conversation.
    })
    return () => { active = false }
  }, [enabled, scope, id, account, running])
  return result?.scope === scope ? result.stats : null
}
