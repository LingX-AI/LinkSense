import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader, type FileEntry } from '@zip.js/zip.js/lib/zip-core-native.js'
import { XMLParser } from 'fast-xml-parser'
import Papa from 'papaparse'
import { z } from 'zod'
import { maxWorkbookBytes } from '../../shared/spreadsheet.ts'

export type SpreadsheetInput =
  | { kind: 'csv' | 'tsv'; text: string; truncated: boolean }
  | { kind: 'xlsx'; bytes: Uint8Array }

export interface SpreadsheetSheet {
  name: string
  rows: string[][]
  limited: boolean
}

const maxRows = 1_000
const maxColumns = 40
const maxCharactersPerCell = 8_192
const maxSheets = 16
const maxExpandedBytes = 32 * 1024 * 1024
const maxXmlBytes = 8 * 1024 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true })

function limitedCell(sheet: SpreadsheetSheet, value: string): string {
  if (value.length <= maxCharactersPerCell) return value
  sheet.limited = true
  return value.slice(0, maxCharactersPerCell).replace(/[\uD800-\uDBFF]$/u, '') + '…'
}

function delimitedSheet(input: Extract<SpreadsheetInput, { text: string }>): SpreadsheetSheet {
  const { data, errors } = Papa.parse<string[]>(input.text, {
    delimiter: input.kind === 'tsv' ? '\t' : '',
    // Distinguish a final newline at the limit from an empty row followed by more data.
    preview: maxRows + 2,
  })
  if (errors.some(error => error.code !== 'UndetectableDelimiter' &&
      !(input.truncated && error.code === 'MissingQuotes' && error.row === data.length - 1))) {
    throw new Error('Invalid spreadsheet text')
  }
  // The last record may be cut in the middle of a quoted, multi-line value.
  const last = data.at(-1)
  if (input.truncated || (last?.length === 1 && last[0] === '')) data.pop()
  const sheet: SpreadsheetSheet = { name: '', rows: [], limited: input.truncated || data.length > maxRows }
  for (const row of data.slice(0, maxRows)) {
    if (row.length > maxColumns) sheet.limited = true
    sheet.rows.push(row.slice(0, maxColumns).map(value => limitedCell(sheet, value)))
  }
  return sheet
}

const workbook = z.object({
  workbook: z.object({ sheets: z.object({ sheet: z.array(z.object({
    '@name': z.string().min(1).max(255),
    '@id': z.string(),
    '@state': z.string().optional(),
  })) }) }),
})
const relationships = z.object({
  Relationships: z.object({ Relationship: z.array(z.object({
    '@Id': z.string(),
    '@Type': z.string(),
    '@Target': z.string(),
    '@TargetMode': z.string().optional(),
  })) }),
})
const text = z.object({ '#text': z.string().optional() })
const richText = z.object({ t: text.optional(), r: z.array(z.object({ t: text.optional() })).optional() })
const strings = z.object({ sst: z.object({ si: z.array(richText).optional() }) })
const cell = z.object({
  '@r': z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}$/u).optional(),
  '@t': z.string().optional(),
  v: text.optional(),
  f: text.optional(),
  is: richText.optional(),
})
const row = z.object({ '@r': z.string().regex(/^[1-9]\d{0,6}$/u).optional(), c: z.array(cell).optional() })
const worksheet = z.object({ worksheet: z.object({ sheetData: z.object({ row: z.array(row).optional() }) }) })

function readString(value: z.infer<typeof richText>): string {
  return value.t?.['#text'] ?? value.r?.map(run => run.t?.['#text'] ?? '').join('') ?? ''
}

function cellValue(value: z.infer<typeof cell>, shared: string[]): string {
  const cached = value.v?.['#text']
  // Render a cached result or the literal expression. Never evaluate a formula or follow a link.
  if (!cached && value.f?.['#text']) return '=' + value.f['#text']
  if (value.is) return readString(value.is)
  if (!cached) return ''
  if (value['@t'] === 's') {
    const entry = shared[Number(cached)]
    if (entry === undefined) throw new Error('Missing shared string')
    return entry
  }
  if (value['@t'] === 'b') return cached === '1' || cached === 'true' ? 'TRUE' : 'FALSE'
  return cached
}

