export type FilePreviewKind = 'markdown' | 'html' | 'pdf' | 'docx' | 'spreadsheet' | 'image' | 'source' | 'unsupported'

export function spreadsheetColumn(index: number): string {
  let column = ''
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    column = String.fromCharCode(65 + (value - 1) % 26) + column
  }
  return column
}

export function spreadsheetReference(sheet: string, first: string, last: string): string {
  const prefix = sheet ? "'" + sheet.replaceAll("'", "''") + "'!" : ''
  return prefix + first + (first === last ? '' : ':' + last)
}

const imageExtensions = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'])
const languageAliases: Record<string, string> = {
  cjs: 'javascript',
  h: 'c',
  hpp: 'cpp',
  js: 'javascript',
  kt: 'kotlin',
  kts: 'kotlin',
  mjs: 'javascript',
  ps1: 'powershell',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  sh: 'bash',
  ts: 'typescript',
  yml: 'yaml',
  zsh: 'bash',
}

export function codePreviewLanguage(extensionValue: string): string {
  const extension = extensionValue.toLowerCase()
  return (languageAliases[extension] ?? extension) || 'plain'
}

export function filePreviewKind(
  extensionValue: string,
  hasText: boolean,
  hasRenderedHtml: boolean,
): FilePreviewKind {
  const extension = extensionValue.toLowerCase()
  if (extension === 'md' || extension === 'markdown') return hasText ? 'markdown' : 'unsupported'
  if (extension === 'html' || extension === 'htm') return 'html'
  if (extension === 'pdf') return 'pdf'
  if (extension === 'docx') return hasRenderedHtml ? 'docx' : 'unsupported'
  if (extension === 'csv' || extension === 'tsv' || extension === 'xlsx') return 'spreadsheet'
  if (imageExtensions.has(extension)) return 'image'
  return hasText ? 'source' : 'unsupported'
}
