import assert from 'node:assert/strict'
import test from 'node:test'
import {
  fileOutputsFromParts,
  withoutChangedFileOutputs,
} from '../src/renderer/src/fileOutputPresentation.ts'

test('file cards only consume common file output events, not prose or provider tool names', () => {
  assert.deepEqual(fileOutputsFromParts([
    { type: 'text', text: 'Wrote `fake.md`' },
    { type: 'event', kind: 'file_change.completed', data: { files: [{ path: 'raw.md' }] } },
    { type: 'event', kind: 'file.output', data: { schema_version: 1, tool_call_id: 'write', files: [{ path: 'report.md' }, null, { path: 3 }] } },
  ]), [{ key: 'file:write:2:report.md', kind: 'file', reference: { path: 'report.md' } }])
})

test('multiple writes refresh one file chip without mixing official Artifacts and file writes', () => {
  const outputs = fileOutputsFromParts(['a', 'b'].map(id => ({
    type: 'event', kind: 'file.output', data: { schema_version: 1, tool_call_id: id, files: [{ path: 'report.docx' }] },
  })))
  assert.equal(outputs.length, 1)
  assert.equal(outputs[0].key, 'file:b:1:report.docx')
})

test('an out-of-order file event keeps its part index without reading an empty slot', () => {
  const sparse: import('../src/shared/protocol').Part[] = []
  sparse[2] = { type: 'event', kind: 'file.output',
    data: { schema_version: 1, tool_call_id: 'write', files: [{ path: 'report.md' }] } }
  assert.equal(fileOutputsFromParts(sparse)[0].key, 'file:write:2:report.md')
})

test('file cards already represented by the change summary stay hidden', () => {
  const outputs = fileOutputsFromParts([{
    type: 'event', kind: 'file.output',
    data: {
      schema_version: 1, tool_call_id: 'write',
      files: [{ path: '/repo/index.vue' }, { path: '/repo/i18n.ts' }, { path: '/repo/report.md' }],
    },
  }])
  assert.deepEqual(
    withoutChangedFileOutputs(outputs, ['/repo/index.vue/', '/repo/i18n.ts']).map(output => output.reference.path),
    ['/repo/report.md'],
  )
})
