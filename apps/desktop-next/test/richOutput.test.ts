import assert from 'node:assert/strict'
import test from 'node:test'
import { knowledgeCitationRemarkPlugin, remarkKnowledgeCitations } from '../src/renderer/src/knowledgeCitationMarkdown.ts'

test('desktop citation markdown links only known references and leaves code untouched', () => {
  const tree = {
    type: 'root',
    children: [
      { type: 'paragraph', children: [{ type: 'text', value: '结论 [1] 和未知 [3]' }] },
      { type: 'code', value: '[1] inside code' },
    ],
  }
  remarkKnowledgeCitations([{ citation_no: 1, anchors: [] }])(tree)
  const paragraph = tree.children[0]
  assert.deepEqual(paragraph.children, [
    { type: 'text', value: '结论 ' },
    { type: 'link', url: '#linksense-citation-1', children: [{ type: 'text', value: '1' }] },
    { type: 'text', value: ' 和未知 ' },
    { type: 'text', value: '[3]' },
  ])
  assert.equal(tree.children[1].value, '[1] inside code')
})

test('desktop citation markdown inserts persisted anchor offsets into ordinary text', () => {
  const tree = {
    type: 'root',
    children: [{
      type: 'paragraph',
      children: [{ type: 'text', value: 'Alpha beta', position: { start: { offset: 0 }, end: { offset: 10 } } }],
    }],
  }
  remarkKnowledgeCitations([{ citation_no: 2, anchors: [{ after_offset_utf16: 5 }] }])(tree)
  assert.deepEqual(tree.children[0].children, [
    { type: 'text', value: 'Alpha' },
    { type: 'link', url: '#linksense-citation-2', children: [{ type: 'text', value: '2' }] },
    { type: 'text', value: ' beta' },
  ])
})

test('desktop citation remark attacher returns a transformer for unified plugin lists', () => {
  const attacher = knowledgeCitationRemarkPlugin([{ citation_no: 1, anchors: [{ after_offset_utf16: 5 }] }])
  const transformer = attacher()
  assert.equal(typeof transformer, 'function')
  const tree = {
    type: 'root',
    children: [{
      type: 'paragraph',
      children: [{ type: 'text', value: 'Alpha beta', position: { start: { offset: 0 }, end: { offset: 10 } } }],
    }],
  }
  transformer(tree)
  assert.deepEqual(tree.children[0].children, [
    { type: 'text', value: 'Alpha' },
    { type: 'link', url: '#linksense-citation-1', children: [{ type: 'text', value: '1' }] },
    { type: 'text', value: ' beta' },
  ])
})
