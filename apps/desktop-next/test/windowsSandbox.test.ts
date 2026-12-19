import assert from 'node:assert/strict'
import test from 'node:test'
import { WindowsSandbox } from '../src/main/windows-sandbox.ts'

const cwd = 'C:\\Users\\Example\\AppData\\Roaming\\LinkSense\\projectless'
const tick = () => new Promise(resolve => setImmediate(resolve))

test('readiness is read-only, honors native readiness, and fails closed on drift', async () => {
  for (const status of ['ready', 'notConfigured', 'updateRequired', 'other']) {
    const sandbox = new WindowsSandbox(async (method, params) => {
      assert.equal(method, 'windowsSandbox/readiness')
      assert.equal(params, null)
      return { status }
    }, () => assert.fail('no refresh'))
    assert.equal(await sandbox.read(), status === 'other' ? 'failed' : status)
    if (status === 'ready' || status === 'other') assert.equal(await sandbox.setup(cwd), status === 'ready' ? status : 'failed')
  }
})

test('setup coalesces clicks, waits for native completion and refreshes the inventory before reading again', async () => {
  const calls: string[] = []
  let refreshed = false
  const sandbox = new WindowsSandbox(async (method, params) => {
    calls.push(method)
    if (method === 'windowsSandbox/readiness') return { status: refreshed ? 'ready' : 'notConfigured' }
    assert.deepEqual(params, { mode: 'elevated', cwd })
    return { started: true }
  }, () => { refreshed = true })
  const first = sandbox.setup(cwd)
  const second = sandbox.setup(cwd)
  await tick()
  sandbox.completed({ mode: 'unelevated', success: true })
  assert.equal(refreshed, false)
  const read = sandbox.read()
  sandbox.completed({ mode: 'elevated', success: true })
  assert.deepEqual(await Promise.all([first, second, read]), ['ready', 'ready', 'ready'])
  assert.deepEqual(calls, ['windowsSandbox/readiness', 'windowsSandbox/setupStart', 'windowsSandbox/readiness'])
})

test('rejection, invalid acknowledgment, native failure, shutdown and timeout never authorize or retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const reason of ['denied', 'invalid', 'failed', 'exit', 'timeout']) {
    let starts = 0
    const sandbox = new WindowsSandbox(async method => {
      if (method === 'windowsSandbox/readiness') return { status: 'updateRequired' }
      starts++
      if (reason === 'denied') throw new Error('private system details')
      return { started: reason !== 'invalid' }
    }, () => assert.fail('unexpected inventory refresh'))
    const result = sandbox.setup(cwd)
    await tick()
    if (reason === 'failed') sandbox.completed({ mode: 'elevated', success: false, error: 'private' })
    if (reason === 'exit') sandbox.disconnect()
    if (reason === 'timeout') t.mock.timers.tick(300_000)
    assert.equal(await result, 'failed')
    assert.equal(starts, 1)
    assert.equal(await sandbox.read(), 'updateRequired')
  }
})
