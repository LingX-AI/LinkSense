import { useLayoutEffect } from 'react'
import type { DraftQuote, DraftQuoteSource } from './promptQuotes'

const contentSelector = '[data-quote-content]'

function closestElement(node: Node | null): Element | null {
  if (!node) return null
  return node instanceof Element ? node : node.parentElement
}

export function quoteMessageElement(node: Node | null): HTMLElement | null {
  return closestElement(node)?.closest<HTMLElement>('[data-message-id]') ?? null
}

export function quoteContentElement(node: Node | null): HTMLElement | null {
  return closestElement(node)?.closest<HTMLElement>('.md, .bubble') ?? null
}

function textBoundary(container: HTMLElement, offset: number): { node: Text; offset: number } | null {
  if (!Number.isInteger(offset) || offset < 0) return null
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  let remaining = offset
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    if (remaining <= node.data.length) return { node, offset: remaining }
    remaining -= node.data.length
  }
  return null
}

function offsetWithin(container: HTMLElement, node: Node, offset: number): number | null {
  const before = document.createRange()
  try {
    before.setStart(container, 0)
    before.setEnd(node, offset)
  } catch {
    return null
  }
  return before.toString().length
}

export function quoteSourceFromRange(range: Range, messageId: string): DraftQuoteSource | undefined {
  if (messageId.includes('optimistic-') || messageId.startsWith('cloud-local-')) return undefined
  const startContent = quoteContentElement(range.startContainer)
  const endContent = quoteContentElement(range.endContainer)
  const startContentId = startContent?.dataset.quoteContent
  const endContentId = endContent?.dataset.quoteContent
  if (!startContent || !endContent || !startContentId || !endContentId) return undefined
  const startOffset = offsetWithin(startContent, range.startContainer, range.startOffset)
  const endOffset = offsetWithin(endContent, range.endContainer, range.endOffset)
  if (startOffset === null || endOffset === null) return undefined
  if (startContent === endContent && endOffset <= startOffset) return undefined
  return {
    messageId,
    startContent: startContentId,
    startOffset,
    endContent: endContentId,
    endOffset,
  }
}

function compactText(value: string) {
  return value.replace(/\s+/g, '')
}

function resolveQuoteRange(quote: DraftQuote): Range | null {
  const source = quote.source
  if (!source) return null
  const message = document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(source.messageId)}"]`)
  if (!message) return null
  const contents = [...message.querySelectorAll<HTMLElement>(contentSelector)]
  const startContent = contents.find(element => element.dataset.quoteContent === source.startContent)
  const endContent = contents.find(element => element.dataset.quoteContent === source.endContent)
  if (!startContent || !endContent) return null
  const start = textBoundary(startContent, source.startOffset)
  const end = textBoundary(endContent, source.endOffset)
  if (!start || !end) return null
  const range = document.createRange()
  try {
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
  } catch {
    return null
  }
  if (range.collapsed) return null
  const expected = compactText(quote.text)
  const actual = compactText(range.toString())
  if (!expected || !actual || !actual.startsWith(expected) && !expected.startsWith(actual)) return null
  return range
}

export function useDraftQuoteHighlights(quotes: readonly DraftQuote[], highlightName: string) {
  useLayoutEffect(() => {
    if (!('highlights' in CSS) || typeof Highlight === 'undefined') return
    let frame: number | undefined
    const apply = () => {
      frame = undefined
      const ranges = quotes.flatMap(quote => {
        const range = resolveQuoteRange(quote)
        return range ? [range] : []
      })
      if (ranges.length) CSS.highlights.set(highlightName, new Highlight(...ranges))
      else CSS.highlights.delete(highlightName)
    }
    apply()
    if (!quotes.some(quote => quote.source)) {
      return () => { CSS.highlights.delete(highlightName) }
    }
    const observer = new MutationObserver(records => {
      if (frame !== undefined) return
      const messageChanged = records.some(record => {
        if (record.target instanceof Element && record.target.closest('[data-message-id]')) return true
        return [...record.addedNodes, ...record.removedNodes].some(node =>
          node instanceof Element && (node.matches('[data-message-id]') || node.querySelector('[data-message-id]')))
      })
      if (messageChanged) frame = window.requestAnimationFrame(apply)
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      if (frame !== undefined) window.cancelAnimationFrame(frame)
      CSS.highlights.delete(highlightName)
    }
  }, [highlightName, quotes])
}
