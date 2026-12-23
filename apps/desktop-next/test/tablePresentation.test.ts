import assert from 'node:assert/strict'
import test from 'node:test'

import { tableClipboardText, tableCsvText } from '../src/renderer/src/tablePresentation.ts'

const rows = [
  ['Name', 'Note', 'Amount'],
  ['Alice', 'Says "hello", then leaves', '1,200'],
  ['Bob', 'Line one\nLine two', '45'],
]

test('copying a table uses tab-separated rows', () => {
  assert.equal(
    tableClipboardText(rows),
    'Name\tNote\tAmount\nAlice\tSays "hello", then leaves\t1,200\nBob\tLine one\nLine two\t45',
  )
})

test('downloading a table escapes CSV fields with quotes, commas and line breaks', () => {
  assert.equal(
    tableCsvText(rows),
    'Name,Note,Amount\r\nAlice,"Says ""hello"", then leaves","1,200"\r\nBob,"Line one\nLine two",45',
  )
})
