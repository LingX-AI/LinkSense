import assert from 'node:assert/strict'
import test from 'node:test'
import type { ArtifactPreview, ProjectFilePreview } from '../src/shared/protocol.ts'
import {
  WORKBENCH_MAX_TABS,
  WORKBENCH_STORAGE_KEY,
  WORKBENCH_STORAGE_VERSION,
  buildRestoredWorkbench,
  parsePersistedWorkbench,
  persistedFileTabs,
  serializeWorkbench,
} from '../src/renderer/src/workbenchPersistence.ts'
import { createWorkbenchStore } from '../src/renderer/src/workbenchStore.ts'
import { createHydrationGate, type StorageLike } from '../src/renderer/src/hydrationGate.ts'
import {
  activateWorkbenchTab,
  artifactTab,
  emptyWorkbenchState,
  openWorkbenchTab,
  projectFileTab,
  setWorkbenchVisibility,
  type LocalWorkbenchTab,
  type SideChatWorkbenchTab,
} from '../src/renderer/src/workbenchTabs.ts'

function file(path: string): ProjectFilePreview {
  const name = path.split('/').at(-1) ?? path
  return {
    path: `/project/${path}`,
    relativePath: path,
    name,
    extension: name.split('.').at(-1) ?? '',
    size: 10,
    previewUrl: `linksense-project-file://preview/${path}`,
    content: 'const value = true',
    truncated: false,
  }
}

function artifact(path: string): ArtifactPreview {
  return {
    path: `/project/${path}`,
    name: path.split('/').at(-1) ?? path,
    extension: path.split('.').at(-1) ?? '',
    size: 12,
    previewUrl: `linksense-artifact://preview/${path}`,
    content: null,
    truncated: false,
  }
}

function sideChatTab(taskId: string, messageId = 'msg-1'): SideChatWorkbenchTab {
  return {
    kind: 'side-chat',
    key: `${taskId}:side-chat:${messageId}`,
    taskId,
    label: 'Side chat',
    target: {
      location: 'local',
      taskId,
      source: { messageId, text: 'Why does this happen?' },
      agent: 'codex',
      model: 'gpt-5',
      effort: 'high',
    },
  }
}

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  const storage: StorageLike = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value) },
    removeItem: key => { data.delete(key) },
  }
  return { storage, data }
}

test('workbench layout round-trips descriptors without preview content or transient snapshots', () => {
  let state = openWorkbenchTab(emptyWorkbenchState(), projectFileTab('task-a', file('src/app.ts')))
  state = openWorkbenchTab(state, {
    kind: 'changes', taskId: 'task-a', key: 'task-a:changes', label: 'Changes', revision: 4, path: 'src/app.ts',
  })
  state = openWorkbenchTab(state, sideChatTab('task-a'))
  state = openWorkbenchTab(state, artifactTab('task-b', artifact('reports/summary.md')))
  state = activateWorkbenchTab(state, 'task-a:changes')
  state = setWorkbenchVisibility(state, 'task-b', false)

  const raw = serializeWorkbench(state)
  assert.equal(raw.includes('const value = true'), false)
  assert.equal(raw.includes('previous'), false)
  const parsed = parsePersistedWorkbench(raw)
  assert.ok(parsed)
  assert.equal(parsed.version, WORKBENCH_STORAGE_VERSION)
  assert.deepEqual(parsed.tabs.map(tab => [tab.kind, tab.key]), [
    ['project-file', 'task-a:project-file:/project/src/app.ts'],
    ['changes', 'task-a:changes'],
    ['side-chat', 'task-a:side-chat:msg-1'],
    ['artifact', 'task-b:artifact:/project/reports/summary.md'],
  ])
  assert.equal(parsed.activeByTask['task-a'], 'task-a:changes')
  assert.equal(parsed.hiddenByTask['task-b'], true)
})

test('malformed or unsupported persisted workbench payloads are ignored', () => {
  assert.equal(parsePersistedWorkbench(null), null)
  assert.equal(parsePersistedWorkbench('{not json'), null)
  assert.equal(parsePersistedWorkbench(JSON.stringify({ version: 99, tabs: [] })), null)
  assert.equal(parsePersistedWorkbench('x'.repeat(2_000_001)), null)
})