async function xml(entries: Map<string, FileEntry>, part: string): Promise<unknown> {
  const entry = entries.get(part)
  if (!entry || entry.uncompressedSize > maxXmlBytes) throw new Error('Missing or oversized worksheet part')
  if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) throw new Error('Unsupported compression')
  const bytes = await entry.getData(new Uint8ArrayWriter(), {
    useWebWorkers: false,
    useCompressionStream: true,
    checkSignature: true,
    checkOverlappingEntry: true,
  })
  const source = utf8.decode(bytes)
  if (/<!DOCTYPE|<!ENTITY/iu.test(source)) throw new Error('Unsupported XML declaration')
  let count = 0
  const arrays = new Set(['sheet', 'Relationship', 'si', 'row', 'c', 'r'])
  const parser = new XMLParser({
    ignoreAttributes: false,
    removeNSPrefix: true,
    attributeNamePrefix: '@',
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
    ignoreDeclaration: true,
    alwaysCreateTextNode: true,
    isArray: (key, _path, _leaf, attribute) => !attribute && arrays.has(key),
    maxNestedTags: 32,
    updateTag(name) {
      if (++count > 200_000) throw new Error('Too many XML elements')
      return name
    },
  })
  return parser.parse(source, true)
}

function columnIndex(reference: string): number {
  let column = 0
  for (const letter of reference) {
    if (letter < 'A' || letter > 'Z') break
    column = column * 26 + letter.charCodeAt(0) - 64
  }
  return column - 1
}

async function workbookSheets(bytes: Uint8Array): Promise<SpreadsheetSheet[]> {
  if (bytes.byteLength > maxWorkbookBytes) throw new Error('Workbook too large')
  const archive = new ZipReader(new Uint8ArrayReader(bytes), { strictness: 'strict' })
  try {
    const entries = new Map<string, FileEntry>()
    let expanded = 0
    let count = 0
    for await (const entry of archive.getEntriesGenerator()) {
      expanded += entry.uncompressedSize
      if (++count > 1_024 || expanded > maxExpandedBytes || entry.encrypted || entries.has(entry.filename)) {
        throw new Error('Unsupported workbook archive')
      }
      if (!entry.directory) entries.set(entry.filename, entry)
    }
    const book = workbook.parse(await xml(entries, 'xl/workbook.xml'))
    const rels = relationships.parse(await xml(entries, 'xl/_rels/workbook.xml.rels'))
    const targets = new Map<string, string>()
    for (const link of rels.Relationships.Relationship) {
      if (!link['@Type'].endsWith('/worksheet') || (link['@TargetMode'] ?? 'Internal') !== 'Internal') continue
      const part = link['@Target'].replace(/^\/xl\//u, '')
      if (!/^worksheets\/[^/\\:?#]+\.xml$/u.test(part) || targets.has(link['@Id'])) {
        throw new Error('Invalid worksheet reference')
      }
      targets.set(link['@Id'], 'xl/' + part)
    }
    const shared = entries.has('xl/sharedStrings.xml')
      ? strings.parse(await xml(entries, 'xl/sharedStrings.xml')).sst.si?.map(readString) ?? []
      : []
    const visible = book.workbook.sheets.sheet.filter(item => (item['@state'] ?? 'visible') === 'visible')
    const result: SpreadsheetSheet[] = []
    const visited = new Set<string>()
    // Repeated references to one large shared string must not inflate the renderer message.
    let characters = 2 * 1024 * 1024
    for (const item of visible.slice(0, maxSheets)) {
      const target = targets.get(item['@id'])
      const name = item['@name']
      if (!target || visited.has(target) || result.some(s => s.name === name)) throw new Error('Invalid worksheet')
      visited.add(target)
      const sheet: SpreadsheetSheet = { name, rows: [], limited: visible.length > maxSheets }
      const { sheetData } = worksheet.parse(await xml(entries, target)).worksheet
      let nextRow = 1
      for (const source of sheetData.row ?? []) {
        const firstCellRow = source.c?.[0]?.['@r']?.replace(/^[A-Z]+/u, '')
        const position = Number(source['@r'] ?? firstCellRow ?? nextRow)
        nextRow = position + 1
        if (position > maxRows) {
          sheet.limited = true
          continue
        }
        while (sheet.rows.length < position) sheet.rows.push([])
        const values = sheet.rows[position - 1]
        let nextColumn = 0
        for (const value of source.c ?? []) {
          if (value['@r'] && Number(value['@r'].replace(/^[A-Z]+/u, '')) !== position) {
            throw new Error('Mismatched cell address')
          }
          const index = value['@r'] ? columnIndex(value['@r']) : nextColumn
          nextColumn = index + 1
          if (index >= maxColumns || characters <= 0) {
            sheet.limited = true
            continue
          }
          const content = limitedCell(sheet, cellValue(value, shared))
          characters -= content.length
          values[index] = content
        }
      }
      result.push(sheet)
    }
    if (!result.length) throw new Error('No visible worksheets')
    return result
  } finally {
    await archive.close()
  }
}

export async function readSpreadsheet(input: SpreadsheetInput): Promise<SpreadsheetSheet[]> {
  if (input.kind === 'xlsx') return workbookSheets(input.bytes)
  return [delimitedSheet(input)]
}
