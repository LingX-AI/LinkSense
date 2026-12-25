import assert from 'node:assert/strict'
import test from 'node:test'
import type { CloudMessage } from '../src/renderer/src/cloudEvents.ts'
import { reuseCloudMessages } from '../src/renderer/src/cloudEvents.ts'

const message = (id: string, text: string, status: CloudMessage['status'] = 'done'): CloudMessage => ({
  id, task_id: 'task', role: 'assistant', agent: 'codex', status,
  created_at: '2026-12-01T00:00:00.000Z', cloudTurnId: 'turn',
  parts: [{ type: 'text', text }],
})

test('detail refresh reuses unchanged message rows and replaces changed ones', () => {
  const first = message('a1', 'settled')
  const streaming = message('a2', 'partial', 'streaming')
  const previous = [first, streaming]
  const next = [message('a1', 'settled'), message('a2', 'partial complete', 'done')]
  const result = reuseCloudMessages(previous, next)
  assert.equal(result[0], first)
  assert.equal(result[1], next[1])
  assert.notEqual(result[1], streaming)
})

test('detail refresh tolerates omitted optional fields and empty previous history', () => {
  const first = message('a1', 'settled')
  assert.equal(reuseCloudMessages([first], [{ ...message('a1', 'settled'), stop_reason: undefined }])[0], first)
  assert.deepEqual(reuseCloudMessages(undefined, [first]), [first])
})
