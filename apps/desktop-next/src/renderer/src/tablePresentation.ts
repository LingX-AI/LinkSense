export type MarkdownTableRows = readonly (readonly string[])[]

function normalizeTableCell(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/gu, ' ').trim()
}

/** Extract the rendered cell text in row order for copy and export actions. */
export function tableRowsFromElement(table: HTMLTableElement | null): string[][] {
  if (!table) return []
  return Array.from(table.rows, row =>
    Array.from(row.cells, cell => normalizeTableCell(cell.textContent)),
  )
}

/** Tab-separated rows paste cleanly into spreadsheets from the clipboard. */
export function tableClipboardText(rows: MarkdownTableRows): string {
  return rows.map(row => row.join('\t')).join('\n')
}

function csvCell(value: string): string {
  return /[",\r\n]/u.test(value) ? `"${value.replace(/"/gu, '""')}"` : value
}

/** RFC 4180-style CSV for downloading a rendered table. */
export function tableCsvText(rows: MarkdownTableRows): string {
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n')
}
