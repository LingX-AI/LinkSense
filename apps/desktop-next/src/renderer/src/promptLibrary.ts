import { z } from 'zod'

export interface PromptTemplate {
  id: string
  title: string
  content: string
}

export type PromptLibraryStorage = Pick<Storage, 'getItem' | 'setItem'>

export const promptLibraryStorageKey = 'linksense:prompt-library'

export const promptLimit = 200
export const titleLimit = 120
export const contentLimit = 64 * 1024
const templateSchema = z.object({
  id: z.string().min(1).max(128),
  title: z.string().trim().min(1).max(titleLimit),
  content: z.string().trim().min(1).max(contentLimit),
})
// Older builds allowed adding more than the limit. Keep those entries readable.
const librarySchema = z.array(templateSchema)

export function readPromptLibrary(storage?: PromptLibraryStorage): PromptTemplate[] | null {
  try {
    const raw = (storage ?? localStorage).getItem(promptLibraryStorageKey)
    const parsed = librarySchema.safeParse(JSON.parse(raw ?? '[]'))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function writePromptLibrary(
  storage: PromptLibraryStorage | undefined,
  templates: readonly PromptTemplate[],
  previous?: readonly PromptTemplate[],
): boolean {
  try {
    const current = readPromptLibrary(storage)
    if (!current || templates.length > Math.max(promptLimit, current.length)) return false
    if (previous && (current.length !== previous.length || current.some((item, i) =>
      item.id !== previous[i].id || item.title !== previous[i].title || item.content !== previous[i].content))) return false
    const parsed = librarySchema.safeParse(templates)
    if (!parsed.success) return false
    const target = storage ?? localStorage
    target.setItem(promptLibraryStorageKey, JSON.stringify(parsed.data))
    return true
  } catch {
    return false
  }
}

export function promptTemplateId(): string {
  return crypto.randomUUID()
}

export function createPromptTemplate(input: { title: string; content: string }, id: string): PromptTemplate | null {
  const parsed = templateSchema.safeParse({ id, ...input })
  return parsed.success ? parsed.data : null
}

/** Adds a new template to the top or replaces the matching one in place. */
export function savePromptTemplate(templates: readonly PromptTemplate[], template: PromptTemplate): PromptTemplate[] {
  if (!templates.some(item => item.id === template.id)) return [template, ...templates]
  return templates.map(item => item.id === template.id ? template : item)
}

export function removePromptTemplate(templates: readonly PromptTemplate[], id: string): PromptTemplate[] {
  return templates.filter(item => item.id !== id)
}

/** Inserts a template after the current draft, or replaces an empty draft. */
export function insertPromptTemplate(text: string, content: string): string {
  const template = content.trim()
  if (!template) return text
  const trimmed = text.trimEnd()
  return trimmed ? `${trimmed}\n\n${template}` : template
}
