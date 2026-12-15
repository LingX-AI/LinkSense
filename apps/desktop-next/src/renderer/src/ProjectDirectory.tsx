import { useEffect, useRef, useState } from 'react'
import { ArrowUp, ChevronRight, FileCode2, FileText, Folder, GitBranch, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ProjectDirectory as Listing } from '../../shared/protocol'

interface Props {
  taskId: string
  root: string
  directory: string
  onNavigate: (path: string) => void
  onOpen: (path: string, name: string) => void
}

/** Keep file contents behind the existing task-scoped preview and its size limits. */
export function ProjectDirectory({ taskId, root, directory, onNavigate, onOpen }: Props) {
  const { t } = useTranslation()
  const [revision, refresh] = useState(0)
  const [listing, setListing] = useState<Listing | null | undefined>()
  const pathLabel = useRef<HTMLElement>(null)
  const folder = directory || root.split(/[\\/]/).filter(Boolean).at(-1) || root

  useEffect(() => {
    let active = true
    window.linksense.listProjectDirectory(taskId, directory).then(
      data => { if (active) setListing(data) },
      () => { if (active) setListing(null) },
    )
    return () => { active = false }
  }, [taskId, directory, revision])

  function navigate(path: string) {
    pathLabel.current?.focus({ preventScroll: true })
    setListing(undefined)
    onNavigate(path)
  }

  return (
    <div className="project-directory">
      <div className="directory-path">
        {directory && <button className="icon-btn small" type="button" aria-label={t('workspace.up')}
          title={t('workspace.up')} onClick={() => navigate(directory.split('/').slice(0, -1).join('/'))}>
          <ArrowUp size={14} />
        </button>}
        <bdi dir="auto" title={directory || root} tabIndex={-1} ref={pathLabel}>{folder}</bdi>
        {listing?.branch && <small title={listing.branch}><GitBranch size={12} /><bdi>{listing.branch}</bdi></small>}
        <button className="icon-btn small" type="button" disabled={listing === undefined}
          onClick={() => refresh(value => value + 1)} aria-label={t('workspace.refresh')} title={t('workspace.refresh')}>
          <RefreshCw size={13} />
        </button>
      </div>
      <div key={directory} className="session-review-scroll">
        {listing === undefined ? <p role="status">{t('workspace.listing')}</p>
          : listing === null ? <p role="alert">{t('workspace.folderError')}</p>
            : <>
              {!listing.entries.length && <p>{t('workspace.emptyFolder')}</p>}
              {listing.entries.map(item => {
                const Icon = item.directory ? Folder : /\.(md|txt|csv|rst)$/i.test(item.name) ? FileText : FileCode2
                return (
                  <button key={item.path} type="button" className="session-entry" title={item.name}
                    onClick={() => item.directory ? navigate(item.path) : onOpen(item.path, item.name)}>
                    <Icon size={15} aria-hidden="true" /><bdi>{item.name}</bdi>
                    {item.directory && <ChevronRight size={13} aria-hidden="true" />}
                  </button>
                )
              })}
              {listing.truncated && <p role="status">{t('workspace.truncated')}</p>}
            </>}
      </div>
    </div>
  )
}
