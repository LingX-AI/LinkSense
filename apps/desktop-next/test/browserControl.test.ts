import assert from 'node:assert/strict'
import test from 'node:test'
import { DeviceAvailability } from '../src/main/computer-mcp.ts'
import { BrowserControl, browserUrl, taskBrowserTarget, taskBrowserWindowArgs } from '../src/main/browser-control.ts'

test('Windows uses the installed Edge channel unless the administrator chose a browser', () => {
  const env = { 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)' }
  const installed = (path: string) => path === 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  assert.deepEqual(taskBrowserTarget('win32', env, installed), { channel: 'msedge' })
  assert.deepEqual(taskBrowserTarget('win32', env, () => false), { channel: 'chrome' })
  assert.deepEqual(taskBrowserTarget('darwin', env, installed), { channel: 'chrome' })
  const executablePath = 'D:\\Managed Browser\\browser.exe'
  assert.deepEqual(taskBrowserTarget('win32', { ...env, LINKSENSE_BROWSER_EXECUTABLE: executablePath }, installed),
    { executablePath })
})

test('new task browser windows cap their 16:9 size and center within the available display', () => {
  assert.deepEqual(taskBrowserWindowArgs(), ['--window-size=1120,630'])
  assert.deepEqual(taskBrowserWindowArgs({ x: -1920, y: 24, width: 1920, height: 1044 }),
    ['--window-size=1120,630', '--window-position=-1520,231'])
  assert.deepEqual(taskBrowserWindowArgs({ x: 0, y: 0, width: 1024, height: 600 }),
    ['--window-size=912,513', '--window-position=56,43'])
  assert.deepEqual(taskBrowserWindowArgs({ x: 0, y: 34, width: 1920, height: 520 }),
    ['--window-size=832,468', '--window-position=544,60'])
})

test('browser actions run in order, skip a cancelled caller and recover after a failure', async t => {
  const gate = new BrowserControl(new DeviceAvailability())
  t.after(() => gate.close())
  const { signal } = new AbortController()
  const cancelled = new AbortController()
  const finish = Promise.withResolvers<void>()
  const order: number[] = []
  const first = gate.run(async () => { order.push(1); await finish.promise; throw new Error('failed') }, signal)
  const second = gate.run(async () => order.push(2), cancelled.signal)
  const third = gate.run(async () => order.push(3), signal)
  await Promise.resolve()
  assert.deepEqual(order, [1])
  cancelled.abort()
  finish.resolve()
  await assert.rejects(first, /failed/)
  await assert.rejects(second, { name: 'AbortError' })
  assert.equal(await third, 2)
  assert.deepEqual(order, [1, 3])
})

test('lock drops late results and queued actions, and only new calls run after unlock', async t => {
  const device = new DeviceAvailability()
  const gate = new BrowserControl(device)
  t.after(() => gate.close())
  const { signal } = new AbortController()
  const finish = Promise.withResolvers<void>()
  let ran = false
  const first = gate.run(async active => {
    await finish.promise
    assert.equal(active.aborted, true)
    return 'private page'
  }, signal)
  const second = gate.run(async () => { ran = true }, signal)
  await Promise.resolve()
  device.block('lock')
  await assert.rejects(gate.run(async () => {}, signal), /unavailable/)
  device.unblock('lock')
  finish.resolve()
  await assert.rejects(first, { name: 'AbortError' })
  await assert.rejects(second, { name: 'AbortError' })
  assert.equal(ran, false)
  assert.equal(await gate.run(async () => 'fresh', signal), 'fresh')
  gate.close()
  await assert.rejects(gate.run(async () => {}, signal), { name: 'AbortError' })
})

test('browser navigation refuses local files, custom protocols and embedded credentials', () => {
  for (const value of ['file:///etc/passwd', 'javascript:alert(1)', 'linksense-artifact://a', 'https://user:secret@example.com']) assert.throws(() => browserUrl(value))
  assert.equal(browserUrl('https://example.com'), 'https://example.com/')
})
