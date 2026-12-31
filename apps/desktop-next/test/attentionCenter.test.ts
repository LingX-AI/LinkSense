import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildAttentionItems,
  emptyAttentionPreferences,
  isAttentionMuted,
  parseAttentionPreferences,
  summarizeAttention,
  visibleAttentionItems,
} from '../src/shared/attention-center.ts'

const base = {
  localProjects: [{ id: 'p1', name: 'Desktop' }, { id: 'p2', name: 'Server' }],
  localTasks: [
    { id: 't1', title: 'Fix build', project_id: 'p1', updated_at: '2026-12-23T09:00:00Z' },
    { id: 't2', title: 'Review server', project_id: 'p2', updated_at: '2026-12-23T10:00:00Z' },
    { id: 't3', title: 'Unread done', project_id: 'p1', updated_at: '2026-12-23T08:00:00Z' },
  ],
  unreadTaskIds: new Set(['t1', 't2', 't3']),
  permissions: [{ request_id: 'perm-1', task_id: 't1', title: 'Run rm -rf dist' }],
  elicitations: [{ request_id: 'q-1', task_id: 't2', message: 'Which branch?' }],
  cloudTasks: [
    { id: 'c1', title: 'Cloud wait', updated_at: '2026-12-23T11:00:00Z', needs_attention: true, has_unread_completion: true },
    { id: 'c2', title: 'Cloud done', updated_at: '2026-12-23T12:00:00Z', has_unread_completion: true },
    { id: 'c3', title: 'Cloud running', updated_at: '2026-12-23T13:00:00Z', needs_attention: false, has_unread_completion: false },
  ],
}

test('attention builder merges local and cloud work in priority order without duplicates', () => {
  const items = buildAttentionItems({
    ...base,
    permissions: [...base.permissions, { request_id: 'perm-2', task_id: 't1', title: 'Write file' }],
  })
  assert.deepEqual(items.map(item => item.kind), ['approval', 'approval', 'question', 'waiting', 'completed', 'completed'])
  assert.equal(items[0].id, 'approval:perm-1')
  assert.equal(items[0].projectName, 'Desktop')
  assert.equal(items.some(item => item.id === 'local-completed:t1' || item.id === 'local-completed:t2'), false)
  assert.equal(items.some(item => item.id === 'cloud-completed:c1'), false)
  assert.equal(items.some(item => item.id === 'cloud-completed:c2'), true)
  assert.equal(items.some(item => item.taskId === 'c3'), false)
  const counts = summarizeAttention(items)
  assert.equal(counts.total, 6)
  assert.equal(counts.approvals, 2)
  assert.equal(counts.questions, 1)
  assert.equal(counts.waiting, 1)
  assert.equal(counts.completed, 2)
})

test('mutes filter by task, project and category', () => {
  const items = buildAttentionItems(base)
  const withMute = (patch: Partial<ReturnType<typeof emptyAttentionPreferences>>) =>
    visibleAttentionItems(items, { ...emptyAttentionPreferences(), ...patch })

  assert.equal(withMute({ mutedTaskIds: ['t3'] }).some(item => item.id === 'local-completed:t3'), false)
  assert.equal(withMute({ mutedProjectIds: ['p1'] }).some(item => item.taskId === 't1'), false)
  assert.equal(withMute({ mutedProjectIds: ['p1'] }).some(item => item.taskId === 't3'), false)
  assert.equal(withMute({ mutedProjectIds: ['p1'] }).some(item => item.taskId === 't2'), true)
  assert.equal(withMute({ mutedKinds: ['approval'] }).some(item => item.kind === 'approval'), false)
  assert.equal(withMute({ mutedKinds: ['approval'] }).length, items.length - 1)
  assert.equal(isAttentionMuted(items.find(item => item.id === 'cloud-completed:c2')!, {
    ...emptyAttentionPreferences(), mutedTaskIds: ['c2'],
  }), true)
})

test('stored attention preferences are sanitized before use', () => {
  assert.deepEqual(parseAttentionPreferences('not json'), emptyAttentionPreferences())
  assert.deepEqual(parseAttentionPreferences({
    mutedTaskIds: ['a', 'a', 42, '', 'b'],
    mutedProjectIds: ['p1'],
    mutedKinds: ['approval', 'nope', 'approval'],
  }), {
    mutedTaskIds: ['a', 'b'],
    mutedProjectIds: ['p1'],
    mutedKinds: ['approval'],
  })
})