import { File } from 'lucide-react'
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { LinkSenseCloudFile } from '../../shared/linksense'
import { parseInlineMarkdownLinks } from './composerLinkPaste'
import { messageFileMentions } from './fileReferencePresentation'
import { useProjectFileReference } from './MarkdownBlocks'
import { useOnceInView } from './useOnceInView'

export function MessageMentions({ text, taskId, cloudFiles, onOpenCloudFile, onOpenUrl }: {
  text: string
  taskId: string
  cloudFiles?: ReadonlyMap<string, LinkSenseCloudFile | null>
  onOpenCloudFile?: (file: LinkSenseCloudFile) => void
  onOpenUrl?: (url: string) => Promise<void> | void
}) {
  const local = useProjectFileReference(taskId)
  const localTaskId = local?.taskId
  const hasCloudFiles = cloudFiles !== undefined
  const mentions = useMemo(() => messageFileMentions(text), [text])
  const markdownLinks = useMemo(() => parseInlineMarkdownLinks(text), [text])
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

  const tokens: { from: number; to: number; key: string; node: ReactNode }[] = []
  let position = 0
  for (const { from, candidates } of mentions) {
    if (from < position) continue
    const match = candidates.find(({ path }) => cloudFiles
      ? onOpenCloudFile && cloudFiles.get(path)?.conversation_id === taskId
      : local && paths?.has(path))
    if (!match) continue
    const { path, to } = match
    const cloudFile = cloudFiles?.get(path)
    position = to
    tokens.push({
      from,
      to,
      key: `file:${from}`,
      node: (
        <button type="button" className="message-mention-token" title={path} onClick={() => {
          if (cloudFile) onOpenCloudFile?.(cloudFile)
          else local?.onOpen({ path })
        }}>
          <File size={14} aria-hidden="true" />
          <span>{path.slice(path.lastIndexOf('/') + 1)}</span>
        </button>
      ),
    })
  }
  for (const link of markdownLinks) {
    tokens.push({
      from: link.start,
      to: link.end,
      key: `link:${link.start}`,
      node: (
        <button
          type="button"
          className="message-inline-link"
          title={link.url}
          onClick={() => {
            if (onOpenUrl) void Promise.resolve(onOpenUrl(link.url))
            else void window.linksense.openExternal(link.url)
          }}
        >
          {link.label}
        </button>
      ),
    })
  }
  tokens.sort((left, right) => left.from - right.from || right.to - left.to)

  let cursor = 0
  const parts: ReactNode[] = []
  for (const token of tokens) {
    if (token.from < cursor) continue
    parts.push(
      <Fragment key={token.key}>
        {text.slice(cursor, token.from)}
        {token.node}
      </Fragment>,
    )
    cursor = token.to
  }
  parts.push(text.slice(cursor))

  return <span ref={viewRef} className="message-mentions">{parts}</span>
}
