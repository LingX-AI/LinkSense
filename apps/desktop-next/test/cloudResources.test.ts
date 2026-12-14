import assert from 'node:assert/strict'
import test from 'node:test'
import {
  cloudKnowledge,
  cloudSkills,
  cloudSteeringRequest,
  cloudSteerTarget,
  cloudTurnSelection,
  resolveCloudKnowledge,
  toggleCloudResource,
  type CloudResource,
} from '../src/renderer/src/cloudResources.ts'
import type { LinkSenseKnowledgeBase } from '../src/shared/knowledge.ts'
import type { CloudTranscript } from '../src/renderer/src/cloudEvents.ts'

const taskId = '00000000-0000-4000-8000-000000000051'
const remoteId = '00000000-0000-4000-8000-000000000052'
const turnId = '00000000-0000-4000-8000-000000000053'
const accountScope = 'login-1'
const book: LinkSenseKnowledgeBase = {
  id: remoteId, name: 'Policies', description: null, source_type: 'local',
  lifecycle_status: 'active', availability_status: 'enabled',
  owner: { id: taskId, name: 'Account' }, is_owner: false, access_sources: [],
  document_count: 1, ready_document_count: 1, storage_used_bytes: 100,
  storage_quota_bytes: 1000, archived_at: null, updated_at: '2026-12-10T11:58:00.000Z',
  permissions: { view_content: true, archive: false, restore: false, delete: false },
}

test('cloud selections preserve custom and built-in skill IDs and independently toggle knowledge with the same ID', () => {
  const skill = {
    id: remoteId, type: 'skill', name: 'Generate', display_name: 'Generate report', slug: 'report',
    status: 'active', preference_status: 'enabled', is_builtin: false, description: null, can_delete: false,
    created_at: null, updated_at: null, logo_url: null,
  } as const
  const builtin = 'builtin:capability:linksense-docs'
  const selected = cloudSkills([
    skill,
    { ...skill, id: builtin, is_builtin: true },
    { ...skill, type: 'plugin' },
    { ...skill, status: 'disabled' },
    { ...skill, preference_status: 'disabled' },
  ])
  assert.equal(selected[0]?.name, 'Generate report')
  const withBook = toggleCloudResource(selected, cloudKnowledge(book))
  assert.deepEqual(cloudTurnSelection(withBook), {
    priorityCapabilityIds: [remoteId, builtin],
    knowledgeBaseIds: [remoteId],
  })
  assert.deepEqual(toggleCloudResource(withBook, cloudKnowledge(book)), selected)
})

test('unavailable, archived and unreadable knowledge cannot be newly selected or silently substituted', async () => {
  const unavailable = [
    cloudKnowledge({ ...book, availability_status: 'disabled' }),
    cloudKnowledge({ ...book, lifecycle_status: 'archived' }),
    cloudKnowledge({ ...book, permissions: { ...book.permissions, view_content: false } }),
  ]
  for (const item of unavailable) assert.deepEqual(toggleCloudResource([], item), [])
  const pending: CloudResource[] = [remoteId, turnId].map(id => ({ id, kind: 'knowledge', name: '', checking: true }))
  const restored = await resolveCloudKnowledge(pending, async id => {
    if (id !== remoteId) throw new Error('not authorized')
    return book
  }, () => true)
  assert.equal(restored.get(remoteId)?.name, book.name)
  assert.equal(restored.get(turnId)?.unavailable, true)
  assert.equal(restored.get(turnId)?.checking, false)
  assert.equal((await resolveCloudKnowledge(pending, async () => assert.fail(), () => false)).size, 0)
})

test('cloud steering is restricted to a known active turn without pending input', () => {
  const running: CloudTranscript = {
    busy: true, activeTurnId: turnId, status: 'running', messages: [],
    title: null, error: null, userInputRequests: [], planReviews: [],
  }
  assert.equal(cloudSteerTarget(running, null), turnId)
  assert.equal(cloudSteerTarget(running, 'codex'), turnId)
  assert.equal(cloudSteerTarget(running, 'other'), null)
  assert.equal(cloudSteerTarget({ ...running, status: 'pending' }, 'codex'), null)
  assert.equal(cloudSteerTarget({ ...running, activeTurnId: null }, 'codex'), null)
  assert.equal(cloudSteerTarget({ ...running, status: 'completed', busy: false }, null), null)
  assert.equal(cloudSteerTarget({
    ...running,
    planReviews: [{
      id: remoteId, conversation_id: taskId, source_turn_id: turnId, plan_message_id: remoteId,
      status: 'pending', decision: null, follow_up_turn_id: null, resolved_at: null,
      created_at: book.updated_at, updated_at: book.updated_at,
    }],
  }, 'codex'), null)
})

test('a repeated unresolved edit uses the same idempotency key only in the same account, task and turn', () => {
  const input = { accountScope, conversationId: taskId, turnId, text: 'Compare' }
  const pending = cloudSteeringRequest(input)
  assert.equal(cloudSteeringRequest(input, pending).idempotencyKey, pending.idempotencyKey)
  for (const patch of [{ text: 'different' }, { turnId: remoteId }, { conversationId: remoteId }, { accountScope: 'login-2' }]) {
    assert.notEqual(cloudSteeringRequest({ ...input, ...patch }, pending).idempotencyKey, pending.idempotencyKey)
  }
})