test('invalid tab entries and duplicate keys are dropped, and oversized lists stay bounded', () => {
  const raw = JSON.stringify({
    version: 1,
    tabs: [
      { kind: 'changes', key: 'a:changes', taskId: 'a', label: 'Changes', order: 0, revision: 2 },
      { kind: 'changes', key: 'a:changes', taskId: 'a', label: 'Duplicate', order: 1, revision: 3 },
      { kind: 'artifact', key: 'a:artifact', taskId: 'a', label: 'Artifact' },
      { kind: 'side-chat', key: 'a:side', taskId: 'a', label: 'Side', order: 2, target: { location: 'local' } },
      { kind: 'unknown', key: 'x', taskId: 'a', label: 'X', order: 3 },
    ],
    activeByTask: { a: 'a:changes', b: 4 },
    hiddenByTask: { a: 'yes' },
  })
  const parsed = parsePersistedWorkbench(raw)
  assert.ok(parsed)
  assert.deepEqual(parsed.tabs.map(tab => tab.key), ['a:changes'])
  assert.deepEqual(parsed.activeByTask, { a: 'a:changes' })
  assert.deepEqual(parsed.hiddenByTask, {})

  const many = Array.from({ length: WORKBENCH_MAX_TABS + 5 }, (_, index) => ({
    kind: 'changes', key: `task-${index}:changes`, taskId: `task-${index}`, label: 'Changes', order: index, revision: 0,
  }))
  const bounded = parsePersistedWorkbench(JSON.stringify({ version: 1, tabs: many, activeByTask: {}, hiddenByTask: {} }))
  assert.equal(bounded?.tabs.length, WORKBENCH_MAX_TABS)
})

test('file preview tabs restore only after the host re-inspects them, keeping persisted order', () => {
  let initial = openWorkbenchTab(emptyWorkbenchState(), projectFileTab('task-a', file('notes.md')))
  initial = openWorkbenchTab(initial, sideChatTab('task-a'))
  initial = activateWorkbenchTab(initial, initial.tabs[0].key)
  const persisted = parsePersistedWorkbench(serializeWorkbench(initial))
  assert.ok(persisted)

  const sync = buildRestoredWorkbench(persisted)
  assert.deepEqual(sync.tabs.map(tab => tab.kind), ['side-chat'])
  assert.equal(sync.tabs[0].key, 'task-a:side-chat:msg-1')

  const files = persistedFileTabs(persisted)
  assert.equal(files.length, 1)
  const fileTab: LocalWorkbenchTab = {
    ...projectFileTab('task-a', file('notes.md')),
    key: files[0].key,
  }
  const restored = buildRestoredWorkbench(persisted, new Map([[files[0].key, fileTab]]))
  assert.deepEqual(restored.tabs.map(tab => tab.kind), ['project-file', 'side-chat'])
  assert.equal(restored.activeByTask['task-a'], fileTab.key)
})

test('persisted selection pointing at a tab that failed to restore falls back cleanly', () => {
  const persisted = parsePersistedWorkbench(serializeWorkbench(
    openWorkbenchTab(emptyWorkbenchState(), projectFileTab('task-a', file('gone.md'))),
  ))
  assert.ok(persisted)
  const restored = buildRestoredWorkbench(persisted)
  assert.deepEqual(restored.tabs, [])
  assert.deepEqual(restored.activeByTask, {})
})

test('a fresh store restores synchronously and flushes deferred writes after hydration', () => {
  let state = openWorkbenchTab(emptyWorkbenchState(), sideChatTab('task-a'))
  state = activateWorkbenchTab(state, state.tabs[0].key)
  const raw = serializeWorkbench(state)
  const { storage, data } = memoryStorage({ [WORKBENCH_STORAGE_KEY]: raw })
  const gate = createHydrationGate()
  const store = createWorkbenchStore({ storage, gate })

  assert.deepEqual(store.getState().tabs.map(tab => tab.key), ['task-a:side-chat:msg-1'])
  store.setState(current => openWorkbenchTab(current, {
    kind: 'changes', taskId: 'task-b', key: 'task-b:changes', label: 'Changes', revision: 1,
  }))
  // Gate is still locked: storage keeps the old snapshot until markHydrated.
  assert.equal(data.get(WORKBENCH_STORAGE_KEY), raw)
  gate.markHydrated()
  const written = parsePersistedWorkbench(data.get(WORKBENCH_STORAGE_KEY) ?? null)
  assert.deepEqual(written?.tabs.map(tab => tab.key), ['task-a:side-chat:msg-1', 'task-b:changes'])
})

