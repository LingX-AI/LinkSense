/* global window, document, performance, PerformanceObserver */
import React, { Profiler, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/renderer/src/i18n'
import type { Message } from '../src/shared/protocol'
import { Thread } from '../src/renderer/src/Thread'
import '../src/renderer/src/styles.css'
import '../src/renderer/src/tailwind.css'

const TASK_ID = 'benchmark-task'
const MESSAGE_COUNT = 240

type Bucket = { commits: number; totalMs: number; maxMs: number; samples: number[]; longTasks: number; longTaskMs: number }
function emptyBucket(): Bucket { return { commits: 0, totalMs: 0, maxMs: 0, samples: [], longTasks: 0, longTaskMs: 0 } }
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

function fixtureText(index: number): string {
  if (index % 10 === 0) {
    return [
      `## Result ${index}`,
      '',
      '| Column | Value |',
      '| --- | --- |',
      `| Rows | ${index * 7} |`,
      '| Status | ok |',
      '',
      '```ts',
      `export function step${index}(value: number) {`,
      '  return value * 2 + 1',
      '}',
      '```',
      '',
    ].join('\n')
  }
  if (index % 23 === 0) {
    return [
      `Diagram ${index}:`,
      '',
      '```mermaid',
      'flowchart LR',
      `  A[Start ${index}] --> B{Check}`,
      '  B -->|yes| C[Finish]',
      '  B -->|no| D[Retry]',
      '```',
      '',
    ].join('\n')
  }
  return [
    `Response ${index}.`,
    '',
    'This paragraph checks stable markdown rendering across a long transcript.',
    '',
    '- first point',
    '- second point',
    '',
  ].join('\n')
}

function buildMessages(): Message[] {
  const base = Date.parse('2026-12-01T00:00:00.000Z')
  const messages: Message[] = []
  for (let index = 0; index < MESSAGE_COUNT; index++) {
    const assistant = index % 2 === 1
    messages.push({
      id: `msg-${index}`,
      task_id: TASK_ID,
      role: assistant ? 'assistant' : 'user',
      agent: assistant ? 'codex' : null,
      status: 'done',
      created_at: new Date(base + index * 1000).toISOString(),
      ...(assistant ? { duration_ms: 1400, parts: [{ type: 'text', text: fixtureText(index) }] } : { parts: [{ type: 'text', text: `Prompt number ${index}` }] }),
    })
  }
  return messages
}

const STREAM_TEXT = Array.from({ length: 28 }, (_, index) => [
  `### Streamed section ${index}`,
  '',
  'Streaming markdown must keep completed paragraphs memoized while the live tail updates each frame.',
  '',
  index === 4 ? '```ts\nexport const streamed = true\n```\n' : '',
  index === 8 ? '| A | B |\n| --- | --- |\n| 1 | 2 |\n' : '',
  '- item one',
  '- item two',
  '',
].join('\n')).join('\n') + '\n```mermaid\nflowchart LR\n  A[Stream] --> B[Done]\n```\n'

function StatsSnapshot() {
  const samples = [...bucket.samples].sort((a, b) => a - b)
  return {
    commits: bucket.commits,
    totalMs: Number(bucket.totalMs.toFixed(2)),
    maxMs: Number(bucket.maxMs.toFixed(2)),
    p95Ms: Number((samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))] ?? 0).toFixed(2)),
    longTasks: bucket.longTasks,
    longTaskMs: Number(bucket.longTaskMs.toFixed(2)),
    domNodes: document.querySelectorAll('*').length,
    messages: document.querySelectorAll('.thread-message').length,
  }
}

function nextFrame(): Promise<void> {
  return new Promise(resolve => window.requestAnimationFrame(() => resolve()))
}

let streamRuntime: ((complete: boolean) => Promise<ReturnType<typeof StatsSnapshot>>) | null = null

function App() {
  const initial = useRef(buildMessages())
  const [messages, setMessages] = useState<Message[]>(() => [
    ...initial.current,
    {
      id: 'streaming-reply',
      task_id: TASK_ID,
      role: 'assistant',
      agent: 'codex',
      status: 'streaming',
      created_at: new Date(Date.parse('2026-12-01T01:00:00.000Z')).toISOString(),
      parts: [{ type: 'text', text: '' }],
    },
  ])

  streamRuntime = async complete => {
    if (!complete) {
      bucket = emptyBucket()
      recording = true
      return StatsSnapshot()
    }
    let offset = 0
    const chunkSize = 36
    while (offset < STREAM_TEXT.length) {
      await nextFrame()
      offset = Math.min(STREAM_TEXT.length, offset + chunkSize)
      const nextText = STREAM_TEXT.slice(0, offset)
      setMessages(current => {
        const next = current.slice()
        next[next.length - 1] = {
          ...next[next.length - 1],
          parts: [{ type: 'text', text: nextText }],
        }
        return next
      })
    }
    await nextFrame()
    await nextFrame()
    setMessages(current => {
      const next = current.slice()
      next[next.length - 1] = { ...next[next.length - 1], status: 'done' }
      return next
    })
    await nextFrame()
    await nextFrame()
    recording = false
    return StatsSnapshot()
  }

  return (
    <Profiler id="thread" onRender={(_id, _phase, actualDuration) => {
      if (!recording) return
      bucket.commits += 1
      bucket.totalMs += actualDuration
      bucket.maxMs = Math.max(bucket.maxMs, actualDuration)
      bucket.samples.push(actualDuration)
    }}>
      <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
        <div className="chat-stage" style={{ flex: 1, minHeight: 0 }}>
          <Thread
            backgroundParts={[]}
            messages={messages}
            agents={[{ id: 'codex', name: 'Codex', available: true } as never]}
            busy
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
        </div>
      </div>
    </Profiler>
  )
}

createRoot(document.getElementById('root')!).render(<App />)

Object.assign(window, {
  __bench: {
    ready: false,
    take(stop = true) {
      if (stop) recording = false
      return StatsSnapshot()
    },
    start() {
      bucket = emptyBucket()
      recording = true
    },
    snapshot() { return StatsSnapshot() },
    stream: (complete: boolean) => streamRuntime ? streamRuntime(complete) : Promise.reject(new Error('not ready')),
    async loadEarlier() {
      const button = document.querySelector<HTMLButtonElement>('.thread-window-more')
      if (!button) throw new Error('missing earlier-page button')
      const before = document.querySelectorAll('.thread-message').length
      bucket = emptyBucket()
      recording = true
      button.click()
      const started = performance.now()
      while (performance.now() - started < 8000) {
        await nextFrame()
        if (document.querySelectorAll('.thread-message').length > before) {
          await nextFrame()
          await nextFrame()
          break
        }
      }
      recording = false
      return StatsSnapshot()
    },
  },
})
window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
  ;(window as unknown as { __bench: { ready: boolean } }).__bench.ready = true
}))
