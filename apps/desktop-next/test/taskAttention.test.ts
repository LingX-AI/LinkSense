import assert from 'node:assert/strict'
import test from 'node:test'
import { cloudAttention, localAttention, matchesTaskFilter, taskIndicator } from '../src/renderer/src/taskAttention.ts'

test('indicator priority: needs input, working, scheduled, unread, idle', () => {
  assert.equal(taskIndicator({ waiting: true, working: true, scheduled: true, unread: true }), 'needs-input')
  assert.equal(taskIndicator({ waiting: false, working: true, scheduled: true, unread: true }), 'working')
  assert.equal(taskIndicator({ waiting: false, working: false, scheduled: true, unread: true }), 'scheduled')
  assert.equal(taskIndicator({ waiting: false, working: false, unread: true }), 'unread')
  assert.equal(taskIndicator({ waiting: false, working: false, unread: true, selected: true }), null)
  assert.equal(taskIndicator({ waiting: false, working: false, unread: false }), null)
})

test('task filters derive from the same attention model', () => {
  const running = { waiting: false, working: true, unread: false }
  const waiting = { waiting: true, working: false, unread: false }
  const unread = { waiting: false, working: false, unread: true }
  assert.equal(matchesTaskFilter('all', unread), true)
  assert.equal(matchesTaskFilter('active', running), true)
  assert.equal(matchesTaskFilter('active', waiting), true)
  assert.equal(matchesTaskFilter('active', unread), false)
  assert.equal(matchesTaskFilter('needs-input', waiting), true)
  assert.equal(matchesTaskFilter('needs-input', running), false)
  assert.equal(matchesTaskFilter('unread', unread), true)
  assert.equal(matchesTaskFilter('unread', running), false)
})

test('local and cloud tasks map into the same attention shape', () => {
  const sets = { working: new Set(['a']), waiting: new Set(['b']), unread: new Set(['c']) }
  assert.deepEqual(localAttention('a', sets), { waiting: false, working: true, unread: false, selected: false })
  assert.equal(taskIndicator(localAttention('b', sets)), 'needs-input')
  assert.equal(taskIndicator(localAttention('c', sets, true)), null)
  assert.deepEqual(cloudAttention({ needs_attention: true, execution_status: 'running' }), {
    waiting: true, working: true, scheduled: false, unread: false, selected: false,
  })
  const queued = cloudAttention({ execution_status: 'pending', has_unread_completion: true }, false)
  assert.equal(taskIndicator(queued), 'scheduled')
  assert.equal(matchesTaskFilter('active', queued), true)
  assert.equal(taskIndicator(cloudAttention(undefined)), null)
})