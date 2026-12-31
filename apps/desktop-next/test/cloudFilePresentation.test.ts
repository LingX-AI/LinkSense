import assert from 'node:assert/strict'
import test from 'node:test'
import type { Message } from '../src/shared/protocol.ts'
import type { LinkSenseCloudFile } from '../src/shared/linksense.ts'
import {
  cloudFilePart,
  cloudWorkspaceFiles,
  createCloudWorkspaceFilesCache,
} from '../src/renderer/src/cloudFilePresentation.ts'

const file: LinkSenseCloudFile = {
  workspacePath: 'docs/report.md',
  id: 'file-1',
  conversation_id: 'task-1',
  turn_id: 'turn-1',
  kind: 'artifact',
  source: 'agent_generated',
  status: 'registered',
  filename: 'report.md',
  mime_type: 'text/markdown',
  size_bytes: 12,
  downloadable: true,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
}

const user = (id: string, text: string): Message => ({
  id, task_id: 'task-1', role: 'user', agent: null, status: 'done',
  created_at: id, parts: [{ type: 'text', text }],
})
const assistant = (id: string, parts: Message['parts'], status: Message['status'] = 'done'): Message => ({
  id, task_id: 'task-1', role: 'assistant', agent: 'codex', status,
  created_at: id, parts,
})

test('cloud workspace files include files and edits, preserving existing renamed paths', () => {
  const messages = [
    user('u1', 'hello'),
    assistant('a1', [cloudFilePart('cloud.artifact', file)]),
    assistant('a2', [{ type: 'event', kind: 'file.change', data: {
      schema_version: 1, tool_call_id: 'edit-1',
      files: [{ path: 'docs/report.md', previous_path: 'docs/draft.md', operation: 'rename' }],
    } }]),
  ]
  const files = cloudWorkspaceFiles('task-1', messages)
  assert.equal(files.has('docs/report.md'), true)
  assert.equal(files.has('docs/draft.md'), false)
})

test('cloud workspace files cache reuses the map while only streaming text changes', () => {
  const cache = createCloudWorkspaceFilesCache()
  const userMessage = user('u1', 'hello')
  const fileMessage = assistant('a1', [cloudFilePart('cloud.artifact', file)])
  const messages = [userMessage, fileMessage, assistant('a2', [{ type: 'text', text: 'a' }], 'streaming')]
  const first = cache.files('task-1', messages)

  const streamed = messages.slice()
  streamed[2] = { ...messages[2], parts: [{ type: 'text', text: 'ab' }] }
  const second = cache.files('task-1', streamed)
  assert.equal(second, first)
  assert.equal(second.get('docs/report.md'), file)

  const changed = streamed.slice()
  changed[1] = assistant('a1', [{ type: 'event', kind: 'file.change', data: {
    schema_version: 1, tool_call_id: 'edit-2',
    files: [{ path: 'src/app.ts', operation: 'add' }],
  } }])
  const third = cache.files('task-1', changed)
  assert.notEqual(third, first)
  assert.equal(third.has('docs/report.md'), false)
  assert.equal(third.has('src/app.ts'), true)
})
