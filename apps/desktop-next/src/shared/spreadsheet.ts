export const maxWorkbookBytes = 8 * 1024 * 1024

export interface PreviewData {
  /** Host-capped text, null for binary files. */
  content: string | null
  truncated: boolean
  /** Supplied only for a complete XLSX within the host's read budget. */
  workbook?: Uint8Array
}
