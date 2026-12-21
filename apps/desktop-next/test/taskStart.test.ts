import assert from 'node:assert/strict'
import test from 'node:test'
import { bumpLocalTask, mergeCloudPage, mergeRecentTasks, appendSuggestion, activeLocalPermissionMode, canSteerLocal, greetingPeriod, localPermissionModeDiffers, localTaskAgent } from '../src/renderer/src/taskStart.ts'
import { combineDraftText, readDraft, saveDraft, draftKey } from '../src/renderer/src/taskDrafts.ts'
import { nextRecentTask, workspaceShortcut } from '../src/renderer/src/workspaceShortcuts.ts'

test('effective local permissions follow the last recorded mode in the active reply', () => {
  assert.equal(activeLocalPermissionMode(undefined), undefined)
  assert.equal(activeLocalPermissionMode([{ type: 'text', text: 'An older reply' }]), undefined)
  assert.equal(activeLocalPermissionMode([
    { type: 'event', kind: 'turn.permission-mode', data: 'auto' },
    { type: 'event', kind: 'turn.permission-mode', data: 'full-access' },
    { type: 'text', text: 'Working' },
  ]), 'full-access')
})

test('permission summaries appear for pending confirmation or a real permission change', () => {
  assert.equal(localPermissionModeDiffers('auto', 'auto'), false)
  assert.equal(localPermissionModeDiffers('auto', 'default'), false)
  assert.equal(localPermissionModeDiffers('read-only', 'read-only'), false)
  assert.equal(localPermissionModeDiffers('full-access', 'full-access'), false)
  assert.equal(localPermissionModeDiffers(undefined, 'default'), true)
  assert.equal(localPermissionModeDiffers('full-access', 'read-only'), true)
  assert.equal(localPermissionModeDiffers('read-only', 'full-access'), true)
})

const local = {
  id: 'same', title: 'Budget', project_id: 'team',
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T02:00:00+02:00', message_count: 2,
  pinned: false, agent: null,
}
const cloud = {
  id: 'same', title: 'Report', project_id: null, has_unread_completion: false,
  execution_status: 'idle' as const, last_turn_status: null, last_run_at: null,
  created_at: local.created_at, updated_at: '2026-01-01T00:01:00.000Z',
}

test('pinned local and cloud chats stay above newer unpinned ones in every sort', () => {
  const pinnedLocal = { ...local, id: 'pinned', pinned: true, updated_at: '2026-01-01T00:00:00Z' }
  const newerLocal = { ...local, id: 'newer', updated_at: '2026-01-03T00:00:00Z' }
  const pinnedCloud = { ...cloud, id: 'pinned-cloud', pinned_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }
  const recents = mergeRecentTasks({ team: [pinnedLocal, newerLocal] }, [pinnedCloud, cloud], '', 'recent')
  assert.deepEqual(recents.map(item => item.key), ['cloud:pinned-cloud', 'local:pinned', 'local:newer', 'cloud:same'])
  const byName = mergeRecentTasks({ team: [pinnedLocal, newerLocal] }, [pinnedCloud, cloud], '', 'name')
  assert.deepEqual(byName.map(item => item.key), ['local:pinned', 'cloud:pinned-cloud', 'local:newer', 'cloud:same'])
})

test('cycling between recent tasks respects source, sort order, wraparound and empty lists', () => {
  const items = mergeRecentTasks({ team: [local] }, [cloud], '', 'recent')
  assert.equal(nextRecentTask(items, 'local:same', 1)?.key, 'cloud:same')
  assert.equal(nextRecentTask(items, 'cloud:same', -1)?.key, 'local:same')
  assert.equal(nextRecentTask(items, null, -1)?.key, 'local:same')
  assert.equal(nextRecentTask(items, null, 1)?.key, 'cloud:same')
  assert.equal(nextRecentTask([], null, 1), undefined)
  assert.equal(nextRecentTask([items[0]], items[0].key, 1), undefined)
})

test('welcome greetings follow local time-of-day boundaries', () => {
  assert.equal(greetingPeriod(4), 'evening')
  assert.equal(greetingPeriod(5), 'morning')
  assert.equal(greetingPeriod(11), 'morning')
  assert.equal(greetingPeriod(12), 'afternoon')
  assert.equal(greetingPeriod(17), 'afternoon')
  assert.equal(greetingPeriod(18), 'evening')
  assert.equal(greetingPeriod(23), 'evening')
})

