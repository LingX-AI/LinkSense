/**
 * Semantic clipboard payloads for assistant prose.
 *
 * The rendered transcript includes controls, tool activity and reasoning that
 * should never leak into a copied answer. This module walks only marked
 * assistant prose, rebuilds a small semantic tree, and emits clean HTML plus
 * readable plain text for the clipboard.
 */

export interface ProseTextNode {
  type: 'text'
  text: string
}

export interface ProseElementNode {
  type: 'element'
  tag: string
  children: ProseNode[]
  href?: string
  language?: string
  orderedStart?: number
  colSpan?: number
  rowSpan?: number
}

export type ProseNode = ProseTextNode | ProseElementNode

export interface ProseClipboardPayload {
  html: string
  text: string
}

const BLOCK_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote',
  'pre', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'hr', 'div',
  'section', 'article', 'aside', 'header', 'footer', 'dl', 'dt', 'dd',
])

const ALLOWED_INLINE_TAGS = new Set([
  'strong', 'em', 'del', 'code', 'sup', 'sub', 'mark', 'kbd', 'br', 'span',
])

const SAFE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:'])

export function safeProseHref(raw: string | null | undefined): string | null {
  const value = raw?.trim()
  if (!value || /[\u0000-\u001f\u007f]/u.test(value)) return null
  try {
    const url = new URL(value)
    return SAFE_LINK_PROTOCOLS.has(url.protocol) ? value : null
  } catch {
    return null
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replaceAll('"', '&quot;')
}

function textNode(text: string): ProseTextNode {
  return { type: 'text', text }
}

function elementNode(tag: string, children: ProseNode[] = [], extra: Partial<ProseElementNode> = {}): ProseElementNode {
  return { type: 'element', tag, children, ...extra }
}

function hasMeaningfulContent(nodes: readonly ProseNode[]): boolean {
  return nodes.some((node) => node.type === 'element' || node.text.trim().length > 0)
}

function cleanNodes(nodes: readonly ProseNode[]): ProseNode[] {
  const result: ProseNode[] = []
  for (const node of nodes) {
    if (node.type === 'text') {
      if (node.text) result.push(node)
      continue
    }
    const children = cleanNodes(node.children)
    if (node.tag === 'br' || node.tag === 'hr' || node.tag === 'img') {
      result.push({ ...node, children })
      continue
    }
    if (!hasMeaningfulContent(children)) continue
    result.push({ ...node, children })
  }
  return result
}

function fileReferenceNodes(labelNodes: ProseNode[], path: string): ProseNode[] {
  const cleanPath = path.trim()
  if (!cleanPath) return labelNodes
  const label = plainInlineText(labelNodes).trim()
  const basename = cleanPath.split(/[\\/]/u).at(-1) ?? cleanPath
  if (!label || label === cleanPath || label === basename) {
    return [elementNode('code', [textNode(cleanPath)])]
  }
  return [
    ...labelNodes,
    textNode(' ('),
    elementNode('code', [textNode(cleanPath)]),
    textNode(')'),
  ]
}

function serializeInlineHtml(nodes: readonly ProseNode[]): string {
  let output = ''
  for (const node of nodes) {
    if (node.type === 'text') {
      output += escapeHtml(node.text)
      continue
    }
    const children = serializeInlineHtml(node.children)
    switch (node.tag) {
      case 'strong':
      case 'em':
      case 'del':
      case 'code':
      case 'sup':
      case 'sub':
      case 'mark':
      case 'kbd':
      case 'span':
        output += `<${node.tag}>${children}</${node.tag}>`
        break
      case 'a':
        output += node.href
          ? `<a href="${escapeAttr(node.href)}">${children}</a>`
          : children
        break
      case 'br':
        output += '<br>'
        break
      default:
        output += children
    }
  }
  return output
}

function serializeFlowHtml(nodes: readonly ProseNode[], wrapParagraphs: boolean): string[] {
  const output: string[] = []
  let inlineRun: ProseNode[] = []
  const flushInline = () => {
    if (!inlineRun.length) return
    const cleaned = cleanNodes(inlineRun)
    if (cleaned.length) {
      const inline = serializeInlineHtml(cleaned)
      output.push(wrapParagraphs ? `<p>${inline}</p>` : inline)
    }
    inlineRun = []
  }
  for (const node of nodes) {
    if (node.type === 'text') {
      if (!node.text.trim()) {
        if (inlineRun.length) inlineRun.push(node)
        continue
      }
      inlineRun.push(node)
      continue
    }
    if (!BLOCK_TAGS.has(node.tag) && !ALLOWED_INLINE_TAGS.has(node.tag) && node.tag !== 'a' && node.tag !== 'img') {
      inlineRun.push(...node.children)
      continue
    }
    if (!BLOCK_TAGS.has(node.tag) && node.tag !== 'img') {
      inlineRun.push(node)
      continue
    }
    flushInline()
    const children = cleanNodes(node.children)
    if (node.tag === 'p') {
      if (children.length) {
        const inline = serializeInlineHtml(children)
        output.push(wrapParagraphs ? `<p>${inline}</p>` : inline)
      }
    } else if (node.tag === 'h1' || node.tag === 'h2' || node.tag === 'h3' ||
      node.tag === 'h4' || node.tag === 'h5' || node.tag === 'h6') {
      if (children.length) output.push(`<${node.tag}>${serializeInlineHtml(children)}</${node.tag}>`)
    } else if (node.tag === 'ul' || node.tag === 'ol') {
      if (!children.length) continue
      const start = node.tag === 'ol' && node.orderedStart && node.orderedStart !== 1
        ? ` start="${node.orderedStart}"` : ''
      const items = node.children
        .filter((child): child is ProseElementNode => child.type === 'element' && child.tag === 'li')
        .map((item) => `<li>${serializeFlowHtml(item.children, false).join('')}</li>`)
        .join('')
      output.push(`<${node.tag}${start}>${items}</${node.tag}>`)
    } else if (node.tag === 'blockquote') {
      const inner = serializeFlowHtml(children, true).join('\n')
      if (inner) output.push(`<blockquote>${inner}</blockquote>`)
    } else if (node.tag === 'pre') {
      const code = children.find((child): child is ProseElementNode => child.type === 'element' && child.tag === 'code')
      const source = code ? plainCodeText(code.children) : plainCodeText(children)
      const language = code?.language
      const classAttr = language ? ` class="language-${escapeAttr(language)}"` : ''
      output.push(`<pre><code${classAttr}>${escapeHtml(source)}</code></pre>`)
    } else if (node.tag === 'table') {
      output.push(serializeTableHtml(node))
    } else if (node.tag === 'hr') {
      output.push('<hr>')
    } else if (node.tag === 'div' || node.tag === 'section' || node.tag === 'article' ||
      node.tag === 'aside' || node.tag === 'header' || node.tag === 'footer' ||
      node.tag === 'dl' || node.tag === 'dt' || node.tag === 'dd') {
      const inner = serializeFlowHtml(children, true).join('\n')
      if (inner) output.push(inner)
    } else if (children.length) {
      output.push(serializeInlineHtml(children))
    }
  }
  flushInline()
  return output
}

function serializeBlockHtml(nodes: readonly ProseNode[]): string {
  return serializeFlowHtml(nodes, true).join('\n')
}

function serializeTableHtml(node: ProseElementNode): string {
  const sections: string[] = []
  const looseRows: string[] = []
  const serializeCell = (cell: ProseElementNode): string => {
    if (cell.tag !== 'th' && cell.tag !== 'td') return ''
    const attrs = [
      cell.colSpan && cell.colSpan > 1 ? ` colspan="${cell.colSpan}"` : '',
      cell.rowSpan && cell.rowSpan > 1 ? ` rowspan="${cell.rowSpan}"` : '',
    ].join('')
    return `<${cell.tag}${attrs}>${serializeFlowHtml(cell.children, false).join('')}</${cell.tag}>`
  }
  const serializeRow = (row: ProseElementNode): string => {
    if (row.tag !== 'tr') return serializeBlockHtml([row])
    const cells = row.children
      .filter((child): child is ProseElementNode => child.type === 'element')
      .map(serializeCell)
      .filter(Boolean)
      .join('')
    return `<tr>${cells}</tr>`
  }
  for (const child of node.children) {
    if (child.type !== 'element') continue
    if (child.tag === 'thead' || child.tag === 'tbody' || child.tag === 'tfoot') {
      const rows = child.children
        .filter((entry): entry is ProseElementNode => entry.type === 'element' && entry.tag === 'tr')
        .map(serializeRow)
        .join('')
      if (rows) sections.push(`<${child.tag}>${rows}</${child.tag}>`)
    } else if (child.tag === 'tr') {
      looseRows.push(serializeRow(child))
    }
  }
  if (looseRows.length) sections.push(`<tbody>${looseRows.join('')}</tbody>`)
  return `<table>${sections.join('')}</table>`
}

export function proseHtml(nodes: readonly ProseNode[]): string {
  const cleaned = cleanNodes(nodes)
  if (!cleaned.length) return ''
  const hasBlock = cleaned.some((node) => node.type === 'element' && BLOCK_TAGS.has(node.tag))
  if (!hasBlock) return serializeInlineHtml(cleaned)
  return serializeBlockHtml(cleaned)
}

function plainInlineText(nodes: readonly ProseNode[]): string {
  let output = ''
  for (const node of nodes) {
    if (node.type === 'text') {
      output += node.text
      continue
    }
    if (node.tag === 'br') output += '\n'
    else if (node.tag === 'img') continue
    else if (node.tag === 'a' && node.href) {
      const label = plainInlineText(node.children).trim()
      output += !label || label === node.href ? node.href : `${label} (${node.href})`
    } else output += plainInlineText(node.children)
  }
  return output
}

function plainCodeText(nodes: readonly ProseNode[]): string {
  let output = ''
  for (const node of nodes) {
    if (node.type === 'text') output += node.text
    else if (node.tag === 'br') output += '\n'
    else output += plainCodeText(node.children)
  }
  return output
}

function normalizeInlineText(value: string): string {
  return value.replace(/[ \t\r\n]+/gu, ' ')
}

function listPlainText(node: ProseElementNode, depth = 0): string {
  const lines: string[] = []
  let index = node.tag === 'ol' ? (node.orderedStart ?? 1) - 1 : 0
  for (const child of node.children) {
    if (child.type !== 'element' || child.tag !== 'li') continue
    index += 1
    const marker = node.tag === 'ol' ? `${index}.` : '-'
    const nested: ProseElementNode[] = []
    const inline: ProseNode[] = []
    for (const itemChild of child.children) {
      if (itemChild.type === 'element' && (itemChild.tag === 'ul' || itemChild.tag === 'ol')) {
        nested.push(itemChild)
      } else if (itemChild.type === 'element' && itemChild.tag === 'p') {
        inline.push(...itemChild.children)
      } else {
        inline.push(itemChild)
      }
    }
    const body = normalizeInlineText(plainInlineText(inline)).trim()
    lines.push(`${'  '.repeat(depth)}${marker} ${body}`.trimEnd())
    for (const nestedList of nested) lines.push(listPlainText(nestedList, depth + 1))
  }
  return lines.join('\n')
}

function tablePlainText(node: ProseElementNode): string {
  const rows: string[] = []
  const visit = (entry: ProseNode) => {
    if (entry.type !== 'element') return
    if (entry.tag === 'tr') {
      const cells = entry.children
        .filter((cell): cell is ProseElementNode => cell.type === 'element' && (cell.tag === 'th' || cell.tag === 'td'))
        .map((cell) => normalizeInlineText(blockPlainText(cell.children)).trim())
      if (cells.length) rows.push(cells.join('\t'))
      return
    }
    if (entry.tag === 'thead' || entry.tag === 'tbody' || entry.tag === 'tfoot') {
      for (const child of entry.children) visit(child)
      return
    }
    visit(entry)
  }
  for (const child of node.children) visit(child)
  return rows.join('\n')
}

function blockPlainText(nodes: readonly ProseNode[]): string {
  const blocks: string[] = []
  let inlineRun: ProseNode[] = []
  const flushInline = () => {
    if (!inlineRun.length) return
    const text = normalizeInlineText(plainInlineText(inlineRun)).trim()
    if (text) blocks.push(text)
    inlineRun = []
  }
  for (const node of nodes) {
    if (node.type === 'text') {
      if (!node.text.trim()) {
        if (inlineRun.length) inlineRun.push(node)
        continue
      }
      inlineRun.push(node)
      continue
    }
    if (!BLOCK_TAGS.has(node.tag) && node.tag !== 'img') {
      inlineRun.push(node)
      continue
    }
    flushInline()
    if (node.tag === 'p' || /^h[1-6]$/u.test(node.tag)) {
      const text = normalizeInlineText(plainInlineText(node.children)).trim()
      if (text) blocks.push(text)
    } else if (node.tag === 'ul' || node.tag === 'ol') {
      const text = listPlainText(node)
      if (text) blocks.push(text)
    } else if (node.tag === 'blockquote') {
      const inner = blockPlainText(node.children)
      if (inner) blocks.push(inner.split('\n').map((line) => `> ${line}`).join('\n'))
    } else if (node.tag === 'pre') {
      const source = plainCodeText(node.children)
      if (source.trim()) blocks.push(source.replace(/\n$/u, ''))
    } else if (node.tag === 'table') {
      const text = tablePlainText(node)
      if (text) blocks.push(text)
    } else if (node.tag === 'hr') {
      blocks.push('---')
    } else if (node.tag === 'li') {
      const text = normalizeInlineText(plainInlineText(node.children)).trim()
      if (text) blocks.push(text)
    } else {
      const inner = blockPlainText(node.children)
      if (inner) blocks.push(inner)
    }
  }
  flushInline()
  return blocks.join('\n\n')
}

export function prosePlainText(nodes: readonly ProseNode[]): string {
  const cleaned = cleanNodes(nodes)
  if (!cleaned.length) return ''
  const hasBlock = cleaned.some((node) => node.type === 'element' && BLOCK_TAGS.has(node.tag))
  if (!hasBlock) return normalizeInlineText(plainInlineText(cleaned)).trim()
  return blockPlainText(cleaned).replace(/[ \t]+\n/gu, '\n').trim()
}

function buildPayload(nodes: readonly ProseNode[]): ProseClipboardPayload | null {
  const cleaned = cleanNodes(nodes)
  if (!cleaned.length) return null
  const html = proseHtml(cleaned)
  const text = prosePlainText(cleaned)
  return html && text ? { html, text } : null
}

function normalizedTag(element: Element): string {
  const tag = element.tagName.toLowerCase()
  if (tag === 'b') return 'strong'
  if (tag === 'i') return 'em'
  if (tag === 'strike' || tag === 's') return 'del'
  if (tag === 'details' || tag === 'figure' || tag === 'figcaption' ||
    tag === 'main' || tag === 'nav' || tag === 'label') return 'div'
  if (tag === 'img') return 'img'
  return tag
}

function isIgnoredBoundary(element: Element | null): boolean {
  if (!element) return false
  return Boolean(element.closest(
    'button:not(.md-inline-file):not(.knowledge-citation-badge), input:not([type="checkbox"]), textarea, select, ' +
    '.markdown-code-header, .markdown-table-toolbar, .markdown-table-actions, .mermaid-inline-actions, ' +
    '.rich-output-chart-header, .markdown-html-actions',
  ))
}

function isIgnoredElement(element: Element): boolean {
  if (element.matches('.md-inline-file, .knowledge-citation-badge')) return false
  if (element.matches(
    'button, input:not([type="checkbox"]), select, textarea, style, script, svg, canvas, ' +
    'video, audio, iframe, object, embed, noscript, [aria-hidden="true"], .sr-only, ' +
    '.markdown-code-header, .markdown-table-toolbar, .markdown-table-actions, ' +
    '.mermaid-inline-actions, .markdown-html-actions, .rich-output-chart-header, ' +
    '.rich-output-filter, .rich-output-hint',
  )) return true
  return false
}

function codeLanguage(code: Element | null): string | undefined {
  const match = code?.getAttribute('class')?.match(/(?:^|\s)language-([\w+-]+)/u)
  return match?.[1]
}

function preNodeFromCode(source: string, language?: string): ProseElementNode {
  return elementNode('pre', [elementNode('code', [textNode(source)], language ? { language } : {})])
}

function tableNodeFromElement(table: Element): ProseElementNode | null {
  if (table.tagName.toLowerCase() !== 'table') return null
  const convertTableChild = (node: Node): ProseNode | null => {
    if (!(node instanceof Element)) return null
    const tag = node.tagName.toLowerCase()
    if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
      const rows = [...node.children]
        .filter((child) => child.tagName.toLowerCase() === 'tr')
        .map((row) => convertRow(row))
        .filter((row): row is ProseElementNode => row !== null)
      return rows.length ? elementNode(tag, rows) : null
    }
    if (tag === 'tr') return convertRow(node)
    return null
  }
  const convertRow = (row: Element): ProseElementNode | null => {
    const cells = [...row.children]
      .filter((cell) => ['th', 'td'].includes(cell.tagName.toLowerCase()))
      .map((cell) => {
        const tag = cell.tagName.toLowerCase()
        const colSpan = Number(cell.getAttribute('colspan') ?? '0')
        const rowSpan = Number(cell.getAttribute('rowspan') ?? '0')
        return elementNode(tag, nodesFromDomChildren(cell), {
          ...(colSpan > 1 ? { colSpan } : {}),
          ...(rowSpan > 1 ? { rowSpan } : {}),
        })
      })
    return cells.length ? elementNode('tr', cells) : null
  }
  const children = [...table.children]
    .map(convertTableChild)
    .filter((child): child is ProseNode => child !== null)
  return children.length ? elementNode('table', children) : null
}

