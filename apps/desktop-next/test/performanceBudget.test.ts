import assert from 'node:assert/strict'
import test from 'node:test'
import { createHydrationGate, type StorageLike } from '../src/renderer/src/hydrationGate.ts'
import { applyUpdates, collectUpdate, type UpdateFrame } from '../src/renderer/src/transcriptUpdates.ts'
import type { Message } from '../src/shared/protocol.ts'

function instrumentedStorage(): { storage: StorageLike; writes: string[] } {
  const values = new Map<string, string>()
  const writes: string[] = []
  return {
    writes,
    storage: {
      getItem(key) { return values.get(key) ?? null },
      setItem(key, value) { writes.push(key); values.set(key, value) },
      removeItem(key) { writes.push(key); values.delete(key) },
    },
  }
}

test('hydration write gate coalesces pre-hydration writes regardless of fleet size', () => {
  for (const scale of [1, 10]) {
    const gate = createHydrationGate()
    const { storage, writes } = instrumentedStorage()
    const keys = 10
    const writesPerKey = 100 * scale
    for (let index = 0; index < writesPerKey; index++) {
      gate.write(storage, `panel:${index % keys}`, String(index))
    }
    assert.equal(gate.pendingCount(), keys)
    assert.equal(writes.length, 0)
    gate.markHydrated()
    // The write budget is exactly one write per key, not per attempted update.
    assert.equal(writes.length, keys)
    assert.equal(gate.pendingCount(), 0)
    gate.write(storage, 'panel:0', 'same-after-hydration')
    gate.write(storage, 'panel:0', 'same-after-hydration')
    assert.equal(writes.length, keys + 2)
  }
})

test('transcript update coalescer keeps one snapshot per part at 10x burst scale', () => {
  for (const scale of [1, 10]) {
    const frame: UpdateFrame = new Map()
    const updates = 100 * scale
    for (let index = 0; index < updates; index++) {
      collectUpdate(frame, {
        task_id: 'task-a',
        message_id: 'message-1',
        part_index: 0,
        part: { type: 'text', text: `chunk-${index}` },
      })
    }
    assert.equal(frame.size, 1)
    assert.equal(frame.get('message-1')?.size, 1)

    const previous: Message[] = Array.from({ length: 40 }, (_, index) => ({
      id: `message-${index + 1}`,
      task_id: 'task-a',
      role: 'assistant',
      agent: 'codex',
      status: 'streaming',
      created_at: '2026-12-23T00:00:00.000Z',
      parts: [{ type: 'text', text: `old-${index}` }],
    }))
    const next = applyUpdates(previous, frame, 'task-a', 'codex')
    // The frame is coalesced before apply, so one array copy and one message
    // replacement cover an entire burst of deltas.
    assert.notEqual(next, previous)
    assert.equal(next.length, previous.length)
    assert.equal(next[0].parts[0]?.type === 'text' ? next[0].parts[0].text : '', `chunk-${updates - 1}`)
    let changedMessages = 0
    for (let index = 0; index < next.length; index++) {
      if (next[index] !== previous[index]) changedMessages += 1
    }
    assert.equal(changedMessages, 1)
  }
})

test('transcript update coalescer is a zero-allocation no-op for other tasks', () => {
  for (const scale of [1, 10]) {
    const frame: UpdateFrame = new Map()
    for (let index = 0; index < 20 * scale; index++) {
      collectUpdate(frame, {
        task_id: 'task-other',
        message_id: `other-message-${index}`,
        part_index: 0,
        part: { type: 'text', text: 'ignored' },
      })
    }
    const previous: Message[] = [{
      id: 'message-1',
      task_id: 'task-a',
      role: 'assistant',
      agent: 'codex',
      status: 'streaming',
      created_at: '2026-12-23T00:00:00.000Z',
      parts: [{ type: 'text', text: 'stable' }],
    }]
    const next = applyUpdates(previous, frame, 'task-a', 'codex')
    assert.equal(next, previous)
    assert.equal(next.length, 1)
  }
})