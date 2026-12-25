import path from 'node:path'

export interface MarkdownSaveDialogResult {
  canceled: boolean
  filePath?: string
}

type ChooseMarkdownPath = (suggestedName: string) => Promise<MarkdownSaveDialogResult>
type WriteMarkdownFile = (filePath: string, data: string) => Promise<void>

const MAX_MARKDOWN_LENGTH = 64 * 1024 * 1024

export function markdownFileName(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  const name = raw ? path.basename(raw) : ''
  if (!name || name === '.' || name === '..') return 'chat.md'
  return name.toLowerCase().endsWith('.md') ? name : `${name}.md`
}

export async function saveMarkdownFile(
  value: unknown,
  suggestedName: unknown,
  choosePath: ChooseMarkdownPath,
  writeFile: WriteMarkdownFile,
): Promise<boolean> {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_MARKDOWN_LENGTH) {
    throw new Error('Expected Markdown content')
  }
  const result = await choosePath(markdownFileName(suggestedName))
  if (result.canceled || !result.filePath) return false
  await writeFile(result.filePath, value)
  return true
}
