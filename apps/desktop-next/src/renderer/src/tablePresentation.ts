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

/** Neutralize spreadsheet formula prefixes while keeping signed numbers numeric. */
function spreadsheetSafeCell(value: string): string {
  return /^[=@]/u.test(value) || /^[+-](?!\d)/u.test(value) ? `'${value}` : value
}

/** Tab-separated rows paste cleanly into spreadsheets from the clipboard. */
export function tableClipboardText(rows: MarkdownTableRows): string {
  return rows.map(row => row.map(spreadsheetSafeCell).join('\t')).join('\n')
}

function htmlEscape(value: string): string {
  return value.replace(/[&<>"']/gu, char => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char
  )
}

const HTML_CELL_STYLE = 'border:1px solid #999999;padding:4px 8px;text-align:left;vertical-align:top'

/** Formatted HTML fragment so rich-text targets paste a visible table instead of plain text. */
export function tableClipboardHtml(rows: MarkdownTableRows): string {
  if (!rows.length) return ''
  const cell = (tag: 'th' | 'td', value: string) =>
    `<${tag} style="${HTML_CELL_STYLE}">${htmlEscape(value)}</${tag}>`
  const [header, ...body] = rows
  const head = `<thead><tr>${header.map(value => cell('th', value)).join('')}</tr></thead>`
  const bodyRows = body.map(row => `<tr>${row.map(value => cell('td', value)).join('')}</tr>`).join('')
  const tbody = bodyRows ? `<tbody>${bodyRows}</tbody>` : ''
  return `<table border="1" cellspacing="0" cellpadding="6" style="border-collapse:collapse;border:1px solid #999999">${head}${tbody}</table>`
}

function csvCell(value: string): string {
  const safe = spreadsheetSafeCell(value)
  return /[",\r\n]/u.test(safe) ? `"${safe.replace(/"/gu, '""')}"` : safe
}

/** RFC 4180-style CSV for downloading a rendered table. */
export function tableCsvText(rows: MarkdownTableRows): string {
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n')
}
