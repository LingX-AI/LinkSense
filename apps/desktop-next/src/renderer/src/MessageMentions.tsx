import { File } from 'lucide-react'
import { Fragment, useEffect, useMemo, useState } from 'react'
import type { LinkSenseCloudFile } from '../../shared/linksense'
import { messageFileMentions } from './fileReferencePresentation'
import { useProjectFileReference } from './MarkdownBlocks'
import { useOnceInView } from './useOnceInView'

export function MessageMentions({ text, taskId, cloudFiles, onOpenCloudFile }: {
  text: string
  taskId: string
  cloudFiles?: ReadonlyMap<string, LinkSenseCloudFile | null>
  onOpenCloudFile?: (file: LinkSenseCloudFile) => void
}) {
  const local = useProjectFileReference(taskId)
  const localTaskId = local?.taskId
  const hasCloudFiles = cloudFiles !== undefined
  const mentions = useMemo(() => messageFileMentions(text), [text])
  const [viewRef, visible] = useOnceInView<HTMLSpanElement>('400px')
  const [resolved, setResolved] = useState<{ taskId: string; text: string; paths: Set<string> }>()
  const paths = resolved && resolved.taskId === localTaskId && resolved.text === text ? resolved.paths : undefined

  useEffect(() => {
    if (!visible || !localTaskId || hasCloudFiles || !mentions.length) return
    let current = true
    const paths = new Set<string>()
    const checked = new Map<string, Promise<boolean>>()
    const resolve = (path: string): Promise<boolean> => {
      let pending = checked.get(path)
      if (!pending) {
        pending = window.linksense.resolveProjectFile(localTaskId, { path }).then(Boolean, () => false)
        checked.set(path, pending)
      }
      return pending
    }
    void Promise.all(mentions.map(async ({ candidates }) => {
      for (const { path } of candidates) {
        if (!current) break
        if (await resolve(path)) {
          paths.add(path)
          break
        }
      }
    })).then(() => {
      if (current) setResolved({ taskId: localTaskId, text, paths })
    })
    return () => { current = false }
  }, [hasCloudFiles, localTaskId, mentions, text, visible])

  let position = 0
  const links = mentions.flatMap(({ from, candidates }) => {
    if (from < position) return []
    const match = candidates.find(({ path }) => cloudFiles
      ? onOpenCloudFile && cloudFiles.get(path)?.conversation_id === taskId
      : local && paths?.has(path))
    if (!match) return []
    const { path, to } = match
    const cloudFile = cloudFiles?.get(path)
    const prefix = text.slice(position, from)
    position = to
    return (
      <Fragment key={from}>
        {prefix}
        <button type="button" className="message-mention-token" title={path} onClick={() => {
          if (cloudFile) onOpenCloudFile?.(cloudFile)
          else local?.onOpen({ path })
        }}>
          <File size={14} aria-hidden="true" />
          <span>{path.slice(path.lastIndexOf('/') + 1)}</span>
        </button>
      </Fragment>
    )
  })
  return <span ref={viewRef} className="message-mentions">{links}{text.slice(position)}</span>
}
