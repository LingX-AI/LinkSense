import assert from 'node:assert/strict'
import test from 'node:test'
import { storedToolOutputText, toolOutputText } from '../src/shared/tool-output.ts'

test('provider content blocks become plain readable output', () => {
  const pi = { content: [{ type: 'text', text: 'line one\nline two' }], details: { diff: 'ignored' } }
  assert.equal(toolOutputText(pi), 'line one\nline two')
  assert.equal(storedToolOutputText({ type: 'tool_call', id: 'old', title: 'Read', kind: 'read',
    status: 'completed', output: JSON.stringify(pi) }), 'line one\nline two')
  assert.equal(toolOutputText({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), 'a\nb')
})

test('Claude stdout, stderr, and file results stay readable', () => {
  assert.equal(toolOutputText({ stdout: 'hello\n', stderr: '', interrupted: false }), 'hello')
  assert.equal(toolOutputText({ stdout: 'out', stderr: 'err\n' }), 'out\nerr')
  assert.equal(toolOutputText({ type: 'text', file: { filePath: '/x/a.ts', content: 'const a = 1\n' } }), 'const a = 1\n')
  assert.equal(toolOutputText({ stdout: '', stderr: '' }), '')
})

test('Claude Bash envelopes render stdout and stderr without execution flags', () => {
  const bash = { stdout: 'hello\n', stderr: 'warning\n', interrupted: false, isImage: false, noOutputExpected: false }
  assert.equal(toolOutputText(bash), 'hello\nwarning')
  assert.equal(toolOutputText({ ...bash, stdout: '', stderr: '' }), '')
  const stored = { type: 'tool_call', id: 'bash-1', title: 'Bash', kind: 'execute', status: 'completed',
    output: JSON.stringify(bash, null, 2), _meta: { toolOutputFormat: 'text' } } as const
  assert.equal(storedToolOutputText(stored), 'hello\nwarning')
  const literal = JSON.stringify({ content: [{ type: 'text', text: 'literal' }] })
  assert.equal(storedToolOutputText({ ...stored, output: literal }), literal)
})

test('raw strings and unrecognized JSON are preserved', () => {
  assert.equal(toolOutputText('plain output\n'), 'plain output\n')
  assert.equal(toolOutputText('{"name":"demo","private":true}'), '{"name":"demo","private":true}')
  const page = { content: [{ id: 1, name: 'demo' }], totalElements: 1 }
  const array = [{ id: 1, name: 'demo' }, { id: 2, name: 'second' }]
  const record = { type: 'text', text: 'demo', id: 1 }
  assert.deepEqual(JSON.parse(toolOutputText(page)), page)
  assert.deepEqual(JSON.parse(toolOutputText(array)), array)
  assert.deepEqual(JSON.parse(toolOutputText(record)), record)
  assert.deepEqual(JSON.parse(toolOutputText([])), [])
  assert.equal(toolOutputText(JSON.stringify({ content: [{ type: 'text', text: 'from a command' }] })),
    '{"content":[{"type":"text","text":"from a command"}]}')
  assert.equal(toolOutputText('```js\nconsole.log("x")\n```'), '```js\nconsole.log("x")\n```')
  assert.equal(toolOutputText(undefined), '')
})
