import assert from 'node:assert/strict'
import test from 'node:test'

import { tableClipboardHtml, tableClipboardText, tableCsvText } from '../src/renderer/src/tablePresentation.ts'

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

test('copying a table also writes a formatted HTML table with escaped cell text', () => {
  const html = tableClipboardHtml([
    ['Name', 'Note'],
    ['Alice', 'A & B <tag>'],
  ])
  assert.match(html, /^<table[^>]*border="1"/u)
  assert.match(html, /<thead><tr><th[^>]*>Name<\/th><th[^>]*>Note<\/th><\/tr><\/thead>/u)
  assert.match(html, /<tbody><tr><td[^>]*>Alice<\/td><td[^>]*>A &amp; B &lt;tag&gt;<\/td><\/tr><\/tbody>/u)
  assert.equal(tableClipboardHtml([]), '')
})

test('downloading a table escapes CSV fields with quotes, commas and line breaks', () => {
  assert.equal(
    tableCsvText(rows),
    'Name,Note,Amount\r\nAlice,"Says ""hello"", then leaves","1,200"\r\nBob,"Line one\nLine two",45',
  )
})

test('spreadsheet exports neutralize formula prefixes without turning signed numbers into text', () => {
  const formulas = [
    ['Formula', 'Value'],
    ['=HYPERLINK("https://example.com")', '=1+1'],
    ['@SUM(A1)', '+cmd'],
    ['-42', '-5'],
    ['+12', 'plain'],
  ]
  assert.equal(
    tableCsvText(formulas),
    'Formula,Value\r\n"\'=HYPERLINK(""https://example.com"")",\'=1+1\r\n\'@SUM(A1),\'+cmd\r\n-42,-5\r\n+12,plain',
  )
  assert.equal(
    tableClipboardText(formulas),
    'Formula\tValue\n\'=HYPERLINK("https://example.com")\t\'=1+1\n\'@SUM(A1)\t\'+cmd\n-42\t-5\n+12\tplain',
  )
  assert.equal(
    tableClipboardText([['=1+1', '-3', '+7', '@x', '+cmd']]),
    "'=1+1\t-3\t+7\t'@x\t'+cmd",
  )
})
