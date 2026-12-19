import assert from 'node:assert/strict'
import test from 'node:test'
import { DeviceAvailability } from '../src/main/computer-mcp.ts'
import { BrowserControl, browserUrl } from '../src/main/browser-control.ts'
import { inAppBrowserTools, parseInAppBrowserToolArguments } from '../src/main/in-app-browser-tools.ts'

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

test('the built-in browser tool contracts accept the implemented commands', () => {
  const inputs = {
    open_in_app_browser: { url: 'https://example.com/' },
    browser_close: {},
    browser_evaluate: { target: 'e1', function: 'element => element.textContent' },
    browser_find: { regex: '/ready/i' },
    browser_fill_form: { fields: [{ target: 'e1', name: 'Email', type: 'textbox', value: 'fixture' }] },
    browser_press_key: { key: 'Enter' },
    browser_type: { target: 'e1', text: 'fixture', submit: true, slowly: false },
    browser_navigate: { url: 'https://example.com/' },
    browser_navigate_back: {},
    browser_take_screenshot: { target: 'e1', type: 'jpeg' },
    browser_snapshot: { target: 'e1', depth: 2 },
    browser_click: { target: 'e1', element: 'Example', button: 'left', modifiers: ['ControlOrMeta'] },
    browser_hover: { target: 'e1' },
    browser_select_option: { target: 'e1', values: ['a', 'b'] },
    browser_tabs: { action: 'select', index: 0 },
    browser_wait_for: { text: 'ready', time: 1 },
  }
  assert.deepEqual(inAppBrowserTools.map(tool => tool.name).sort(), Object.keys(inputs).sort())
  for (const [name, args] of Object.entries(inputs)) assert.deepEqual(parseInAppBrowserToolArguments(name, args), args)
  assert.deepEqual(parseInAppBrowserToolArguments('browser_take_screenshot', { type: 'png', filename: 'old.png', scale: 'css' }), { type: 'png' })
  assert.throws(() => parseInAppBrowserToolArguments('browser_click', { target: 1 }), /Invalid arguments/)
})

test('browser navigation refuses local files, custom protocols and embedded credentials', () => {
  for (const value of ['file:///etc/passwd', 'javascript:alert(1)', 'linksense-artifact://a', 'https://user:secret@example.com']) assert.throws(() => browserUrl(value))
  assert.equal(browserUrl('https://example.com'), 'https://example.com/')
})