function nodesFromDomNode(node: Node): ProseNode[] {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? ''
    return text ? [textNode(text)] : []
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return []
  const element = node as Element
  if (isIgnoredElement(element)) return []

  if (element.matches('.md-inline-file')) {
    const path = element.getAttribute('title')?.trim() || element.textContent?.trim() || ''
    return path ? [elementNode('code', [textNode(path)])] : []
  }
  if (element.matches('.knowledge-citation-badge')) {
    const number = element.textContent?.trim()
    return number ? [elementNode('sup', [textNode(`[${number}]`)])] : []
  }
  if (element.matches('input[type="checkbox"]')) {
    const checked = (element as HTMLInputElement).checked || element.hasAttribute('checked')
    return [textNode(checked ? '☑ ' : '☐ ')]
  }
  if (element.matches('figure.markdown-code-block')) {
    const code = element.querySelector('.markdown-code-scroll pre code, pre code')
    if (code) return [preNodeFromCode(code.textContent ?? '', codeLanguage(code))]
    return []
  }
  if (element.matches('figure.markdown-table-block, .markdown-table-block')) {
    const table = element.querySelector('table')
    const converted = table ? tableNodeFromElement(table) : null
    return converted ? [converted] : []
  }
  if (element.matches('figure.mermaid-block, .mermaid-error')) {
    const source = element.getAttribute('data-prose-source') ?? element.querySelector('code')?.textContent ?? ''
    if (!source.trim()) return []
    return [preNodeFromCode(source.replace(/\n$/u, ''), 'mermaid')]
  }
  if (element.matches('figure.markdown-html-block')) {
    const source = element.getAttribute('data-prose-source') ?? element.querySelector('code')?.textContent ?? ''
    if (!source.trim()) return []
    return [preNodeFromCode(source.replace(/\n$/u, ''), 'html')]
  }
  if (element.matches('svg, [role="img"]:not(img)')) return []

  const tag = normalizedTag(element)
  if (tag === 'pre') {
    const code = element.querySelector('code')
    const source = code?.textContent ?? element.textContent ?? ''
    return [preNodeFromCode(source.replace(/\n$/u, ''), codeLanguage(code))]
  }
  if (tag === 'code') {
    return [elementNode('code', [textNode(element.textContent ?? '')])]
  }
  if (tag === 'a') {
    const href = element.getAttribute('href') ?? ''
    const children = nodesFromDomChildren(element)
    if (element.classList.contains('md-file-link') || element.classList.contains('md-inline-file')) {
      return fileReferenceNodes(children, href)
    }
    const safeHref = safeProseHref(href)
    if (safeHref) return [elementNode('a', children, { href: safeHref })]
    const text = plainInlineText(children).trim()
    if (href && href.startsWith('#') && text) {
      return [elementNode('a', children, { href })]
    }
    return fileReferenceNodes(children, href)
  }
  if (tag === 'img') {
    const alt = element.getAttribute('alt')?.trim()
    return alt ? [textNode(`[${alt}]`)] : []
  }
  if (tag === 'br') return [elementNode('br')]
  if (tag === 'hr') return [elementNode('hr')]
  if (tag === 'table') {
    const converted = tableNodeFromElement(element)
    return converted ? [converted] : []
  }
  if (tag === 'ol') {
    const start = Number(element.getAttribute('start') ?? '1')
    return [elementNode(tag, nodesFromDomChildren(element), Number.isFinite(start) && start !== 1 ? { orderedStart: start } : {})]
  }
  if (tag === 'summary') {
    const children = nodesFromDomChildren(element)
    return [elementNode('p', [elementNode('strong', children)])]
  }
  if (tag === 'div' && !element.classList.contains('md')) {
    return [elementNode('div', nodesFromDomChildren(element))]
  }
  const children = nodesFromDomChildren(element)
  if (tag === 'div') return children
  if (BLOCK_TAGS.has(tag) || ALLOWED_INLINE_TAGS.has(tag) || tag === 'a') {
    return [elementNode(tag, children)]
  }
  return children
}

