import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { ComputerPermissionGuide } from '../src/main/computer-guide.ts'
import { DeviceAvailability } from '../src/main/computer-mcp.ts'
import { emptyComputerPermissions } from '../src/main/computer-status.ts'
import type { ComputerStatus } from '../src/shared/protocol.ts'

const request = () => ({ id: randomUUID(), permission: 'screenRecording', locale: 'zh-CN' })
const tick = () => new Promise(resolve => setImmediate(resolve))

function fixture() {
  const device = new DeviceAvailability()
  const status: ComputerStatus = {
    available: true, platform: 'darwin', version: '1', bundleIdentifier: 'org.linksense.desktop',
    permissions: { ...emptyComputerPermissions(), screenRecording: 'missing' },
  }
  const calls: string[][] = []
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), kill() { return true },
  })
  let reads = 0
  const guide = new ComputerPermissionGuide(device, async () => { reads++; return status }, (permission, locale) => {
    calls.push([permission, locale])
    return child
  })
  return { device, guide, calls, status, child, reads: () => reads }
}

test('rejects other permissions, arbitrary paths and invalid locales before checking the OS', async () => {
  const { guide, calls, reads } = fixture()
  for (const invalid of [null, {}, { ...request(), permission: 'automation' }, { ...request(), locale: '--help' },
    { ...request(), target: '/Other.app' }, { ...request(), id: 'not-an-id' }])
    assert.equal(await guide.open(invalid), 'failed')
  assert.deepEqual(calls, [])
  assert.equal(reads(), 0)
})

test('a blocked device, unavailable runtime or already granted permission never starts a guide', async () => {
  const { guide, device, calls, status } = fixture()
  device.block('lock')
  assert.equal(await guide.open(request()), 'blocked')
  device.unblock('lock')
  status.platform = 'win32'
  assert.equal(await guide.open(request()), 'failed')
  status.platform = 'darwin'
  status.available = false
  assert.equal(await guide.open(request()), 'failed')
  status.available = true
  status.permissions.screenRecording = 'granted'
  assert.equal(await guide.open(request()), 'granted')
  assert.deepEqual(calls, [])
})

test('cancel during preflight prevents a late launch and stale IDs cannot close another guide', async () => {
  const { guide, calls, child } = fixture()
  const first = request()
  const opening = guide.open(first)
  guide.close(first.id)
  assert.equal(await opening, 'closed')
  const next = request()
  const result = guide.open(next)
  await tick()
  guide.close(first.id)
  assert.equal(await guide.open(request()), 'busy')
  assert.equal(child.stdin.writableEnded, false)
  guide.close(next.id)
  assert.equal(await result, 'closed')
  assert.equal(child.stdin.writableEnded, true)
  assert.deepEqual(calls, [['screenRecording', 'zh-CN']])
})

test('only a fresh positive runtime check ends a running guide as granted', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { guide, status, child, reads } = fixture()
  const result = guide.open(request())
  await tick()
  child.stdout.write('rea')
  child.stdout.write('dy\n')
  status.permissions.accessibility = 'granted'
  t.mock.timers.tick(2500)
  await tick()
  assert.equal(child.stdin.writableEnded, false)
  assert.ok(reads() > 1)
  status.permissions.screenRecording = 'granted'
  t.mock.timers.tick(2500)
  assert.equal(await result, 'granted')
  assert.equal(child.stdin.writableEnded, true)
  const finished = reads()
  t.mock.timers.tick(300_000)
  assert.equal(reads(), finished)
})

test('a hanging probe never overlaps another probe or prevents the guide expiring', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { device, child, status } = fixture()
  const pending = Promise.withResolvers<ComputerStatus>()
  let reads = 0
  const guide = new ComputerPermissionGuide(device, async () => ++reads === 1 ? status : pending.promise, () => child)
  const result = guide.open(request())
  await tick()
  child.stdout.write('ready\n')
  t.mock.timers.tick(2000)
  await tick()
  t.mock.timers.tick(300_000)
  assert.equal(await result, 'closed')
  status.permissions.screenRecording = 'granted'
  pending.resolve(status)
  await tick()
  assert.equal(reads, 2)
  assert.equal(child.stdin.writableEnded, true)
})

test('native close, missing helper, timeout and device lock cannot grant or retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const cause of ['closed', 'failed', 'timeout', 'blocked', 'malformed']) {
    const { guide, child, device, calls } = fixture()
    const result = guide.open({ ...request(), locale: 'ja-JP', permission: 'accessibility' })
    await tick()
    if (cause === 'closed') { child.stdout.write('ready\n'); child.emit('close', 0) }
    if (cause === 'failed') child.emit('error', new Error('missing helper'))
    if (cause === 'timeout') t.mock.timers.tick(12_000)
    if (cause === 'blocked') device.block('suspend')
    if (cause === 'malformed') child.stdout.write('granted\n')
    assert.equal(await result, ['timeout', 'malformed'].includes(cause) ? 'failed' : cause)
    assert.deepEqual(calls, [['accessibility', 'ja-JP']])
    assert.equal(child.stdin.writableEnded, true)
  }
})
