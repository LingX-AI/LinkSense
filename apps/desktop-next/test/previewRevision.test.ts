import assert from 'node:assert/strict'
import test from 'node:test'
import i18next from 'i18next'
import { enUS } from '../src/renderer/src/i18n/en-US.ts'
import { zhCN } from '../src/renderer/src/i18n/zh-CN.ts'
import { appendRevisionRequest, diffReviewRequest, previewExcerpt, revisionRequest } from '../src/renderer/src/previewRevision.ts'

const i18n = i18next.createInstance()
await i18n.init({
  lng: 'en-US',
  fallbackLng: 'zh-CN',
  resources: { 'en-US': { translation: enUS }, 'zh-CN': { translation: zhCN } },
})

test('a file annotation includes only the selected excerpt and user feedback in the chosen language', () => {
  const request = revisionRequest('budget.md', 'Tax 6%\nFee 80', 'Update the total', i18n.t)
  assert.match(request, /budget\.md/)
  assert.match(request, /Tax 6%/)
  assert.match(request, /Fee 80/)
  assert.match(request, /Update the total/)
  assert.match(request, /new file/)
  assert.equal(appendRevisionRequest('keep this\n', request), 'keep this\n\n\n' + request)
  assert.equal(appendRevisionRequest('', request), request)
  const whole = revisionRequest('brief.docx', '', '补充结论', i18n.getFixedT('zh-CN'))
  assert.match(whole, /brief\.docx/)
  assert.match(whole, /补充结论/)
  assert.doesNotMatch(whole, /Tax 6%|选段/)
})

test('blank feedback is rejected and oversized excerpts are explicitly bounded without breaking Unicode', () => {
  assert.equal(revisionRequest('budget.md', 'quote', '   ', i18n.t), '')
  assert.equal(previewExcerpt('   '), '')
  assert.equal(previewExcerpt('a'.repeat(3999) + '💡' + 'end'), 'a'.repeat(3999) + '…')
  assert.equal(previewExcerpt('short'), 'short')
})

test('diff feedback preserves the old and new source locations and skips blank notes', () => {
  const request = diffReviewRequest([
    { file: 'src/old.ts', side: 'old', line: 7, text: '  oldCall()', feedback: 'Keep the guard' },
    { file: 'src/new.ts', side: 'new', line: 12, text: '  newCall()', feedback: '  Add coverage  ' },
    { file: 'skipped.ts', side: 'new', line: 1, text: '', feedback: ' ' },
  ], i18n.t)
  assert.match(request, /"src\/old\.ts" · old line 7\n"  oldCall\(\)"\nKeep the guard/)
  assert.match(request, /"src\/new\.ts" · new line 12\n"  newCall\(\)"\nAdd coverage/)
  assert.doesNotMatch(request, /skipped\.ts/)
  assert.equal(diffReviewRequest([], i18n.t), '')
})