function nodesFromDomChildren(element: Element): ProseNode[] {
  const nodes: ProseNode[] = []
  const children = [...element.childNodes]
  for (const child of children) nodes.push(...nodesFromDomNode(child))
  return nodes
}

function proseRootOf(node: Node): HTMLElement | null {
  const element = node instanceof Element ? node : node.parentElement
  return element?.closest<HTMLElement>('[data-assistant-prose]') ?? null
}

function clipRangeToElement(range: Range, element: HTMLElement): Range | null {
  if (!range.intersectsNode(element)) return null
  const clipped = range.cloneRange()
  try {
    if (range.comparePoint(element, 0) === 0) clipped.setStart(element, 0)
    const endOffset = element.childNodes.length
    if (range.comparePoint(element, endOffset) === 0) clipped.setEnd(element, endOffset)
  } catch {
    return null
  }
  if (clipped.collapsed) return null
  if (!clipped.toString().trim()) return null
  return clipped
}

/** Extract clean HTML and readable text from a completed assistant message body. */
export function assistantMessageClipboard(body: HTMLElement | null): ProseClipboardPayload | null {
  if (!body) return null
  const roots = [...body.querySelectorAll<HTMLElement>('[data-assistant-prose]')]
  if (!roots.length) return null
  const nodes = roots.flatMap((root) => nodesFromDomNode(root))
  return buildPayload(nodes)
}

