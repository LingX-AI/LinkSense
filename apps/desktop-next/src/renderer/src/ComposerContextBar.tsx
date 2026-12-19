import type { ReactNode } from 'react'
import { Folder } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AgentId } from '../../shared/protocol'
import { AgentIcon } from './AgentIcon'
import { LocationIcon } from './ExecutionModeSwitch'
import type { ExecutionLocation } from './taskStart'
import './composerContextBar.css'

export function ComposerContextBar({ agent, agentName, context, children, onPrepare }: {
  agent?: AgentId | null
  agentName?: string
  context: ReactNode
  children?: ReactNode
  onPrepare?: () => void
}) {
  const { t } = useTranslation()
  const agentLabel = agent ? t('sessionDetails.currentAgent', { name: agentName ?? agent }) : null
  return (
    <div className="composer-context-bar" role="group" aria-label={t('sessionDetails.composerControls')}>
      {agent && agentLabel && (
        <span className="composer-context-agent" role="img" aria-label={agentLabel} title={agentLabel}>
          <AgentIcon agent={agent} />
        </span>
      )}
      <div className="composer-location">{context}</div>
      {children && (
        <div className="composer-context-options" onFocusCapture={onPrepare} onPointerDownCapture={onPrepare}>
          {children}
        </div>
      )}
    </div>
  )
}

export function ComposerSessionIdentity({ location, project }: {
  location?: ExecutionLocation
  project?: string | null
}) {
  const { t } = useTranslation()
  return (
    <>
      {project && <span className="composer-context-label" title={project}>
        <Folder size={14} aria-hidden="true" /><bdi>{project}</bdi>
      </span>}
      {location && <span className="composer-context-label">
        <LocationIcon location={location} />{t(`mode.${location}`)}
      </span>}
    </>
  )
}
