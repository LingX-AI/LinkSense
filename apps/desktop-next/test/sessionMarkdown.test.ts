import assert from 'node:assert/strict'
import test from 'node:test'
import i18next from 'i18next'
import type { Message } from '../src/shared/protocol.ts'
import { enUS } from '../src/renderer/src/i18n/en-US.ts'
import { formatDateTime } from '../src/renderer/src/format.ts'
import { sessionMarkdown, sessionMarkdownFileName } from '../src/renderer/src/sessionMarkdown.ts'
import { cloudFilePart } from '../src/renderer/src/cloudFilePresentation.ts'

const i18n = i18next.createInstance()
await i18n.init({
  resources: { 'en-US': { translation: enUS } },
  lng: 'en-US',
  fallbackLng: 'zh-CN',
  initImmediate: false,
})

const exportedAt = '2026-12-21T12:00:00.000Z'

test('session Markdown renders metadata, messages, attachments, thought, and tool output', () => {
  const messages: Message[] = [
    {
      id: 'u1', task_id: 'task-1', role: 'user', agent: null, status: 'done', created_at: '',
      parts: [
        { type: 'text', text: 'Check the build.' },
        { type: 'file', path: '/workspace/report.md', name: 'report.md' },
        { type: 'image', mime_type: 'image/png', data: 'AAAA' },
      ],
    },
    {
      id: 'a1', task_id: 'task-1', role: 'assistant', agent: 'codex', status: 'done', created_at: '',
      parts: [
        { type: 'thought', text: 'Need to run tests.' },
        { type: 'text', text: 'Running the tests now.' },
        { type: 'tool_call', id: 't1', title: 'Run tests', kind: 'execute', status: 'completed', output: '```js\nconsole.log("x")\n```' },
        { type: 'tool_call', id: 't2', title: 'Edit file', kind: 'edit', status: 'failed' },
        { type: 'tool_call', id: 't3', title: '', kind: 'other', status: 'in_progress' },
        { type: 'error', message: 'Command failed' },
        { type: 'event', kind: 'dev_server', data: {} },
      ],
    },
    {
      id: 'other', task_id: 'task-2', role: 'user', agent: null, status: 'done', created_at: '',
      parts: [{ type: 'text', text: 'Other task' }],
    },
  ]

  const markdown = sessionMarkdown(messages, {
    title: 'Check the build',
    source: 'local',
    taskId: 'task-1',
    project: '/work/demo',
    agent: 'Codex',
    model: 'GPT-5',
    exportedAt,
  }, i18n.t, 'en-US')

  assert.equal(markdown, `# Check the build

- **Project**: /work/demo
- **Agent**: Codex
- **Model**: GPT-5
- **Source**: Local
- **Exported**: ${formatDateTime(exportedAt, undefined, 'en-US')}

---

## User

Check the build.

- Attached file: \`report.md\` (\`/workspace/report.md\`)

![Attached image](data:image/png;base64,AAAA)

## Assistant

<details>
<summary>Thinking</summary>

Need to run tests.

</details>

Running the tests now.

### Tool call: Run tests

\`\`\`\`
\`\`\`js
console.log("x")
\`\`\`
\`\`\`\`

### Tool call: Edit file

**Status:** Failed

### Tool call

**Status:** Running

**Error:** Command failed
`)
})

test('session Markdown falls back to an untitled cloud chat and skips empty messages', () => {
  const markdown = sessionMarkdown([
    { id: 'a1', task_id: 'conv-1', role: 'assistant', agent: 'claude', status: 'done', created_at: '', parts: [{ type: 'event', kind: 'dev_server', data: {} }] },
    { id: 'u1', task_id: 'conv-1', role: 'user', agent: null, status: 'done', created_at: '', parts: [{ type: 'text', text: 'Hello' }] },
  ], { source: 'cloud', taskId: 'conv-1', exportedAt }, i18n.t, 'en-US')

  assert.equal(markdown, `# Untitled chat

- **Source**: Cloud
- **Exported**: ${formatDateTime(exportedAt, undefined, 'en-US')}

---

## User

Hello
`)
})

