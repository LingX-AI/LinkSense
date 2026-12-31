const MAX_HTML_LENGTH = 1_000_000
const MAX_LABEL_LENGTH = 500

export interface PastedLinkCandidate {
  /** Visible label, normalized for matching against the clipboard's plain text. */
  label: string
  /** Safe destination to restore, or null when this anchor must stay plain text. */
  url: string | null
}

export interface InlineMarkdownLink {
  start: number
  end: number
  label: string
  url: string
}

function normalizeWhitespace(value: string) {
  return value.replace(/[\u200B-\u200D\uFEFF]/gu, '').replace(/\s+/gu, ' ').trim()
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function unescapeMarkdownText(value: string) {
  return value.replace(/\\([\\[\]()])/gu, '$1')
}

/** Only http(s) and email destinations are restored into composer Markdown. */
export function safeComposerLinkHref(raw: string | null | undefined): string | null {
  const value = raw?.trim()
  if (!value || /[\u0000-\u001F\u007F]/u.test(value)) return null
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return null
  }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return /\s/u.test(value) ? parsed.href : value
  if (parsed.protocol === 'mailto:') return /\s/u.test(value) ? parsed.href : value
  return null
}

function isLinkLabelItself(label: string, url: string) {
  const plainLabel = label.trim().replace(/\/$/u, '')
  const plainUrl = url.trim().replace(/\/$/u, '')
  if (!plainLabel) return true
  if (plainLabel === plainUrl) return true
  if (url.toLowerCase().startsWith('mailto:') &&
      plainLabel.toLowerCase() === url.slice('mailto:'.length).replace(/\/$/u, '').toLowerCase()) return true
  return false
}

export function markdownInlineLink(label: string, url: string): string {
  const href = safeComposerLinkHref(url)
  if (!href) return label
  const escapedLabel = normalizeWhitespace(label).replace(/([\\[\]])/gu, '\\$1')
  const destination = /[()<>\s]/u.test(href) ? `<${href}>` : href
  return `[${escapedLabel}](${destination})`
}

/**
 * Rebuilds the clipboard's plain text, replacing labels of HTML anchors with
 * Markdown links only when the HTML visible text and plain text align exactly.
 */
export function rebuildPastedLinks(
  plainText: string,
  candidates: readonly PastedLinkCandidate[],
  htmlVisibleText: string,
): string | null {
  if (!plainText || !candidates.length) return null
  if (normalizeWhitespace(plainText) !== normalizeWhitespace(htmlVisibleText)) return null

  let searchFrom = 0
  let outputCursor = 0
  let output = ''
  let converted = 0

  for (const candidate of candidates) {
    const label = normalizeWhitespace(candidate.label)
    if (!label) continue
    const pattern = new RegExp(label.split(' ').map(escapeRegExp).join('\\s+'), 'gu')
    pattern.lastIndex = searchFrom
    const match = pattern.exec(plainText)
    if (!match) return null
    const end = match.index + match[0].length

    if (candidate.url) {
      const before = plainText[match.index - 1]
      const opener = plainText[match.index - 2]
      // Keep image syntax and escaped link openers literal.
      if (before === '!' || before === '\\' || (before === '[' && (opener === '!' || opener === '\\'))) {
        searchFrom = end
        continue
      }
      output += plainText.slice(outputCursor, match.index)
      output += markdownInlineLink(label, candidate.url)
      outputCursor = end
      converted += 1
    }
    searchFrom = end
  }

  if (!converted) return null
  output += plainText.slice(outputCursor)
  return output
}

const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FIGCAPTION',
  'FIGURE', 'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI',
  'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TBODY', 'TFOOT', 'THEAD',
  'TR', 'UL',
])

function documentVisibleText(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? ''
  if (node.nodeType !== 1) return ''
  const element = node as Element
  const tag = element.tagName
  if (tag === 'BR') return '\n'
  const inner = Array.from(element.childNodes, documentVisibleText).join('')
  if (BLOCK_TAGS.has(tag)) return `\n${inner}\n`
  if (tag === 'TD' || tag === 'TH') return `${inner}\t`
  return inner
}

function removeHiddenElements(doc: Document) {
  doc.querySelectorAll('script, style, noscript, template').forEach(element => element.remove())
  for (const element of [...doc.querySelectorAll('body *')]) {
    if (!element.isConnected) continue
    if (element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true') {
      element.remove()
      continue
    }
    if (!(element instanceof HTMLElement)) continue
    const { display, visibility, opacity } = element.style
    if (display === 'none' || visibility === 'hidden' || visibility === 'collapse' ||
        (opacity !== '' && Number(opacity) === 0)) {
      element.remove()
    }
  }
}