test('file tabs are re-inspected, interleaved in order, and failed files are skipped', async () => {
  let state = openWorkbenchTab(emptyWorkbenchState(), projectFileTab('task-a', file('keep.md')))
  state = openWorkbenchTab(state, artifactTab('task-a', artifact('gone.pdf')))
  state = openWorkbenchTab(state, sideChatTab('task-a'))
  const raw = serializeWorkbench(state)
  const { storage, data } = memoryStorage({ [WORKBENCH_STORAGE_KEY]: raw })
  const gate = createHydrationGate()
  gate.markHydrated()
  const store = createWorkbenchStore({ storage, gate })
  assert.equal(store.hasPendingFiles(), true)
  assert.deepEqual(store.getState().tabs.map(tab => tab.kind), ['side-chat'])

  const calls: string[] = []
  await store.hydrateFileTabs({
    artifact: async (_taskId, path) => {
      calls.push(`artifact:${path}`)
      throw new Error('gone')
    },
    projectFile: async (_taskId, path) => {
      calls.push(`project:${path}`)
      return file('keep.md')
    },
  })
  assert.deepEqual(calls.sort(), ['artifact:/project/gone.pdf', 'project:/project/keep.md'])
  assert.deepEqual(store.getState().tabs.map(tab => tab.kind), ['project-file', 'side-chat'])
  const persisted = parsePersistedWorkbench(data.get(WORKBENCH_STORAGE_KEY) ?? null)
  assert.deepEqual(persisted?.tabs.map(tab => tab.kind), ['project-file', 'side-chat'])
})

test('a user selection made while files are loading is not overwritten by restore', async () => {
  let state = openWorkbenchTab(emptyWorkbenchState(), projectFileTab('task-a', file('one.md')))
  state = openWorkbenchTab(state, sideChatTab('task-a'))
  state = activateWorkbenchTab(state, state.tabs[0].key)
  const { storage } = memoryStorage({ [WORKBENCH_STORAGE_KEY]: serializeWorkbench(state) })
  const gate = createHydrationGate()
  gate.markHydrated()
  const store = createWorkbenchStore({ storage, gate })

  // Before the host answers, the user picks the side-chat tab.
  store.setState(current => activateWorkbenchTab(current, 'task-a:side-chat:msg-1'))
  await store.hydrateFileTabs({
    artifact: async () => { throw new Error('unused') },
    projectFile: async () => file('one.md'),
  })
  const restored = store.getState()
  assert.equal(restored.activeByTask['task-a'], 'task-a:side-chat:msg-1')
  assert.deepEqual(restored.tabs.map(tab => tab.kind), ['side-chat', 'project-file'])
})

test('retaining boot tasks prunes stale tabs and persists; emptying the workbench removes the key', () => {
  const { storage, data } = memoryStorage()
  const gate = createHydrationGate()
  gate.markHydrated()
  const store = createWorkbenchStore({ storage, gate })
  store.setState(openWorkbenchTab(emptyWorkbenchState(), sideChatTab('alive')))
  store.setState(current => openWorkbenchTab(current, {
    kind: 'changes', taskId: 'deleted', key: 'deleted:changes', label: 'Changes', revision: 1,
  }))
  assert.ok(data.get(WORKBENCH_STORAGE_KEY))

  store.retainTasks(new Set(['alive']))
  assert.deepEqual(store.getState().tabs.map(tab => tab.taskId), ['alive'])
  const persisted = parsePersistedWorkbench(data.get(WORKBENCH_STORAGE_KEY) ?? null)
  assert.deepEqual(persisted?.tabs.map(tab => tab.taskId), ['alive'])

  store.retainTasks(new Set())
  assert.equal(data.has(WORKBENCH_STORAGE_KEY), false)
})