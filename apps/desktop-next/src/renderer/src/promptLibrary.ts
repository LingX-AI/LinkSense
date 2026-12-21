import { z } from 'zod'

export interface PromptTemplate {
  id: string
  title: string
  content: string
}

export type PromptLibraryStorage = Pick<Storage, 'getItem' | 'setItem'>

export const promptLibraryStorageKey = 'linksense:prompt-library'

const titleLimit = 120
const contentLimit = 64 * 1024
const templateSchema = z.object({
  id: z.string().min(1).max(128),
  title: z.string().trim().min(1).max(titleLimit),
  content: z.string().trim().min(1).max(contentLimit),
})
const librarySchema = z.array(templateSchema).max(200)

export function readPromptLibrary(storage: PromptLibraryStorage): PromptTemplate[] {
  try {
    const parsed = librarySchema.safeParse(JSON.parse(storage.getItem(promptLibraryStorageKey) ?? '[]'))
    return parsed.success ? parsed.data : []
  } catch {
    return []
  }
}

export function writePromptLibrary(storage: PromptLibraryStorage, templates: readonly PromptTemplate[]): void {
  try {
    storage.setItem(promptLibraryStorageKey, JSON.stringify(templates))
  } catch {
    // Storage can be unavailable; the dialog keeps working in memory.
  }
}

export function promptTemplateId(): string {
  return crypto.randomUUID()
}

/** Returns null when either field is empty; the dialog keeps the draft open. */
export function createPromptTemplate(input: { title: string; content: string }, id: string): PromptTemplate | null {
  const title = input.title.trim()
  const content = input.content.trim()
  if (!title || !content) return null
  return {
    id,
    title: [...title].slice(0, titleLimit).join('').trim(),
    content: content.slice(0, contentLimit),
  }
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
