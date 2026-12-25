import type { TFunction } from 'i18next'
import { z } from 'zod'

const excerptLimit = 4_000
export const feedbackLimit = 4_000
const feedbackSchema = z.string().trim().min(1).max(feedbackLimit)

function boundedExcerpt(text: string): string {
  if (text.length <= excerptLimit) return text
  return text.slice(0, excerptLimit).replace(/[\uD800-\uDBFF]$/u, '') + '…'
}

export function previewExcerpt(text: string): string {
  return boundedExcerpt(text.trim())
}

export interface DiffComment {
  file: string
  line: number
  side: 'old' | 'new'
  text: string
  feedback: string
}

export function diffLineLabel({ line, side }: Pick<DiffComment, 'line' | 'side'>, t: TFunction): string {
  return t(side === 'old' ? 'changeReview.oldLineNumber' : 'changeReview.newLineNumber', { line })
}

export function diffReviewRequest(comments: Iterable<DiffComment>, t: TFunction): string {
  const notes = []
  for (const comment of comments) {
    const parsed = feedbackSchema.safeParse(comment.feedback)
    if (!parsed.success) continue
    notes.push(`${JSON.stringify(comment.file)} · ${diffLineLabel(comment, t)}\n${JSON.stringify(boundedExcerpt(comment.text))}\n${parsed.data}`)
  }
  return notes.length ? [t('changeReview.applyComments'), ...notes].join('\n\n') : ''
}

export function revisionRequest(file: string, excerpt: string, feedback: string, t: TFunction): string {
  const parsed = feedbackSchema.safeParse(feedback)
  if (!parsed.success) return ''
  const quote = previewExcerpt(excerpt)
  const values = { file: JSON.stringify(file), feedback: parsed.data }
  return quote
    ? t('previewRevision.selectionRequest', { ...values, excerpt: JSON.stringify(quote) })
    : t('previewRevision.fileRequest', values)
}

export function appendRevisionRequest(draft: string, request: string): string {
  if (!request) return draft
  return draft ? `${draft}\n\n${request}` : request
}