test('desktop shortcuts respect IME, handled events, native modifiers and auto-repeat', () => {
  const input = { key: 'Tab', keyCode: 9, metaKey: false, ctrlKey: true, altKey: false, shiftKey: false,
    isComposing: false, repeat: false, defaultPrevented: false }
  assert.equal(workspaceShortcut(input), 'next')
  assert.equal(workspaceShortcut({ ...input, shiftKey: true }), 'previous')
  assert.equal(workspaceShortcut({ ...input, key: '/', ctrlKey: false, metaKey: true }), 'help')
  assert.equal(workspaceShortcut({ ...input, key: 'I', shiftKey: true }), 'model')
  const effort = { ...input, key: 'E', shiftKey: true }
  assert.equal(workspaceShortcut(effort), 'effort')
  assert.equal(workspaceShortcut({ ...effort, key: 'e', ctrlKey: false, metaKey: true }), 'effort')
  assert.equal(workspaceShortcut({ ...effort, shiftKey: false }), null)
  assert.equal(workspaceShortcut({ ...input, key: 'D', shiftKey: true }), 'review')
  assert.equal(workspaceShortcut({ ...input, key: 'm', shiftKey: true }), 'permission')
  for (const change of [{ isComposing: true }, { keyCode: 229 }, { defaultPrevented: true },
    { repeat: true }, { altKey: true }, { ctrlKey: false }, { metaKey: true }]) {
    assert.equal(workspaceShortcut({ ...input, ...change }), null)
    assert.equal(workspaceShortcut({ ...effort, ...change }), null)
  }
})

test('only an unhandled, unmodified Escape can stop a session', () => {
  const escape = { key: 'Escape', keyCode: 27, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
    isComposing: false, repeat: false, defaultPrevented: false }
  assert.equal(workspaceShortcut(escape), 'stop')
  for (const change of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { defaultPrevented: true },
    { altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
    assert.equal(workspaceShortcut({ ...escape, ...change }), null)
  }
})

test('recents interleave projects and cloud by instant, namespace identical ids and omit empty drafts', () => {
  const items = mergeRecentTasks({ team: [local], other: [{ ...local, id: 'draft', message_count: 0 }] }, [cloud], '', 'recent')
  assert.deepEqual(items.map(item => item.key), ['cloud:same', 'local:same'])
  assert.deepEqual(mergeRecentTasks({ team: [local] }, [], 'budget', 'recent').map(item => item.key), ['local:same'])
  assert.deepEqual(mergeRecentTasks({ team: [local] }, [cloud], 'matching message', 'recent').map(item => item.key), ['cloud:same'])
  assert.deepEqual(mergeRecentTasks({ team: [local] }, [cloud], '', 'name').map(item => item.key), ['local:same', 'cloud:same'])
})

test('a suggestion preserves typed content and does not append the same instruction twice', () => {
  assert.equal(appendSuggestion('my notes', 'question'), 'my notes\n\nquestion')
  assert.equal(appendSuggestion('my notes\n\nquestion', 'question'), 'my notes\n\nquestion')
  assert.equal(appendSuggestion('', 'question'), 'question')
})

test('a draft may override the device default, but history and unavailable selections never switch silently', () => {
  const input = { draft: true, deviceDefault: 'codex' as const, messages: [], draftAgent: null }
  assert.equal(localTaskAgent(input), 'codex')
  assert.equal(localTaskAgent({ ...input, draftAgent: 'pi' }), 'pi')
  assert.equal(localTaskAgent({ ...input, draft: false, draftAgent: 'pi' }), null)
  assert.equal(localTaskAgent({ ...input, draft: false, draftAgent: 'dsh',
    messages: [{ agent: 'claude' }, { agent: null }] }), 'claude')
  assert.equal(localTaskAgent({ ...input, messages: [{ agent: 'pi' }] }), 'pi')
})

test('only running Harness sessions with native steering accept text steering', () => {
  const ready = {
    agent: 'codex' as const, messageId: 'current', blocked: false, attachmentCount: 0,
    parts: [{ type: 'event' as const, kind: 'turn.steering', data: true }],
  }
  for (const agent of ['codex', 'pi', 'ai-sdk', 'claude'] as const) {
    assert.ok(canSteerLocal({ ...ready, agent }))
    assert.equal(canSteerLocal({ ...ready, agent, parts: [] }), false)
    assert.equal(canSteerLocal({ ...ready, agent, parts: [{ type: 'event', kind: 'turn.steering', data: false }] }), false)
  }
  assert.equal(canSteerLocal({ ...ready, agent: 'dsh' }), false)
  for (const change of [{ messageId: 'optimistic-assistant-4' }, { messageId: undefined }, { blocked: true }, { attachmentCount: 1 }])
    assert.equal(canSteerLocal({ ...ready, ...change }), false)
})

test('drafts survive task storage re-open, are isolated by account, and disappear when consumed', () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  }
  const key = draftKey('local', null)
  const other = draftKey('cloud', null, 'another')
  const data = { text: 'do not lose', fileNames: ['report.csv'] }
  saveDraft(storage, key, data)
  assert.deepEqual(readDraft(storage, key), data)
  saveDraft(storage, key, { ...data, agent: 'pi' })
  assert.deepEqual(readDraft(storage, key), { ...data, agent: 'pi' })
  assert.equal(readDraft(storage, other), null)
  assert.notEqual(draftKey('cloud', null, 'one'), other)
  assert.notEqual(draftKey('local', 'existing'), key)
  saveDraft(storage, key, { text: '', fileNames: [] })
  assert.equal(readDraft(storage, key), null)
  values.set(key, '{"fileNames":[2]}')
  assert.equal(readDraft(storage, key), null)
})

