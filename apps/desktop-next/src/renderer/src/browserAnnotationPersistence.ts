import {
  browserAnnotationDraftSchema,
  desktopBrowserAnnotationLimit,
  type BrowserAnnotationDraft,
} from '../../shared/in-app-browser.ts'

export const browserAnnotationStoragePrefix = 'linksense.browserAnnotations.v1:'
export const browserAnnotationPageInfoStorageKey = 'linksense.browserAnnotations.includePageInfo.v1'
export const browserAnnotationPersistenceLimit = 1_800_000

export function browserAnnotationStorageKey(scopeKey: string): string {
  return `${browserAnnotationStoragePrefix}${scopeKey}`
}

/**
 * Serialize unsent annotations for localStorage. Screenshots dominate size, so drop
 * the largest screenshots first and keep every annotation's selector/note/context.
 */
export function serializeBrowserAnnotationDrafts(
  drafts: readonly BrowserAnnotationDraft[],
  maxChars = browserAnnotationPersistenceLimit,
): string {
  let current = drafts.slice(-desktopBrowserAnnotationLimit).map(annotation => ({ ...annotation }))
  let raw = JSON.stringify(current)
  if (raw.length <= maxChars) return raw
  const screenshotOrder = current
    .map((annotation, index) => ({ index, size: annotation.screenshot?.data.length ?? 0 }))
    .filter(entry => entry.size > 0)
    .sort((a, b) => b.size - a.size)
  for (const entry of screenshotOrder) {
    const annotation = current[entry.index]
    if (!annotation) continue
    const { screenshot: _screenshot, ...withoutScreenshot } = annotation
    current[entry.index] = withoutScreenshot
    raw = JSON.stringify(current)
    if (raw.length <= maxChars) break
  }
  while (raw.length > maxChars && current.length > 0) {
    current = current.slice(1)
    raw = JSON.stringify(current)
  }
  return raw
}

export function restoreBrowserAnnotationDrafts(raw: string | null | undefined): BrowserAnnotationDraft[] {
  if (!raw) return []
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return [] }
  if (!Array.isArray(parsed)) return []
  const restored: BrowserAnnotationDraft[] = []
  const seen = new Set<string>()
  for (const entry of parsed.slice(-desktopBrowserAnnotationLimit)) {
    const result = browserAnnotationDraftSchema.safeParse(entry)
    if (!result.success || seen.has(result.data.id)) continue
    seen.add(result.data.id)
    restored.push({ ...result.data, included: result.data.included !== false })
  }
  return restored
}

/**
 * A send clears only the exact versions that were delivered. Annotations added or
 * edited while the send was in flight remain as drafts for the next message.
 */
export function removeSentBrowserAnnotations(
  previous: readonly BrowserAnnotationDraft[],
  sent: readonly BrowserAnnotationDraft[],
): BrowserAnnotationDraft[] {
  const sentById = new Map(sent.map(annotation => [annotation.id, annotation]))
  return previous.filter(annotation => {
    const delivered = sentById.get(annotation.id)
    if (!delivered) return true
    return JSON.stringify(annotation) !== JSON.stringify(delivered)
  })
}