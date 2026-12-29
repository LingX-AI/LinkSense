import { File } from 'lucide-react'
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { LinkSenseCloudFile } from '../../shared/linksense'
import { parseInlineMarkdownLinks } from './composerLinkPaste'
import { INLINE_LINK_BASE_CLASS, MENTION_TOKEN_BASE_CLASS } from './composerClasses'
import { messageFileMentions } from './fileReferencePresentation'
import { useProjectFileReference } from './MarkdownBlocks'
import { useOnceInView } from './useOnceInView'
import { Button } from '@/components/ui/button'


const MESSAGE_MENTION_TOKEN_CLASS = `message-mention-token ${MENTION_TOKEN_BASE_CLASS}`
const MESSAGE_INLINE_LINK_CLASS = `message-inline-link ${INLINE_LINK_BASE_CLASS} hover:decoration-current hover:bg-[color-mix(in_srgb,var(--brand)_10%,transparent)] focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-1`

export function MessageMentions({ text, taskId, cloudFiles, onOpenCloudFile, onOpenUrl, markdownLimit }: {
  text: string
  taskId: string
  cloudFiles?: ReadonlyMap<string, LinkSenseCloudFile | null>
  onOpenCloudFile?: (file: LinkSenseCloudFile) => void
  onOpenUrl?: (url: string) => Promise<void> | void
  markdownLimit?: number
}) {
  const local = useProjectFileReference(taskId)
  const localTaskId = local?.taskId
  const hasCloudFiles = cloudFiles !== undefined
  const mentions = useMemo(() => messageFileMentions(text, markdownLimit), [text, markdownLimit])
  const markdownLinks = useMemo(() => markdownLimit ? [] : parseInlineMarkdownLinks(text), [text, markdownLimit])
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
        <Button bare type="button" className={MESSAGE_MENTION_TOKEN_CLASS} onClick={() => {
          if (cloudFile) onOpenCloudFile?.(cloudFile)
          else local?.onOpen({ path })
        }}>
          <File size={14} aria-hidden="true" />
          <span>{path.slice(path.lastIndexOf('/') + 1)}</span>
        </Button>
      ),
    })
  }
  for (const link of markdownLinks) {
    tokens.push({
      from: link.start,
      to: link.end,
      key: `link:${link.start}`,
      node: (
        <Button bare
          type="button"
          className={MESSAGE_INLINE_LINK_CLASS}
          onClick={() => {
            if (onOpenUrl) void Promise.resolve(onOpenUrl(link.url))
            else void window.linksense.openExternal(link.url)
          }}
        >
          {link.label}
        </Button>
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