/** Extract clean HTML and readable text from a selection inside one assistant reply. */
export function selectionProseClipboard(root: HTMLElement, selection: Selection | null = document.getSelection()): ProseClipboardPayload | null {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null
  const range = selection.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) return null
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
  const startElement = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement
  const endElement = range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement
  if (isIgnoredBoundary(startElement) || isIgnoredBoundary(endElement)) return null
  const startProse = proseRootOf(range.startContainer)
  const endProse = proseRootOf(range.endContainer)
  if (!startProse || !endProse || !root.contains(startProse) || !root.contains(endProse)) return null
  const startMessage = startProse.closest('.msg-assistant')
  const endMessage = endProse.closest('.msg-assistant')
  if (!startMessage || startMessage !== endMessage) return null
  const proseRoots = [...startMessage.querySelectorAll<HTMLElement>('[data-assistant-prose]')]
  const nodes: ProseNode[] = []
  for (const proseRoot of proseRoots) {
    const clipped = clipRangeToElement(range, proseRoot)
    if (!clipped) continue
    const fragment = clipped.cloneContents()
    for (const child of [...fragment.childNodes]) nodes.push(...nodesFromDomNode(child))
  }
  return buildPayload(nodes)
}

/**
 * Intercept copy events for selections inside assistant prose. Selections in
 * user bubbles, reasoning, tool rows, controls or inputs keep native behavior.
 */
export function installAssistantProseCopy(root: HTMLElement): () => void {
  const onCopy = (event: ClipboardEvent) => {
    if (event.defaultPrevented) return
    const payload = selectionProseClipboard(root)
    if (!payload || !event.clipboardData) return
    try {
      event.clipboardData.setData('text/html', payload.html)
      event.clipboardData.setData('text/plain', payload.text)
      event.preventDefault()
    } catch {
      // Native copy remains available when the synthetic clipboard rejects writes.
    }
  }
  document.addEventListener('copy', onCopy, true)
  return () => document.removeEventListener('copy', onCopy, true)
}

/** Write semantic HTML + plain text with a ClipboardItem, leaving fallback to callers. */
export async function writeProseClipboard(payload: ProseClipboardPayload): Promise<boolean> {
  if (typeof ClipboardItem === 'undefined' || typeof navigator.clipboard?.write !== 'function') return false
  try {
    await navigator.clipboard.write([new ClipboardItem({
      'text/html': new Blob([payload.html], { type: 'text/html' }),
      'text/plain': new Blob([payload.text], { type: 'text/plain' }),
    })])
    return true
  } catch {
    return false
  }
}