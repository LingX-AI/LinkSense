import assert from 'node:assert/strict'
import test from 'node:test'
import { createHydrationGate, type StorageLike } from '../src/renderer/src/hydrationGate.ts'

function memoryStorage(options: { throwOnWrite?: boolean } = {}) {
  const data = new Map<string, string>()
  const writes: string[] = []
  const storage: StorageLike = {
    getItem: key => data.get(key) ?? null,
    setItem(key, value) {
      if (options.throwOnWrite) throw new Error('quota')
      data.set(key, value)
      writes.push(`set:${key}=${value}`)
    },
    removeItem(key) {
      if (options.throwOnWrite) throw new Error('quota')
      data.delete(key)
      writes.push(`remove:${key}`)
    },
  }
  return { storage, data, writes }
}

test('writes are deferred and coalesced until boot hydration completes', () => {
  const gate = createHydrationGate()
  const { storage, writes } = memoryStorage()
  storage.setItem('workbench', 'restored')
  writes.length = 0

  gate.write(storage, 'workbench', 'first')
  gate.write(storage, 'workbench', 'second')
  gate.write(storage, 'theme', 'dark')
  assert.equal(gate.pendingCount(), 2)
  assert.deepEqual(writes, [])
  assert.equal(gate.read(storage, 'workbench'), 'restored')

  gate.markHydrated()
  assert.equal(gate.hydrated, true)
  assert.equal(gate.pendingCount(), 0)
  assert.deepEqual(writes, ['set:workbench=second', 'set:theme=dark'])
  assert.equal(storage.getItem('workbench'), 'second')
})

test('a remove queued before hydration wins over an earlier write for the same key', () => {
  const gate = createHydrationGate()
  const { storage, writes } = memoryStorage()
  storage.setItem('workbench', 'restored')
  writes.length = 0

  gate.write(storage, 'workbench', 'next')
  gate.remove(storage, 'workbench')
  gate.markHydrated()

  assert.deepEqual(writes, ['remove:workbench'])
  assert.equal(storage.getItem('workbench'), null)
})

test('writes after hydration apply synchronously and marking twice does not replay', () => {
  const gate = createHydrationGate()
  const { storage, writes } = memoryStorage()
  gate.markHydrated()
  gate.write(storage, 'key', 'value')
  gate.markHydrated()
  assert.deepEqual(writes, ['set:key=value'])
  assert.equal(gate.pendingCount(), 0)
})

test('storage failures are swallowed so the renderer keeps working', () => {
  const gate = createHydrationGate()
  const { storage } = memoryStorage({ throwOnWrite: true })
  assert.doesNotThrow(() => {
    gate.write(storage, 'key', 'value')
    gate.markHydrated()
    gate.write(storage, 'key', 'next')
  })
  assert.equal(gate.read(storage, 'missing'), null)
})