import assert from 'node:assert/strict'
import test from 'node:test'
import { toolOutputText } from '../src/shared/tool-output.ts'

test('provider content blocks become plain readable output', () => {
  const pi = { content: [{ type: 'text', text: 'line one\nline two' }], details: { diff: 'ignored' } }
  assert.equal(toolOutputText(pi), 'line one\nline two')
  assert.equal(toolOutputText(JSON.stringify(pi)), 'line one\nline two')
  assert.equal(toolOutputText({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), 'a\nb')
})

test('Claude stdout, stderr, and file results stay readable', () => {
  assert.equal(toolOutputText({ stdout: 'hello\n', stderr: '', interrupted: false }), 'hello')
  assert.equal(toolOutputText({ stdout: 'out', stderr: 'err\n' }), 'out\nerr')
  assert.equal(toolOutputText({ type: 'text', file: { filePath: '/x/a.ts', content: 'const a = 1\n' } }), 'const a = 1\n')
  assert.equal(toolOutputText({ stdout: '', stderr: '' }), '')
})

test('plain strings and user JSON output are preserved verbatim', () => {
  assert.equal(toolOutputText('plain output\n'), 'plain output\n')
  assert.equal(toolOutputText('{"name":"demo","private":true}'), '{"name":"demo","private":true}')
  assert.equal(toolOutputText('```js\nconsole.log("x")\n```'), '```js\nconsole.log("x")\n```')
  assert.equal(toolOutputText(undefined), '')
})
