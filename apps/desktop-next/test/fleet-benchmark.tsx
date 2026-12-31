/* global window, document, performance, PerformanceObserver */
import React, { Profiler, memo, useMemo, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { i18n } from '../src/renderer/src/i18n'
import type { Message } from '../src/shared/protocol'
import { Thread } from '../src/renderer/src/Thread'
import '../src/renderer/src/styles.css'

const WORKSPACES = 240
const TASKS_PER_WORKSPACE = 8
const TABS = 180
const RECENT_SWITCH_TASKS = 30
const BASE_MESSAGES = 48
const BURST_TASKS = 25

type TaskStatus = 'idle' | 'running' | 'done' | 'error'

interface FleetTask {
  id: string
  workspace: number
  title: string
  status: TaskStatus
}

interface StatsBucket {
  commits: number
  totalMs: number
  maxMs: number
  samples: number[]
  longTasks: number
  longTaskMs: number
}

function emptyBucket(): StatsBucket {
  return { commits: 0, totalMs: 0, maxMs: 0, samples: [], longTasks: 0, longTaskMs: 0 }
}

let bucket = emptyBucket()
let recording = true

const longTaskObserver = 'PerformanceObserver' in window
  ? new PerformanceObserver(list => {
      if (!recording) return
      for (const entry of list.getEntries()) {
        bucket.longTasks += 1
        bucket.longTaskMs += entry.duration
      }
    })
  : null
try { longTaskObserver?.observe({ entryTypes: ['longtask'] }) } catch { /* Not available in this Electron version. */ }

function nowIso(index: number) {
  return new Date(Date.parse('2026-12-20T00:00:00.000Z') + index * 1000).toISOString()
}

function fixtureMessages(taskId: string, count = BASE_MESSAGES): Message[] {
  const messages: Message[] = []
  for (let index = 0; index < count; index++) {
    const assistant = index % 2 === 1
    messages.push({
      id: `${taskId}-msg-${index}`,
      task_id: taskId,
      role: assistant ? 'assistant' : 'user',
      agent: assistant ? 'codex' : null,
      status: 'done',
      created_at: nowIso(index),
      ...(assistant
        ? {
            duration_ms: 1200,
            parts: [{
              type: 'text' as const,
              text: `Response ${index} for ${taskId}.\n\n- keep the fleet list quiet\n- only the active transcript should wake up\n\n\`\`\`ts\nexport const step = ${index}\n\`\`\``,
            }],
          }
        : { parts: [{ type: 'text' as const, text: `Prompt ${index} for ${taskId}` }] }),
    })
  }
  return messages
}

function streamingMessage(taskId: string): Message {
  return {
    id: `${taskId}-stream`,
    task_id: taskId,
    role: 'assistant',
    agent: 'codex',
    status: 'streaming',
    created_at: nowIso(9999),
    parts: [{ type: 'text', text: '' }],
  }
}

class FleetStore {
  readonly tasks: FleetTask[] = []
  readonly tabs: string[] = []
  readonly burstIds: string[] = []
  private readonly messages = new Map<string, Message[]>()
  private readonly listeners = new Map<string, Set<() => void>>()
  publications = 0
  wakeups = 0
  noopPublications = 0

  constructor() {
    for (let workspace = 0; workspace < WORKSPACES; workspace++) {
      for (let task = 0; task < TASKS_PER_WORKSPACE; task++) {
        const id = `ws-${workspace}-task-${task}`
        this.tasks.push({
          id,
          workspace,
          title: `Task ${task + 1} in workspace ${workspace + 1}`,
          status: task === TASKS_PER_WORKSPACE - 1 ? 'running' : task % 5 === 0 ? 'done' : 'idle',
        })
        if (this.tabs.length < TABS) this.tabs.push(id)
        if (this.tabs.length <= RECENT_SWITCH_TASKS) this.messages.set(id, fixtureMessages(id))
      }
    }
    for (let index = 0; index < BURST_TASKS; index++) {
      const id = `burst-${index}`
      this.burstIds.push(id)
      this.tasks.push({ id, workspace: WORKSPACES + index, title: `Burst task ${index + 1}`, status: 'idle' })
    }
  }

  subscribe(key: string, listener: () => void): () => void {
    let set = this.listeners.get(key)
    if (!set) {
      set = new Set()
      this.listeners.set(key, set)
    }
    set.add(listener)
    return () => { set?.delete(listener) }
  }

  getTask(id: string): FleetTask {
    return this.tasks.find(task => task.id === id) ?? { id, workspace: -1, title: '', status: 'idle' }
  }

  getMessages(id: string): Message[] {
    return this.messages.get(id) ?? EMPTY_MESSAGES
  }

  setMessages(id: string, messages: Message[]): void {
    const previous = this.messages.get(id)
    if (previous === messages) {
      this.noopPublications += 1
      return
    }
    this.publications += 1
    this.messages.set(id, messages)
    this.emit(`messages:${id}`)
  }

  updateTask(id: string, patch: Partial<Pick<FleetTask, 'status' | 'title'>>): void {
    const index = this.tasks.findIndex(task => task.id === id)
    if (index < 0) return
    const previous = this.tasks[index]
    if (previous.status === patch.status && previous.title === patch.title) {
      this.noopPublications += 1
      return
    }
    this.publications += 1
    this.tasks[index] = { ...previous, ...patch }
    this.emit(`task:${id}`)
  }

  prepareBurst(id: string): void {
    this.messages.set(id, fixtureMessages(id, 24))
  }

  drainStoreCounters() {
    const snapshot = {
      publications: this.publications,
      wakeups: this.wakeups,
      noopPublications: this.noopPublications,
    }
    this.publications = 0
    this.wakeups = 0
    this.noopPublications = 0
    return snapshot
  }

  private emit(key: string): void {
    const set = this.listeners.get(key)
    if (!set) return
    for (const listener of [...set]) {
      this.wakeups += 1
      listener()
    }
  }
}

const EMPTY_MESSAGES: Message[] = []
const store = new FleetStore()
let activeTaskId = store.tabs[0]

function useTask(taskId: string): FleetTask {
  return useSyncExternalStore(
    listener => store.subscribe(`task:${taskId}`, listener),
    () => store.getTask(taskId),
  )
}

const FleetRow = memo(function FleetRow({ taskId }: { taskId: string }) {
  const task = useTask(taskId)
  return (
    <div className="fleet-row" data-status={task.status}>
      <span>{task.title}</span>
      <small>{task.status}</small>
    </div>
  )
})

const FleetList = memo(function FleetList() {
  const groups = useMemo(() => {
    const result: Array<{ workspace: number; tasks: string[] }> = []
    for (const task of store.tasks) {
      if (task.workspace >= WORKSPACES) continue
      const last = result[result.length - 1]
      if (last && last.workspace === task.workspace) last.tasks.push(task.id)
      else result.push({ workspace: task.workspace, tasks: [task.id] })
    }
    return result
  }, [])
  return (
    <aside className="fleet-list" aria-label="Synthetic workspace fleet">
      {groups.map(group => (
        <section key={group.workspace}>
          <h4>Workspace {group.workspace + 1}</h4>
          {group.tasks.map(taskId => <FleetRow key={taskId} taskId={taskId} />)}
        </section>
      ))}
    </aside>
  )
})

function ActiveThread({ taskId }: { taskId: string }) {
  const messages = useSyncExternalStore(
    listener => store.subscribe(`messages:${taskId}`, listener),
    () => store.getMessages(taskId),
  )
  return (
    <Thread
      backgroundParts={[]}
      messages={messages}
      agents={[{ id: 'codex', name: 'Codex', available: true } as never]}
      busy={messages.some(message => message.status === 'streaming')}
      permission={null}
      elicitation={null}
      onPermission={async () => false}
      onElicitation={async () => false}
      editingMessage={null}
      onEdit={() => undefined}
      onCancelEdit={() => undefined}
      onSubmitEdit={async () => false}
      onRetry={() => undefined}
      onContinue={() => undefined}
      empty={<div />}
    />
  )
}

function nextFrame(): Promise<void> {
  return new Promise(resolve => window.requestAnimationFrame(() => resolve()))
}

let updateActive: ((taskId: string) => void) | null = null

function App() {
  const [activeId, setActiveId] = React.useState(activeTaskId)
  updateActive = (taskId: string) => {
    activeTaskId = taskId
    setActiveId(taskId)
  }
  return (
    <div className="fleet-benchmark-app">
      <div className="fleet-tabs" aria-label="Synthetic tabs">
        {store.tabs.slice(0, TABS).map((id, index) => (
          <button key={id} type="button" data-active={id === activeId} onClick={() => updateActive?.(id)}>
            Tab {index + 1}
          </button>
        ))}
      </div>
      <div className="fleet-benchmark-body">
        <FleetList />
        <main className="fleet-chat">
          <Profiler id="fleet-thread" onRender={(_id, _phase, actualDuration) => {
            if (!recording) return
            bucket.commits += 1
            bucket.totalMs += actualDuration
            bucket.maxMs = Math.max(bucket.maxMs, actualDuration)
            bucket.samples.push(actualDuration)
          }}>
            <ActiveThread taskId={activeId} />
          </Profiler>
        </main>
      </div>
    </div>
  )
}

const root = createRoot(document.getElementById('root')!)
function startRecording() {
  bucket = emptyBucket()
  recording = true
}

function stopRecording() {
  recording = false
  const samples = [...bucket.samples].sort((a, b) => a - b)
  return {
    commits: bucket.commits,
    totalCommitMs: Number(bucket.totalMs.toFixed(2)),
    maxCommitMs: Number(bucket.maxMs.toFixed(2)),
    p95CommitMs: Number((samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))] ?? 0).toFixed(2)),
    longTasks: bucket.longTasks,
    longTaskMs: Number(bucket.longTaskMs.toFixed(2)),
  }
}