test('cloud Markdown preserves attachment-only messages and artifact names without private metadata', () => {
  const cloudFile = {
    id: 'file', conversation_id: 'conv-1', turn_id: 'turn', filename: 'sources.pdf',
    kind: 'attachment' as const, source: 'user_upload' as const, status: 'bound' as const,
    mime_type: 'application/pdf', size_bytes: 10, downloadable: true, created_at: '', updated_at: '',
    workspacePath: 'attachments/private/sources.pdf', download_url: 'https://cloud.example/private?signature=demo',
  }
  const markdown = sessionMarkdown([
    { id: 'u1', task_id: 'conv-1', role: 'user', agent: null, status: 'done', created_at: '',
      parts: [cloudFilePart('cloud.attachment', cloudFile)] },
    { id: 'a1', task_id: 'conv-1', role: 'assistant', agent: 'codex', status: 'done', created_at: '',
      parts: [cloudFilePart('cloud.artifact', { ...cloudFile, kind: 'artifact', filename: 'report.md' }),
        cloudFilePart('cloud.artifact', { ...cloudFile, kind: 'artifact', filename: 'other.md', conversation_id: 'conv-2' })] },
  ], { source: 'cloud', taskId: 'conv-1', exportedAt }, i18n.t, 'en-US')
  assert.match(markdown, /## User\n\n- Attached file: `sources\.pdf`/)
  assert.match(markdown, /## Assistant\n\n- Generated file: `report\.md`/)
  assert.doesNotMatch(markdown, /https:\/\/|attachments\/|other\.md/)
})

test('session Markdown file names sanitize the title and keep one Markdown extension', () => {
  assert.equal(sessionMarkdownFileName('Sprint plan: Q1/Q2?'), 'Sprint plan Q1 Q2.md')
  assert.equal(sessionMarkdownFileName('notes.md'), 'notes.md')
  assert.equal(sessionMarkdownFileName('  ..  '), 'chat.md')
  assert.equal(sessionMarkdownFileName(null), 'chat.md')
  assert.equal(sessionMarkdownFileName('a'.repeat(120)).length, 83)
  assert.equal(sessionMarkdownFileName('a'.repeat(120)).endsWith('.md'), true)
  assert.equal(sessionMarkdownFileName('😀'.repeat(100)), '😀'.repeat(80) + '.md')
})

test('session Markdown keeps normalized JSON literal and handles old stored tool results', () => {
  const page = '{"content":[{"id":1,"name":"demo"}],"totalElements":1}'
  const wrapperShapedJson = '{"content":[{"type":"text","text":"literal"}]}'
  const message: Message = {
    id: 'a1', task_id: 'task-1', role: 'assistant', agent: 'codex', status: 'done', created_at: '',
    parts: [
      { type: 'tool_call', id: 'page', title: 'Page', kind: 'other', status: 'completed', output: page },
      { type: 'tool_call', id: 'literal', title: 'Literal', kind: 'other', status: 'completed',
        output: wrapperShapedJson, _meta: { toolOutputFormat: 'text' } },
      { type: 'tool_call', id: 'legacy', title: 'Legacy', kind: 'execute', status: 'completed',
        output: '{"stdout":"legacy stdout","stderr":""}' },
      { type: 'tool_call', id: 'compact', title: 'Compact', kind: 'compaction', status: 'completed',
        output: 'INTERNAL_COMPACTION_MARKER', _meta: { contextCompaction: {} } },
      { type: 'tool_call', id: 'old-command', title: 'env DEMO_KEY="sample value" custom-tool',
        kind: 'execute', status: 'completed' },
    ],
  }
  const markdown = sessionMarkdown([message], { source: 'local', exportedAt }, i18n.t, 'en-US')
  assert.ok(markdown.includes(page))
  assert.ok(markdown.includes(wrapperShapedJson))
  assert.ok(markdown.includes('\nlegacy stdout\n'))
  assert.ok(markdown.includes('env DEMO_KEY=[redacted] custom-tool'))
  assert.ok(!markdown.includes('sample value'))
  assert.ok(!markdown.includes('INTERNAL_COMPACTION_MARKER'))
})
