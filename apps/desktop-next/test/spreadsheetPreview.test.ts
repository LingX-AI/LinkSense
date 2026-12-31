import assert from 'node:assert/strict'
import test from 'node:test'
import { workbook } from './spreadsheetFixture.ts'
import { readSpreadsheet } from '../src/renderer/src/spreadsheetData.ts'
import { spreadsheetColumn } from '../src/renderer/src/filePreviewPresentation.ts'

test('CSV and TSV preserve leading zeroes, quoted delimiters, line breaks and literal formulas', async () => {
  const [sheet] = await readSpreadsheet({ kind: 'csv', text: '\uFEFFsku,name\n001,"A, B"\n002,"long\nname"\n003,=1+2\n', truncated: false })
  assert.deepEqual(sheet.rows, [['sku', 'name'], ['001', 'A, B'], ['002', 'long\nname'], ['003', '=1+2']])
  const [tsv] = await readSpreadsheet({ kind: 'tsv', text: 'a\tb\n21\t22', truncated: false })
  assert.deepEqual(tsv.rows[1], ['21', '22'])
  assert.deepEqual([0, 25, 26, 39].map(spreadsheetColumn), ['A', 'Z', 'AA', 'AN'])
})

test('truncation drops incomplete CSV records and bounds very wide or long previews', async () => {
  const [short] = await readSpreadsheet({ kind: 'csv', text: 'A,B\n1,2\n3,"half', truncated: true })
  assert.deepEqual(short.rows, [['A', 'B'], ['1', '2']])
  assert.equal(short.limited, true)
  const [large] = await readSpreadsheet({ kind: 'csv', text: ('x,'.repeat(42) + '\n').repeat(1_100), truncated: false })
  assert.equal(large.rows.length, 1_000)
  assert.equal(large.rows[0].length, 40)
  assert.equal(large.limited, true)
  const [gap] = await readSpreadsheet({ kind: 'csv', text: 'a,b\n'.repeat(1000) + '\nx,y', truncated: false })
  assert.equal(gap.limited, true)
})

test('empty and malformed text and workbooks cannot create misleading cell values', async () => {
  const [empty] = await readSpreadsheet({ kind: 'csv', text: '', truncated: false })
  assert.deepEqual(empty.rows, [])
  await assert.rejects(readSpreadsheet({ kind: 'csv', text: 'one,"unclosed', truncated: false }))
  const [sheet] = await readSpreadsheet({ kind: 'xlsx', bytes: await workbook('<worksheet><sheetData/></worksheet>') })
  assert.deepEqual(sheet.rows, [])
  const bad = await workbook('<worksheet><sheetData><row><c t="s"><v>999</v></c></row></sheetData></worksheet>')
  await assert.rejects(readSpreadsheet({ kind: 'xlsx', bytes: bad }))
})

test('long cells are bounded and CSV markup remains inert text', async () => {
  const large = 'x'.repeat(8191) + '💡'.repeat(200)
  const [sheet] = await readSpreadsheet({ kind: 'csv', text: '<a href=foo>test</a>,' + large, truncated: false })
  assert.equal(sheet.rows[0][0], '<a href=foo>test</a>')
  assert.equal(sheet.rows[0][1], 'x'.repeat(8191) + '…')
  assert.equal(sheet.limited, true)
})

test('an omitted row number still positions the value at its explicit cell address', async () => {
  const bytes = await workbook('<worksheet><sheetData><row><c r="C9"><v>17</v></c></row></sheetData></worksheet>')
  const [sheet] = await readSpreadsheet({ kind: 'xlsx', bytes })
  assert.equal(sheet.rows[8]?.[2], '17')
})

test('workbook order follows relationships, rich text, sparse cells and cached formulas remain read-only', async () => {
  const bytes = await workbook(`<worksheet><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="b"><v>1</v></c></row>
    <row r="3"><c r="B3"><f>2+3</f><v>5</v></c><c r="C3"><f>SUM(A1:B1)</f></c></row>
    <row r="1048576"><c r="XFD1048576"><v>outside</v></c></row>
  </sheetData></worksheet>`)
  const sheets = await readSpreadsheet({ kind: 'xlsx', bytes })
  assert.deepEqual(sheets.map(s => s.name), ['Quotes', 'Budget'])
  assert.equal(sheets[0].rows[0][0], 'Price & Qty')
  assert.equal(sheets[0].rows[0][2], 'TRUE')
  assert.equal(sheets[0].rows[2][1], '5')
  assert.equal(sheets[0].rows[2][2], '=SUM(A1:B1)')
  assert.equal(sheets[0].limited, true)
  assert.equal(sheets[1].rows[0][0], '001')
  assert.equal(JSON.stringify(sheets).includes('private'), false)
})

test('rejects malformed spreadsheets, external worksheet targets, entity declarations and oversized archives', async () => {
  const sheet = '<worksheet><sheetData/></worksheet>'
  for (const bytes of [
    new Uint8Array(20),
    await workbook(sheet, 'https://example.invalid/file.xml'),
    await workbook(sheet, '../external.xml'),
    await workbook('<!DOCTYPE worksheet [<!ENTITY test "x">]>' + sheet),
    await workbook('<worksheet><sheetData>' + ' '.repeat(8 * 1024 * 1024) + '</sheetData></worksheet>'),
  ]) {
    await assert.rejects(readSpreadsheet({ kind: 'xlsx', bytes }))
  }
})
