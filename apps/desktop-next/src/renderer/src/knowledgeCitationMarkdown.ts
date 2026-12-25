type MarkdownNode = {
  type: string
  value?: string
  url?: string
  children?: MarkdownNode[]
  position?: { start?: { offset?: number }; end?: { offset?: number } }
}

type MarkdownParent = MarkdownNode & { children: MarkdownNode[] }

/** Convert visible [n] references into links while leaving code and existing links untouched. */
export interface CitationForMarkdown {
  citation_no: number
  anchors: { after_offset_utf16: number }[]
}

/** Remark attacher for plugin lists: unified invokes it and then runs the returned transformer. */
export function knowledgeCitationRemarkPlugin(citations: readonly CitationForMarkdown[]) {
  return () => remarkKnowledgeCitations(citations)
}

export function remarkKnowledgeCitations(citations: readonly CitationForMarkdown[]) {
  const numbers = new Set(citations.map(citation => citation.citation_no))
  return (tree: MarkdownParent) => {
    const byOffset = new Map<number, number[]>()
    for (const citation of citations) {
      for (const anchor of citation.anchors) {
        const current = byOffset.get(anchor.after_offset_utf16) ?? []
        if (!current.includes(citation.citation_no)) current.push(citation.citation_no)
        byOffset.set(anchor.after_offset_utf16, current)
      }
    }
    const insertAtOffset = (parent: MarkdownParent, offset: number, citationNumbers: readonly number[]): boolean => {
      for (let index = 0; index < parent.children.length; index += 1) {
        const child = parent.children[index]
        if (child.type !== 'code' && child.children && insertAtOffset(child as MarkdownParent, offset, citationNumbers)) return true
        const start = child.position?.start?.offset
        const end = child.position?.end?.offset
        if (start === undefined || end === undefined || offset < start || offset > end) continue
        if (child.type === 'code') continue
        if (child.type !== 'text' || child.value === undefined) continue
        const splitAt = Math.min(child.value.length, Math.max(0, offset - start))
        const replacement: MarkdownNode[] = []
        if (splitAt > 0) replacement.push({ ...child, value: child.value.slice(0, splitAt) })
        for (const number of citationNumbers) replacement.push({ type: 'link', url: `#linksense-citation-${number}`, children: [{ type: 'text', value: String(number) }] })
        if (splitAt < child.value.length) replacement.push({ ...child, value: child.value.slice(splitAt) })
        parent.children.splice(index, 1, ...replacement)
        return true
      }
      return false
    }
    for (const [offset, citationNumbers] of [...byOffset.entries()].sort(([left], [right]) => right - left)) {
      insertAtOffset(tree, offset, citationNumbers.sort((left, right) => left - right))
    }
    const visit = (parent: MarkdownParent): void => {
      parent.children = parent.children.flatMap((child): MarkdownNode[] => {
        if (child.type === 'link' || child.type === 'image' || child.type === 'code') return [child]
        if (child.children) visit(child as MarkdownParent)
        if (child.type !== 'text' || !child.value) return [child]
        const result: MarkdownNode[] = []
        let offset = 0
        for (const match of child.value.matchAll(/\[([1-9]\d*(?:\s*[,，]\s*[1-9]\d*)*)\]/gu)) {
          if (match.index > offset) result.push({ type: 'text', value: child.value.slice(offset, match.index) })
          for (const number of match[1].split(/\s*[,，]\s*/u).map(Number)) {
            if (numbers.has(number)) result.push({ type: 'link', url: `#linksense-citation-${number}`, children: [{ type: 'text', value: String(number) }] })
            else result.push({ type: 'text', value: `[${number}]` })
          }
          offset = match.index + match[0].length
        }
        if (offset < child.value.length) result.push({ type: 'text', value: child.value.slice(offset) })
        return result.length ? result : [child]
      })
    }
    visit(tree)
  }
}
