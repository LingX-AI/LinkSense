import { useEffect, useId, useState } from 'react'
import { ChevronRight, FileCode2, FileText, Folder, GitBranch, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ProjectDirectory as Listing } from '../../shared/protocol'
import { Button, IconButton } from '@/components/ui/button'
import { motion } from 'motion/react'
import { motionTransition } from '@/lib/motion'

interface TreeProps {
  taskId: string
  expanded: ReadonlySet<string>
  onToggle: (path: string, open: boolean) => void
  onOpen: (path: string, name: string) => void
}

interface Props extends TreeProps {
  root: string
}

type Entry = Listing['entries'][number]

function ProjectTreeNode({ taskId, item, expanded, onToggle, onOpen }: TreeProps & { item: Entry }) {
  const { t } = useTranslation()
  const [listing, setListing] = useState<Listing | null | undefined>()
  const childrenId = useId()
  const open = item.directory && expanded.has(item.path)
  const Icon = item.directory ? Folder : /\.(md|txt|csv|rst)$/i.test(item.name) ? FileText : FileCode2

  useEffect(() => {
    if (!item.directory || !open || listing !== undefined) return
    let active = true
    window.linksense.listProjectDirectory(taskId, item.path).then(
      data => { if (active) setListing(data) },
      () => { if (active) setListing(null) },
    )
    return () => { active = false }
  }, [item.directory, item.path, listing, open, taskId])

  function toggle() {
    if (!item.directory) return
    if (open && listing === null) setListing(undefined)
    onToggle(item.path, !open)
  }

  return (
    <li>
      <Button bare type="button" className="session-entry project-tree-entry"
        aria-expanded={item.directory ? open : undefined} aria-controls={item.directory && open ? childrenId : undefined}
        onClick={item.directory ? toggle : () => onOpen(item.path, item.name)}>
        <Icon size={15} aria-hidden="true" /><bdi>{item.name}</bdi>
        {item.directory && <ChevronRight size={13} aria-hidden="true" />}
      </Button>
      {item.directory && open && (
        <motion.div id={childrenId} className="project-tree-children"
          initial={{ opacity: 0, y: -3 }} animate={{ opacity: 1, y: 0 }} transition={motionTransition.fast}>
          {listing === undefined ? <p className="project-tree-status" role="status">{t('workspace.listing')}</p>
            : listing === null ? <p className="project-tree-status" role="alert">{t('workspace.folderError')}</p>
              : listing.entries.length === 0 ? <p className="project-tree-status">{t('workspace.emptyFolder')}</p>
                : <>
                  <ul className="project-tree-list">
                    {listing.entries.map(entry => (
                      <ProjectTreeNode key={entry.path} taskId={taskId} expanded={expanded}
                        onToggle={onToggle} onOpen={onOpen} item={entry} />
                    ))}
                  </ul>
                  {listing.truncated && <p className="project-tree-status" role="status">{t('workspace.truncated')}</p>}
                </>}
        </motion.div>
      )}
    </li>
  )
}

/** Keep file contents behind the existing task-scoped preview and its size limits. */
export function ProjectDirectory({ taskId, root, expanded, onToggle, onOpen }: Props) {
  const { t } = useTranslation()
  const [revision, refresh] = useState(0)
  const [listing, setListing] = useState<Listing | null | undefined>()
  const folder = root.split(/[\\/]/).filter(Boolean).at(-1) || root

  useEffect(() => {
    let active = true
    setListing(undefined)
    window.linksense.listProjectDirectory(taskId, '').then(
      data => { if (active) setListing(data) },
      () => { if (active) setListing(null) },
    )
    return () => { active = false }
  }, [taskId, revision])

  return (
    <div className="project-directory">
      <div className="directory-path">
        <bdi dir="auto">{folder}</bdi>
        {listing?.branch && <small><GitBranch size={12} /><bdi>{listing.branch}</bdi></small>}
        <IconButton size="small" type="button" disabled={listing === undefined}
          onClick={() => { setListing(undefined); refresh(value => value + 1) }}
          aria-label={t('workspace.refresh')}>
          <RefreshCw size={13} />
        </IconButton>
      </div>
      <div key={`${taskId}:${revision}`} className="session-review-scroll project-tree scroll-fade-y">
        {listing === undefined ? <p className="project-tree-status" role="status">{t('workspace.listing')}</p>
          : listing === null ? <p className="project-tree-status" role="alert">{t('workspace.folderError')}</p>
            : <>
              {!listing.entries.length
                ? <p className="project-tree-status">{t('workspace.emptyFolder')}</p>
                : <ul className="project-tree-list">
                  {listing.entries.map(item => (
                    <ProjectTreeNode key={item.path} taskId={taskId} expanded={expanded}
                      onToggle={onToggle} onOpen={onOpen} item={item} />
                  ))}
                </ul>}
              {listing.truncated && <p className="project-tree-status" role="status">{t('workspace.truncated')}</p>}
            </>}
      </div>
    </div>
  )
}
