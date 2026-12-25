import assert from 'node:assert/strict'
import test from 'node:test'
import { importWithRetry, resolveNamedComponent } from '../src/renderer/src/lazyWithRetry.ts'

test('a transient chunk failure is retried before giving up', async () => {
  let attempts = 0
  const delays: number[] = []
  const result = await importWithRetry(async () => {
    attempts++
    if (attempts < 3) throw new Error('chunk not ready')
    return 'loaded'
  }, { retries: 3, delayMs: 25, wait: async ms => { delays.push(ms) } })
  assert.equal(result, 'loaded')
  assert.equal(attempts, 3)
  assert.deepEqual(delays, [25, 25])
})

test('retries are bounded and the last error is rethrown', async () => {
  let attempts = 0
  await assert.rejects(
    importWithRetry(async () => {
      attempts++
      throw new Error(`boom ${attempts}`)
    }, { retries: 2, delayMs: 10, wait: async () => {} }),
    /boom 3/u,
  )
  assert.equal(attempts, 3)
})

test('zero retries fails fast without waiting', async () => {
  let waited = false
  let attempts = 0
  await assert.rejects(importWithRetry(async () => {
    attempts++
    throw new Error('missing')
  }, { retries: 0, wait: async () => { waited = true } }), /missing/u)
  assert.equal(attempts, 1)
  assert.equal(waited, false)
})

test('named lazy exports resolve components and reject missing or invalid exports', () => {
  function Screen() { return null }
  assert.equal(resolveNamedComponent({ Screen }, 'Screen'), Screen)
  const memoLike = { $$typeof: Symbol.for('react.memo') }
  assert.equal(resolveNamedComponent({ Screen: memoLike }, 'Screen'), memoLike)
  assert.throws(() => resolveNamedComponent({}, 'Screen'), /missing component export "Screen"/u)
  assert.throws(() => resolveNamedComponent({ Screen: 'nope' }, 'Screen'), /missing component export "Screen"/u)
})