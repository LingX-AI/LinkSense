import assert from 'node:assert/strict'
import test from 'node:test'
import { LocalRuntimes } from '../src/main/local-runtimes.ts'
import type { AgentId } from '../src/shared/local-agents.ts'

function harness() {
  let ready = false
  let scans = 0
  let installs = 0
  const tools = {
    discover: async (id: AgentId) => {
      scans++
      return ready && id === 'claude'
        ? { source: 'managed' as const, path: '/private/claude', version: '2.1.352' }
        : { source: 'missing' as const, path: null, version: null }
    },
    downloadSize: (id: AgentId) => id === 'dsh' ? null : 100,
    install: async (_id: AgentId, signal: AbortSignal, report: (done: number, total: number) => void) => {
      installs++
      report(20, 100)
      await new Promise(resolve => setImmediate(resolve))
      signal.throwIfAborted()
      ready = true
      return '/private/claude'
    },
  }
  return { tools, counts: () => [scans, installs] }
}

test('scans are shared and read-only, installation refreshes the binding without exposing paths', async () => {
  const { tools, counts } = harness()
  const registry = new LocalRuntimes(tools)
  const [before, same] = await Promise.all([registry.snapshot(), registry.snapshot()])
  assert.equal(before, same)
  assert.deepEqual(counts(), [2, 0])
  assert.deepEqual(before.paths, {})
  for (const id of ['pi', 'dsh', 'ai-sdk'] as const) {
    assert.equal(before.summary.get(id)?.source, 'builtin')
    assert.equal(before.summary.get(id)?.downloadBytes, null)
    assert.deepEqual(await registry.install(id, () => {}), { ok: false, reason: 'unsupported' })
  }
  const values: number[] = []
  const first = registry.install('claude', progress => values.push(progress.received))
  assert.deepEqual(await registry.install('claude', () => {}), { ok: false, reason: 'busy' })
  assert.deepEqual(await first, { ok: true })
  assert.deepEqual(values, [20])
  const current = await registry.snapshot()
  assert.deepEqual(current.paths, { claude: '/private/claude' })
  assert.deepEqual(current.summary.get('claude'), { source: 'managed', version: '2.1.352', downloadBytes: 100 })
  assert.deepEqual(await registry.install('claude', () => {}), { ok: true })
  assert.equal(counts()[1], 1)
})

test('cancel leaves the previous registry intact and permits retry', async () => {
  const { tools } = harness()
  const registry = new LocalRuntimes(tools)
  const pending = registry.install('claude', () => registry.cancel('claude'))
  assert.deepEqual(await pending, { ok: false, reason: 'cancelled' })
  assert.deepEqual((await registry.snapshot()).paths, {})
  assert.deepEqual(await registry.install('claude', () => {}), { ok: true })
})

test('failed downloads never return error detail or overwrite a binding', async () => {
  const { tools } = harness()
  const registry = new LocalRuntimes({ ...tools, install: async () => { throw new Error('RUNTIME_INTEGRITY') } })
  assert.deepEqual(await registry.install('claude', () => {}), { ok: false, reason: 'integrity' })
  assert.deepEqual((await registry.snapshot()).paths, {})
})
