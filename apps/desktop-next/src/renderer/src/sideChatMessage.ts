import { enUS } from './i18n/en-US.ts'
import { zhCN } from './i18n/zh-CN.ts'
import { markdownParagraphStarts } from './messagePresentation.ts'

export function sideChatMessageForMain(label: string, text: string): string {
  const body = text.trim()
  return body ? `${label}\n${body}` : ''
}

// shortcut: typed copies of the origin line also match until messages store a structured source.
const origins = [enUS, zhCN].map(messages => messages.conversationActions.sideChatOrigin)

export function splitSideChatReplies(text: string): {
  plain: string
  replies: { start: number; label: string; markdown: string }[]
} {
  const headers: { start: number; label: string; body: number }[] = []
  if (text.includes('\n') && origins.some(label => text.includes(label))) {
    for (const start of markdownParagraphStarts(text, 'draft')) {
      const end = text.indexOf('\n', start)
      if (end === -1) break
      const label = text.slice(start, end).replace(/\r$/, '')
      if (origins.includes(label) && text[end + 1]?.trim()) headers.push({ start, label, body: end + 1 })
    }
  }
  return {
    plain: headers.length ? text.slice(0, headers[0].start).trimEnd() : text,
    replies: headers.map(({ start, label, body }, index) => ({
      start, label, markdown: text.slice(body, headers[index + 1]?.start).trimEnd(),
    })),
  }
}
