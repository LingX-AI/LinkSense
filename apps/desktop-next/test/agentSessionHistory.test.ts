import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  loadSessionForImport,
  parseClaudeTranscript,
  parseCodexRollout,
  scanAgentSessionHistory,
} from '../src/main/agent-session-history.ts'

const CODEX_ID = '019bcb7d-7b1a-7000-9000-123456789abc'
const CLAUDE_ID = '11111111-2222-4333-8444-555555555555'

function codexRollout(): string {
  return [
    JSON.stringify({
      timestamp: '2026-12-20T10:00:00.000Z',
      type: 'session_meta',
      payload: {
        id: CODEX_ID,
        cwd: '/tmp/project',
        git: { branch: 'feat', commit_hash: 'abc' },
      },
    }),
    JSON.stringify({
      timestamp: '2026-12-20T10:00:01.000Z',
      type: 'turn_context',
      payload: { model: 'gpt-5.4-codex' },
    }),
    JSON.stringify({
      timestamp: '2026-12-20T10:00:01.500Z',
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: '<environment_context>cwd=/tmp/project</environment_context>' }],
      },
    }),
    JSON.stringify({
      timestamp: '2026-12-20T10:00:02.000Z',
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Fix the desktop build cache' }],
      },
    }),
    JSON.stringify({
      timestamp: '2026-12-20T10:00:05.000Z',
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Done. I updated the cleanup script.' }],
      },
    }),
    JSON.stringify({
      timestamp: '2026-12-20T10:00:02.000Z',
      type: 'event_msg',
      payload: { type: 'user_message', message: 'Fix the desktop build cache' },
    }),
  ].join('\n')
}

function claudeTranscript(): string {
  return [
    JSON.stringify({
      type: 'user', sessionId: CLAUDE_ID, cwd: '/tmp/claude-project', gitBranch: 'main',
      timestamp: '2026-12-21T08:00:00.000Z',
      message: { role: 'user', content: '<system-reminder>secret context</system-reminder>Add session history import' },
    }),
    JSON.stringify({
      type: 'user', sessionId: CLAUDE_ID, timestamp: '2026-12-21T08:00:01.000Z',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'file text that should not become a prompt' }],
      },
    }),
    JSON.stringify({
      type: 'assistant', sessionId: CLAUDE_ID, timestamp: '2026-12-21T08:00:05.000Z',
      message: {
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        content: [
          { type: 'text', text: 'I added a scanner and a dialog.' },
          { type: 'tool_use', id: 'tool-1', name: 'Read', input: {} },
        ],
      },
    }),
  ].join('\n')
}

test('Codex rollout parser keeps real user/assistant text and metadata', () => {
  const parsed = parseCodexRollout(codexRollout(), `/tmp/rollout-2026-12-20T10-00-00-${CODEX_ID}.jsonl`, 0)
  assert.ok(parsed)
  assert.equal(parsed.agent, 'codex')
  assert.equal(parsed.sessionId, CODEX_ID)
  assert.equal(parsed.title, 'Fix the desktop build cache')
  assert.equal(parsed.cwd, '/tmp/project')
  assert.equal(parsed.branch, 'feat')
  assert.equal(parsed.model, 'gpt-5.4-codex')
  assert.equal(parsed.messageCount, 2)
  assert.deepEqual(parsed.messages.map(message => [message.role, message.text]), [
    ['user', 'Fix the desktop build cache'],
    ['assistant', 'Done. I updated the cleanup script.'],
  ])
  assert.equal(parsed.resumeCommand, `codex resume ${CODEX_ID}`)
})

test('Claude transcript parser ignores tool results and strips injected reminders', () => {
  const parsed = parseClaudeTranscript(claudeTranscript(), `/tmp/${CLAUDE_ID}.jsonl`, 0)
  assert.ok(parsed)
  assert.equal(parsed.agent, 'claude')
  assert.equal(parsed.sessionId, CLAUDE_ID)
  assert.equal(parsed.title, 'Add session history import')
  assert.equal(parsed.cwd, '/tmp/claude-project')
  assert.equal(parsed.branch, 'main')
  assert.equal(parsed.model, 'claude-sonnet-4-5')
  assert.equal(parsed.messageCount, 2)
  assert.deepEqual(parsed.messages.map(message => [message.role, message.text]), [
    ['user', 'Add session history import'],
    ['assistant', 'I added a scanner and a dialog.'],
  ])
  assert.equal(parsed.resumeCommand, `claude --resume ${CLAUDE_ID}`)
})

test('scanner reads both CLI roots, skips corrupt files and orders newest first', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'linksense-history-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const codexHome = path.join(root, 'codex')
  const claudeHome = path.join(root, 'claude')
  const codexFile = path.join(codexHome, 'sessions', '2026', '12', '20', `rollout-${CODEX_ID}.jsonl`)
  const claudeFile = path.join(claudeHome, 'projects', 'encoded-project', `${CLAUDE_ID}.jsonl`)
  await mkdir(path.dirname(codexFile), { recursive: true })
  await mkdir(path.dirname(claudeFile), { recursive: true })
  await writeFile(codexFile, codexRollout())
  await writeFile(claudeFile, claudeTranscript())
  await writeFile(path.join(path.dirname(claudeFile), 'corrupt.jsonl'), '{not json')

  const result = await scanAgentSessionHistory({ homeDir: root, codexHome, claudeHome })
  assert.equal(result.entries.length, 2)
  assert.equal(result.entries[0].agent, 'claude')
  assert.equal(result.entries[1].agent, 'codex')
  assert.equal(result.entries[0].filePath, claudeFile)
  assert.equal(result.entries[1].sessionId, CODEX_ID)
  assert.equal(result.skippedFiles >= 1, true)

  const loaded = await loadSessionForImport('codex', codexFile, { homeDir: root, codexHome, claudeHome })
  assert.equal(loaded.title, 'Fix the desktop build cache')
  const outside = path.join(root, 'outside.jsonl')
  await writeFile(outside, codexRollout())
  await assert.rejects(
    loadSessionForImport('codex', outside, { homeDir: root, codexHome, claudeHome }),
    /SESSION_HISTORY_INVALID_PATH/,
  )
})