function extractPastedLinkCandidates(doc: Document): PastedLinkCandidate[] {
  const candidates: PastedLinkCandidate[] = []
  for (const anchor of doc.querySelectorAll('a[href]')) {
    const rawLabel = anchor.textContent ?? ''
    const label = normalizeWhitespace(rawLabel)
    if (!label) continue
    const href = safeComposerLinkHref(anchor.getAttribute('href'))
    const blankLineLabel = /\n[ \t\r]*\n/u.test(rawLabel)
    const convertible = Boolean(
      href &&
      label.length <= MAX_LABEL_LENGTH &&
      !anchor.closest('pre, code') &&
      !blankLineLabel &&
      !isLinkLabelItself(label, href)
    )
    candidates.push({ label, url: convertible ? href : null })
  }
  return candidates
}

/**
 * Browser-side adapter: parses clipboard HTML in an inert document, never mounts
 * it, and restores meaningful links in the clipboard's plain text.
 */
export function restorePastedLinks(plainText: string, html: string): string | null {
  if (!plainText || !html) return null
  if (plainText.length > MAX_HTML_LENGTH || html.length > MAX_HTML_LENGTH) return null
  if (typeof DOMParser === 'undefined') return null
  let doc: Document
  try {
    doc = new DOMParser().parseFromString(html, 'text/html')
  } catch {
    return null
  }
  if (!doc.body) return null
  removeHiddenElements(doc)
  const visibleText = documentVisibleText(doc.body)
  const candidates = extractPastedLinkCandidates(doc)
  return rebuildPastedLinks(plainText, candidates, visibleText)
}

/**
 * Finds safe inline Markdown links for rendering sent user messages. Text
 * outside links (and copy/edit payloads) stays untouched.
 */
export function parseInlineMarkdownLinks(text: string): InlineMarkdownLink[] {
  const links: InlineMarkdownLink[] = []
  let index = 0
  while (index < text.length) {
    const char = text[index]
    if (char === '\\') {
      index += 2
      continue
    }
    if (char === '`') {
      let run = 1
      while (text[index + run] === '`') run++
      const fence = '`'.repeat(run)
      const closing = text.indexOf(fence, index + run)
      if (closing !== -1) {
        index = closing + run
        continue
      }
      index += run
      continue
    }
    if (char !== '[' || text[index - 1] === '!') {
      index += 1
      continue
    }

    const start = index
    let cursor = index + 1
    let rawLabel = ''
    let labelEnd = -1
    while (cursor < text.length) {
      const current = text[cursor]
      if (current === '\\' && cursor + 1 < text.length) {
        rawLabel += current + text[cursor + 1]
        cursor += 2
        continue
      }
      if (current === '[') break
      if (current === ']') {
        labelEnd = cursor
        break
      }
      rawLabel += current
      cursor += 1
    }
    if (labelEnd < 0 || text[labelEnd + 1] !== '(' || /\n[ \t\r]*\n/u.test(rawLabel)) {
      index = start + 1
      continue
    }

    let destinationStart = labelEnd + 2
    while (destinationStart < text.length && /[ \t\n]/u.test(text[destinationStart])) destinationStart++
    let destination = ''
    let closeParen = -1
    if (text[destinationStart] === '<') {
      const closingAngle = text.indexOf('>', destinationStart + 1)
      if (closingAngle < 0) {
        index = start + 1
        continue
      }
      destination = text.slice(destinationStart + 1, closingAngle)
      let close = closingAngle + 1
      while (close < text.length && /[ \t\n]/u.test(text[close])) close++
      if (text[close] === ')') closeParen = close
    } else {
      let depth = 0
      let current = destinationStart
      while (current < text.length) {
        const part = text[current]
        if (part === '\\' && current + 1 < text.length) {
          destination += part + text[current + 1]
          current += 2
          continue
        }
        if (part === '\n') break
        if (part === '(') {
          depth += 1
          destination += part
          current += 1
          continue
        }
        if (part === ')') {
          if (depth === 0) {
            closeParen = current
            break
          }
          depth -= 1
          destination += part
          current += 1
          continue
        }
        destination += part
        current += 1
      }
    }
    if (closeParen < 0) {
      index = start + 1
      continue
    }

    const label = unescapeMarkdownText(rawLabel).replace(/\s+/gu, ' ').trim()
    const url = safeComposerLinkHref(unescapeMarkdownText(destination.trim()))
    if (!label || !url) {
      index = start + 1
      continue
    }
    links.push({ start, end: closeParen + 1, label, url })
    index = closeParen + 1
  }
  return links
}