function memoryHeapMb(): number | null {
  const memory = (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory
  return memory?.usedJSHeapSize ? Number((memory.usedJSHeapSize / 1048576).toFixed(2)) : null
}

function domSnapshot() {
  return {
    domNodes: document.querySelectorAll('*').length,
    fleetRows: document.querySelectorAll('.fleet-row').length,
    messages: document.querySelectorAll('.thread-message').length,
  }
}

const STREAM_TEXT = Array.from({ length: 32 }, (_, index) => [
  `### Fleet stream section ${index}`,
  '',
  'Only the active transcript should receive this update while the fleet stays idle.',
  '',
  index % 6 === 0 ? '```ts\nexport const fleet = true\n```\n' : '',
  '- row one',
  '- row two',
  '',
].join('\n')).join('\n')

async function streamScenario(updates: number) {
  const taskId = activeTaskId
  const base = store.getMessages(taskId).filter(message => message.id !== `${taskId}-stream`)
  store.setMessages(taskId, [...base, streamingMessage(taskId)])
  await nextFrame()
  startRecording()
  const countersBefore = store.drainStoreCounters()
  void countersBefore
  let offset = 0
  const chunk = Math.max(8, Math.ceil(STREAM_TEXT.length / Math.max(1, updates)))
  for (let index = 0; index < updates; index++) {
    await nextFrame()
    offset = Math.min(STREAM_TEXT.length, offset + chunk)
    const current = store.getMessages(taskId)
    const next = current.slice()
    next[next.length - 1] = { ...next[next.length - 1], parts: [{ type: 'text', text: STREAM_TEXT.slice(0, offset) }] }
    store.setMessages(taskId, next)
  }
  await nextFrame()
  await nextFrame()
  const timings = stopRecording()
  store.updateTask(taskId, { status: 'done' })
  const storeCounters = store.drainStoreCounters()
  return { updates, ...timings, store: storeCounters, ...domSnapshot(), heapMb: memoryHeapMb() }
}

async function switchScenario(count: number) {
  const ids = store.tabs.slice(0, RECENT_SWITCH_TASKS)
  let index = Math.max(0, ids.indexOf(activeTaskId))
  startRecording()
  const countersBefore = store.drainStoreCounters()
  void countersBefore
  const started = performance.now()
  for (let step = 0; step < count; step++) {
    index = (index + 1) % ids.length
    updateActive?.(ids[index])
    await nextFrame()
    await nextFrame()
  }
  const durationMs = performance.now() - started
  const timings = stopRecording()
  const storeCounters = store.drainStoreCounters()
  return {
    switches: count,
    averageSwitchMs: Number((durationMs / Math.max(1, count)).toFixed(2)),
    ...timings,
    store: storeCounters,
    ...domSnapshot(),
    heapMb: memoryHeapMb(),
  }
}

async function burstScenario(count: number) {
  const ids = store.burstIds.slice(0, count)
  let success = 0
  const started = performance.now()
  const countersBefore = store.drainStoreCounters()
  void countersBefore
  for (const id of ids) {
    store.prepareBurst(id)
    updateActive?.(id)
    await nextFrame()
    await nextFrame()
    if (document.querySelectorAll('.thread-message').length > 0) success += 1
  }
  const durationMs = performance.now() - started
  const storeCounters = store.drainStoreCounters()
  return {
    tasks: ids.length,
    success,
    durationMs: Number(durationMs.toFixed(2)),
    store: storeCounters,
    ...domSnapshot(),
    heapMb: memoryHeapMb(),
  }
}

async function idleScenario(ms: number) {
  store.drainStoreCounters()
  startRecording()
  await new Promise(resolve => window.setTimeout(resolve, ms))
  const timings = stopRecording()
  const storeCounters = store.drainStoreCounters()
  return { durationMs: ms, ...timings, store: storeCounters, ...domSnapshot(), heapMb: memoryHeapMb() }
}

async function boot() {
  await i18n.changeLanguage('en-US')
  root.render(<App />)
  await nextFrame()
  await nextFrame()
  Object.assign(window, {
    __fleet: {
      ready: true,
      idle: idleScenario,
      stream: streamScenario,
      switch: switchScenario,
      burst: burstScenario,
      reset() {
        store.drainStoreCounters()
        startRecording()
        return domSnapshot()
      },
      snapshot() {
        return { activeTaskId, ...domSnapshot(), heapMb: memoryHeapMb(), config: { workspaces: WORKSPACES, tasksPerWorkspace: TASKS_PER_WORKSPACE, tabs: TABS } }
      },
    },
  })
}

void boot()