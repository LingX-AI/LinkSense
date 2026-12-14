import type { TFunction } from 'i18next'
import { z } from 'zod'

const excerptLimit = 4_000
export const feedbackLimit = 4_000
const feedbackSchema = z.string().trim().min(1).max(feedbackLimit)

export function previewExcerpt(text: string): string {
  const excerpt = text.trim()
  if (excerpt.length <= excerptLimit) return excerpt
  return excerpt.slice(0, excerptLimit).replace(/[\uD800-\uDBFF]$/u, '') + '…'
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