test('switching execution location preserves prior text, including edits and intentional clearing', () => {
  assert.equal(combineDraftText('', 'unsigned notes'), 'unsigned notes')
  assert.equal(combineDraftText('notes', 'notes'), 'notes')
  assert.equal(combineDraftText('notes', 'extra'), 'notes\n\nextra')
  assert.equal(combineDraftText('other', ''), 'other')
  assert.equal(combineDraftText('', ''), '')
})

test('recent rows retain their own unread or attention state after merging', () => {
  const entries = mergeRecentTasks({ team: [local] }, [
    { ...cloud, has_unread_completion: true },
    { ...cloud, id: 'approval', needs_attention: true },
  ], '', 'recent')
  assert.deepEqual(entries.filter(row => row.location === 'cloud' && row.task.needs_attention)
    .map(row => row.key), ['cloud:approval'])
  assert.equal(entries.some(row => row.location === 'cloud' && row.task.has_unread_completion), true)
})

test('new cloud results do not displace history after loading more and returning focus', () => {
  const a = { ...cloud, id: 'a' }
  const b = { ...cloud, id: 'b' }
  const c = { ...cloud, id: 'c' }
  const old = mergeCloudPage([b], [b, c], true, false)
  assert.deepEqual(old.map(row => row.id), ['b', 'c'])
  assert.deepEqual(mergeCloudPage(old, [a], false, true).map(row => row.id), ['a', 'b', 'c'])
  assert.deepEqual(mergeCloudPage(old, [a], false, false), [a])
})

test('a pending cloud history refresh cannot replace a manual title with an automatic title', () => {
  const renamed = { ...cloud, title: 'My report', title_source: 'manual' as const }
  const pending = { ...cloud, execution_status: 'running' as const, title_source: 'generated' as const }
  assert.deepEqual(mergeCloudPage([renamed], [pending], false, false),
    [{ ...pending, title: renamed.title, title_source: 'manual' }])
  const later = { ...renamed, title: 'Another manual title' }
  assert.deepEqual(mergeCloudPage([renamed], [later], false, false), [later])
})

test('first and queued starts immediately bind the actual agent without changing pinned order', () => {
  const tasks = { team: [{ ...local, id: 'pinned', pinned: true }, { ...local, message_count: 0 }], other: [] }
  const first = bumpLocalTask(tasks, local.id, '2026-01-02', 2, 'pi')
  assert.equal(first.team[0].id, 'pinned')
  assert.equal(first.team[1].agent, 'pi')
  assert.equal(first.team[1].message_count, 2)
  assert.equal(first.other, tasks.other)
  assert.equal(tasks.team[1].agent, null)
  const next = bumpLocalTask(first, local.id, '2026-01-03', 2, 'claude')
  const done = bumpLocalTask(next, local.id, '2026-01-04', 0)
  assert.equal(done.team[1].agent, 'claude')
  assert.equal(done.team[1].message_count, 4)
})

test('a delayed cloud page preserves pins and unpins made during its request, then accepts a fresh server value', () => {
  const another = { ...cloud, id: 'another' }
  for (const append of [false, true]) {
    for (const pinned_at of [null, '2026-01-01']) {
      const older = { ...cloud, pinned_at: pinned_at ? null : '2026-01-01' }
      const merged = mergeCloudPage([{ ...cloud, pinned_at }], [older, another], append, false, new Set([cloud.id]))
      assert.equal(merged.length, 2)
      assert.equal(merged.find(item => item.id === cloud.id)?.pinned_at, pinned_at)
      assert.equal(mergeCloudPage(merged, [older], false, false)[0].pinned_at, older.pinned_at)
    }
  }
})
