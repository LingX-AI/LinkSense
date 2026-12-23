import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRightIcon, ExternalLinkIcon, NetworkIcon, RotateCwIcon, SquareIcon, SquareTerminalIcon } from 'lucide-react'
import type { DevServerPartData } from '../../shared/dev-server.ts'
import type { StopDevServer } from './devServerPresentation'
import { useDevServerStop } from './devServerPresentation'
import type { ComposerAgentActivity } from './composerActivityPresentation'

interface Props {
  agents: ComposerAgentActivity[]
  devServers: DevServerPartData[]
  attentionCount: number
  runningCount: number
  onOpenUrl?: (url: string) => Promise<void> | void
  onStopDevServer?: StopDevServer
}

function ComposerDevServerRow({ server, onOpenUrl, onStop }: {
  server: DevServerPartData
  onOpenUrl?: (url: string) => Promise<void> | void
  onStop?: StopDevServer
}) {
  const { t } = useTranslation()
  const { stopping, stop } = useDevServerStop(server.id, onStop)
  const open = () => {
    if (!server.url || !onOpenUrl) return
    void Promise.resolve(onOpenUrl(server.url))
  }
  return (
    <li className="composer-activity-row composer-dev-server-row" data-state={server.status}>
      <SquareTerminalIcon size={15} aria-hidden="true" className="composer-activity-icon" />
      <span className="composer-activity-title">{server.title}</span>
      {server.url && (
        <code className="composer-activity-meta" title={server.url}>{server.url}</code>
      )}
      <span className="composer-activity-actions">
        {server.url && onOpenUrl && (
          <button type="button" className="composer-activity-action" onClick={open}>
            <ExternalLinkIcon size={13} aria-hidden="true" />
            {t('chat.devServer.open')}
          </button>
        )}
        {onStop && (
          <button
            type="button"
            className="composer-activity-action composer-activity-stop"
            disabled={stopping}
            onClick={() => void stop()}
          >
            {stopping
              ? <RotateCwIcon size={13} aria-hidden="true" className="composer-activity-spin" />
              : <SquareIcon size={12} aria-hidden="true" />}
            {stopping ? t('chat.composerActivity.stopping') : t('chat.devServer.stop')}
          </button>
        )}
      </span>
    </li>
  )
}

/** Persistent summary of live background work, rendered above local and cloud composers. */
export function ComposerActivityBar({
  agents,
  devServers,
  attentionCount,
  runningCount,
  onOpenUrl,
  onStopDevServer,
}: Props) {
  const { t } = useTranslation()
  const [agentsExpanded, setAgentsExpanded] = useState<boolean | null>(null)
  if (!agents.length && !devServers.length) return null
  const expanded = agentsExpanded ?? (attentionCount > 0 || agents.length <= 3)
  const agentSummary = t('chat.runtime.agents', { count: agents.length })
  return (
    <section className="composer-activity-bar" aria-label={t('chat.composerActivity.region')}>
      {agents.length > 0 && (
        <div className="composer-activity-group">
          <button
            type="button"
            className="composer-activity-summary"
            aria-expanded={expanded}
            onClick={() => setAgentsExpanded(!expanded)}
          >
            <ChevronRightIcon
              size={14}
              aria-hidden="true"
              className={`composer-activity-caret${expanded ? ' is-expanded' : ''}`}
            />
            <NetworkIcon size={14} aria-hidden="true" className="composer-activity-icon" />
            <span className="composer-activity-label">{agentSummary}</span>
            <span className="composer-activity-state" data-state={attentionCount > 0 ? 'attention' : 'inProgress'}>
              {attentionCount > 0
                ? t('chat.composerActivity.needsAttention', { count: attentionCount })
                : t('chat.runtime.running', { count: runningCount })}
            </span>
          </button>
          {expanded && (
            <ul className="composer-activity-list">
              {agents.map(agent => {
                const stateLabel = agent.state === 'interrupted'
                  ? t('transcript.interrupted')
                  : t(`chat.message.toolStatus.${agent.state}`)
                return (
                  <li key={agent.id} className="composer-activity-row" data-state={agent.state}>
                    <span className="composer-activity-dot" data-state={agent.state} aria-hidden="true" />
                    <span className="composer-activity-title">
                      {agent.name || t('transcript.subtask')}
                    </span>
                    {agent.model && <small className="composer-activity-meta" translate="no">{agent.model}</small>}
                    <span className="composer-activity-state" data-state={agent.state}>{stateLabel}</span>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
      {devServers.length > 0 && (
        <div className="composer-activity-group">
          <div className="composer-activity-section-label">
            {t('chat.composerActivity.devServers')}
            <span>{t('chat.runtime.running', { count: devServers.length })}</span>
          </div>
          <ul className="composer-activity-list">
            {devServers.map(server => (
              <ComposerDevServerRow
                key={server.id}
                server={server}
                onOpenUrl={onOpenUrl}
                onStop={onStopDevServer}
              />
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}