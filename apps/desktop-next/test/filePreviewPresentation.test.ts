import assert from 'node:assert/strict'
import test from 'node:test'
import {
  codePreviewLanguage,
  filePreviewKind,
  spreadsheetReference,
} from '../src/renderer/src/filePreviewPresentation.ts'

test('routes rendered document formats to their native preview', () => {
  assert.equal(filePreviewKind('md', true, false), 'markdown')
  assert.equal(filePreviewKind('MARKDOWN', true, false), 'markdown')
  assert.equal(filePreviewKind('html', true, false), 'html')
  assert.equal(filePreviewKind('pdf', false, false), 'pdf')
  assert.equal(filePreviewKind('docx', false, true), 'docx')
  assert.equal(filePreviewKind('CSV', true, false), 'spreadsheet')
  assert.equal(filePreviewKind('XLSX', false, false), 'spreadsheet')
  assert.equal(filePreviewKind('png', false, false), 'image')
})

test('falls back to source only for text and rejects unknown binary files', () => {
  assert.equal(filePreviewKind('ts', true, false), 'source')
  assert.equal(filePreviewKind('zip', false, false), 'unsupported')
  assert.equal(filePreviewKind('docx', false, false), 'unsupported')
})

test('selected cells identify the worksheet and quote apostrophes without changing the selection', () => {
  assert.equal(spreadsheetReference("May's Plan", 'B12', 'D12'), "'May''s Plan'!B12:D12")
  assert.equal(spreadsheetReference('费用', 'AA7', 'AA7'), "'费用'!AA7")
  assert.equal(spreadsheetReference('', 'C2', 'C2'), 'C2')
})

test('maps filename extensions onto syntax grammars without provider-specific rules', () => {
  assert.equal(codePreviewLanguage('TS'), 'typescript')
  assert.equal(codePreviewLanguage('py'), 'python')
  assert.equal(codePreviewLanguage('rs'), 'rust')
  assert.equal(codePreviewLanguage(''), 'plain')
})
