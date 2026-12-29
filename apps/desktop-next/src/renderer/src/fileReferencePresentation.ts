import type { ExtraProps } from 'react-markdown'
import type { ProjectFileReference } from '../../shared/protocol'
import { workspacePath } from '../../shared/project-mentions.ts'

const lineFragment = /#L(\d+)(?:C(\d+))?$/i
const lineSuffix = /:(\d+)(?::(\d+))?$/
const scheme = /^[a-z][a-z\d+.-]*:/i
const windowsAbsolutePath = /^[a-z]:[\\/]/i

function decodePath(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * Parse the location formats emitted by agents and Markdown renderers. The project
 * host remains the authority: parsing never grants filesystem access.
 */
export function markdownFileReference(value: string): ProjectFileReference | null {
  let target = value.trim()
  if (!target || target.startsWith('#')) return null

  if (target.startsWith('file://')) {
    try {
      const url = new URL(target)
      if (url.hostname) return null
      // file:///C:/... includes a URL prefix slash that is not part of the drive path.
      target = url.pathname.replace(/^\/(?=[a-z]:\/)/i, '') + url.hash
    } catch {
      return null
    }
  } else if (scheme.test(target) && !windowsAbsolutePath.test(target)
    && !/^[^:/\\]+\.[^:/\\]+:\d+(?::\d+)?$/.test(target)) {
    return null
  }

  let line: number | undefined
  let column: number | undefined
  const fragment = lineFragment.exec(target)
  if (fragment) {
    line = Number(fragment[1])
    column = fragment[2] ? Number(fragment[2]) : undefined
    target = target.slice(0, fragment.index)
  } else {
    const suffix = lineSuffix.exec(target)
    if (suffix) {
      line = Number(suffix[1])
      column = suffix[2] ? Number(suffix[2]) : undefined
      target = target.slice(0, suffix.index)
    } else {
      // A normal Markdown heading fragment belongs to the file, not its pathname.
      target = target.replace(/#.*$/, '')
    }
  }

  target = decodePath(target)
  if (!target || target.includes('\0') || target.includes('\n') || target.includes('\r')) return null
  return {
    path: target,
    ...(line && line > 0 ? { line } : {}),
    ...(column && column > 0 ? { column } : {}),
  }
}

/** Inline code is only a candidate. The main process verifies existence and containment. */
export function inlineFileReference(value: string): ProjectFileReference | null {
  const target = value.trim()
  if (!target || /\s/.test(target) || /^https?:\/\//i.test(target)) return null
  const reference = markdownFileReference(target)
  if (!reference) return null
  const basename = reference.path.split(/[\\/]/).at(-1) ?? ''
  if (!reference.path.includes('/') && !reference.path.includes('\\') && !basename.includes('.')) {
    return null
  }
  return reference
}

export interface MessageFileMention {
  from: number
  candidates: { path: string; to: number }[]
}

const messageFileMentionLimit = 20

export function messageFileMentions(text: string, limit = messageFileMentionLimit): MessageFileMention[] {
  const mentions: MessageFileMention[] = []
  for (const marker of text.matchAll(/(^|[\s(["'“‘（「《])@/gu)) {
    // Resolve a bounded set of paths from plain-text history. Try longer paths
    // first because a file selected in the picker can contain spaces.
    if (mentions.length >= limit) break
    const from = marker.index + marker[1].length
    const leadingPath = text.slice(from + 1, from + 513)
      .split(/[\p{Cc},;!?()[\]{}"<>\x60，。；！？（）「」《》“”‘’：]| +@/u, 1)[0]
    if (!leadingPath || /^[\s/]/u.test(leadingPath)) continue
    const words = [...leadingPath.matchAll(/[^ ]+/gu)].slice(0, 12)
    const candidates: MessageFileMention['candidates'] = []
    for (let index = words.length - 1; index >= 0; index--) {
      const word = words[index]
      const path = leadingPath.slice(0, word.index + word[0].length).replace(/[.:]+$/u, '')
      if (workspacePath(path) !== path) continue
      if (index > 0 && !/\.[^ ./]+$/u.test(path)) continue
      candidates.push({ path, to: from + 1 + path.length })
      if (candidates.length === 4) break
    }
    if (candidates.length) mentions.push({ from, candidates })
  }
  return mentions
}

type MarkdownElement = NonNullable<ExtraProps['node']>

/** Only prose can contain mentions. Share the lookup budget across the entire Markdown block. */
export function rehypeMessageMentions() {
  return (tree: Pick<MarkdownElement, 'children'>) => {
    let remaining = messageFileMentionLimit
    function visit({ children }: Pick<MarkdownElement, 'children'>) {
      for (const [index, child] of children.entries()) {
        if (!remaining) break
        if (child.type === 'element' && !['a', 'code', 'pre'].includes(child.tagName)) visit(child)
        if (child.type !== 'text' || !child.value.includes('@')) continue
        const count = messageFileMentions(child.value, remaining).length
        if (!count) continue
        children[index] = { type: 'element', tagName: 'span', properties: { mentionCount: count }, children: [child] }
        remaining -= count
      }
    }
    visit(tree)
  }
}
