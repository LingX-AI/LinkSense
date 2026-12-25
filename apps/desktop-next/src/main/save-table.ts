import path from 'node:path'

export interface TableSaveDialogResult {
  canceled: boolean
  filePath?: string
}

type ChooseTablePath = (suggestedName: string) => Promise<TableSaveDialogResult>
type WriteTableFile = (filePath: string, data: string) => Promise<void>

const MAX_TABLE_LENGTH = 64 * 1024 * 1024

export function tableFileName(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  const name = raw ? path.basename(raw) : ''
  if (!name || name === '.' || name === '..') return 'table.csv'
  return name.toLowerCase().endsWith('.csv') ? name : `${name}.csv`
}

export async function saveTableFile(
  value: unknown,
  suggestedName: unknown,
  choosePath: ChooseTablePath,
  writeFile: WriteTableFile,
): Promise<boolean> {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TABLE_LENGTH) {
    throw new Error('Expected table content')
  }
  const result = await choosePath(tableFileName(suggestedName))
  if (result.canceled || !result.filePath) return false
  await writeFile(result.filePath, value)
  return true
}
