import type { ReactNode } from 'react'
import { Folder } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { LocationIcon } from './ExecutionModeSwitch'
import type { ExecutionLocation } from './taskStart'
import './composerContextBar.css'

export function ComposerContextBar({ context, children, onPrepare }: {
  context: ReactNode
  children?: ReactNode
  onPrepare?: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="composer-context-bar" role="group" aria-label={t('sessionDetails.composerControls')}>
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
