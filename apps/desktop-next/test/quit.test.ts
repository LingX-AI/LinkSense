import assert from 'node:assert/strict'
import test from 'node:test'
import { closeDraftWindow, createQuitHandler, hideWindowOnClose, quitPrompt, trayQuitItem } from '../src/main/quit.ts'
import { supportedLocales } from '../src/main/locale.ts'
import { CoreClient } from '../src/main/core-client.ts'
import { closeSmokeApp } from '../scripts/close-smoke-app.mjs'

test('only the Windows tray offers the localized native quit action', () => {
  assert.deepEqual(trayQuitItem('win32', 'zh-Hans'), { role: 'quit', label: '退出 LinkSense' })
  assert.deepEqual(trayQuitItem('win32', 'en-US'), { role: 'quit', label: 'Exit LinkSense' })
  assert.deepEqual(trayQuitItem('win32', 'unknown'), trayQuitItem('win32', 'en-US'))
  assert.equal(trayQuitItem('darwin', 'zh-CN'), null)
  assert.equal(trayQuitItem('linux', 'en-US'), null)
})

test('closing the desktop window hides it and a real quit allows the final close', () => {
  const events: string[] = []
  const event = { preventDefault: () => events.push('prevent') }
  const guard = hideWindowOnClose(() => events.push('hide'))
  guard.onClose(event)
  assert.deepEqual(events, ['prevent', 'hide'])
  guard.allowClose()
  guard.onClose(event)
  assert.deepEqual(events, ['prevent', 'hide'])
})

test('idle quit prevents the native default and completes cleanup before exiting once', async () => {
  const calls: string[] = []
  const quit = createQuitHandler({
    isActive: () => false,
    confirm: () => assert.fail('no pending tasks'),
    closeBrowserHost: async () => {},
    cleanup: () => [() => { calls.push('closing') }, async () => { calls.push('closed') }],
    exit: () => { calls.push('exit') },
  })
  const event = { preventDefault: () => { calls.push('prevent') } }
  await Promise.all([quit(event), quit(event)])
  assert.deepEqual(calls, ['prevent', 'closing', 'closed', 'prevent', 'exit'])
})

test('a second quit never bypasses active-task consent, and cancel leaves resources intact', async () => {
  const decision = Promise.withResolvers<boolean>()
  let asked = 0
  let closed = 0
  let browserClosed = 0
  let exited = 0
  const quit = createQuitHandler({
    isActive: () => true,
    confirm: () => ++asked === 1 ? decision.promise : Promise.resolve(true),
    closeBrowserHost: async () => { browserClosed++ },
    cleanup: () => [() => { closed++ }],
    exit: () => { exited++ },
  })
  const event = { preventDefault: () => undefined }
  const first = quit(event)
  await quit(event)
  assert.equal(asked, 1)
  decision.resolve(false)
  await first
  assert.deepEqual([closed, browserClosed, exited], [0, 0, 0])
  await quit(event)
  assert.deepEqual([asked, closed, browserClosed, exited], [2, 1, 1, 1])
})

test('a failed confirmation leaves the app running', async () => {
  const quit = createQuitHandler({
    isActive: () => true,
    confirm: async () => { throw new Error() },
    closeBrowserHost: () => assert.fail('closed without consent'),
    cleanup: () => assert.fail('cleaned up without consent'),
    exit: () => assert.fail('exited without consent'),
  })
  await quit({ preventDefault: () => undefined })
})

test('quit allows pagehide to commit its draft and flushes pending storage before exit', async () => {
  const events: string[] = []
  let closed: () => void = () => assert.fail('closed handler missing')
  const window = {
    isDestroyed: () => false,
    webContents: { session: { flushStorageData: () => events.push('flush') } },
    once: (name: string, callback: () => void) => { assert.equal(name, 'closed'); closed = callback },
    close: () => queueMicrotask(() => { events.push('pagehide'); closed() }),
  }
  const quit = createQuitHandler({
    isActive: () => false,
    confirm: () => assert.fail('unexpected confirmation'),
    closeBrowserHost: async () => {},
    cleanup: () => [() => closeDraftWindow(window)],
    exit: () => { events.push('exit') },
  })
  await quit({ preventDefault: () => undefined })
  await closeDraftWindow(null)
  await closeDraftWindow({ ...window, isDestroyed: () => true })
  assert.deepEqual(events, ['pagehide', 'flush', 'exit'])
})

test('a throwing disposer or stalled MCP never prevents other cleanup or exit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let exited = false
  let otherClosed = false
  const quit = createQuitHandler({
    isActive: () => false,
    confirm: async () => true,
    closeBrowserHost: async () => {},
    cleanup: () => [
      () => { throw new Error('already gone') },
      async () => { throw new Error('socket closed') },
      () => new Promise<void>(() => {}),
      () => { otherClosed = true },
    ],
    exit: () => { exited = true },
  })
  const running = quit({ preventDefault: () => undefined })
  assert.equal(otherClosed, true)
  assert.equal(exited, false)
  t.mock.timers.tick(3_000)
  await running
  assert.equal(exited, true)
})

test('quit waits for browser shutdown after the ordinary cleanup deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const browser = Promise.withResolvers<void>()
  let closed = false
  let exited = false
  const quit = createQuitHandler({
    isActive: () => false,
    confirm: async () => true,
    closeBrowserHost: () => browser.promise.then(() => { closed = true }),
    cleanup: () => [() => new Promise<void>(() => {})],
    exit: () => { exited = true },
  })
  const running = quit({ preventDefault: () => undefined })
  t.mock.timers.tick(3_000)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(exited, false)
  browser.resolve()
  await running
  assert.equal(closed, true)
  assert.equal(exited, true)
})

test('quit prompt covers each locale, keeping cancel distinct from destructive quit', () => {
  const copies = supportedLocales.map(quitPrompt)
  assert.equal(new Set(copies.map(copy => copy.message)).size, supportedLocales.length)
  for (const copy of copies) {
    assert.ok(copy.detail && copy.cancel && copy.quit)
    assert.notEqual(copy.cancel, copy.quit)
  }
  assert.deepEqual(quitPrompt('zh-Hans'), quitPrompt('zh-CN'))
  assert.deepEqual(quitPrompt('unknown'), quitPrompt('en-US'))
})

test('smoke shutdown accepts only the localized quit confirmation and requires a clean process exit', async () => {
  type DialogOptions = { message: string; buttons: string[] }
  const dialog = { showMessageBox: async (_options: DialogOptions) => ({ response: 0, checkboxChecked: false }) }
  const child = { exitCode: null as number | null, signalCode: null as NodeJS.Signals | null,
    kill: () => assert.fail('a responsive application must not be killed') }
  const application = {
    process: () => child,
    evaluate: async (install: (electron: { dialog: typeof dialog }, prompts: Array<ReturnType<typeof quitPrompt>>) => void,
      prompts: Array<ReturnType<typeof quitPrompt>>) => install({ dialog }, prompts),
    close: async () => {
      for (const locale of supportedLocales) {
        const prompt = quitPrompt(locale)
        assert.equal((await dialog.showMessageBox({ message: prompt.message, buttons: [prompt.cancel, prompt.quit] })).response, 1)
      }
      assert.equal((await dialog.showMessageBox({ message: 'Unrelated permission', buttons: ['Cancel', 'Allow'] })).response, 0)
      child.exitCode = 0
    },
  }
  await closeSmokeApp(application)
  child.exitCode = null
  child.signalCode = 'SIGKILL'
  await assert.rejects(closeSmokeApp(application), /terminated by a signal/)
})

test('smoke shutdown fails if forced termination is needed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const child = { exitCode: null, signalCode: null as NodeJS.Signals | null,
    kill: (signal: NodeJS.Signals) => { child.signalCode = signal; return true } }
  const closing = closeSmokeApp({
    process: () => child,
    evaluate: async () => {},
    close: () => new Promise<void>(() => {}),
  })
  t.mock.timers.tick(15_000)
  await assert.rejects(closing, /timed out during quit cleanup/)
  assert.equal(child.signalCode, 'SIGKILL')
})

test('Core distinguishes pending and accepted turns before output and closes its child by EOF', async t => {
  const client = new CoreClient(process.execPath, ['-e', `
    const input = require('node:readline').createInterface({ input: process.stdin })
    const send = value => process.stdout.write(JSON.stringify(value) + '\\n')
    input.on('line', line => {
      const {id, method, params} = JSON.parse(line)
      if (params.task_id === 'quick') send({method: 'chat.done', params})
      if (params.task_id === 'bad') send({id, error: {code: -1, message: 'invalid'}})
      else send({id, result: { assistant_message_id: 'reply' }})
    })
  `])
  t.after(() => client.kill())
  const active: string[] = []
  client.on('turn-accepted', (task: string) => {
    assert.equal(client.startingTurn, false)
    active.push(task)
  })
  const send = client.request('chat.send', { task_id: 'first' })
  assert.ok(client.startingTurn)
  await send
  assert.equal(client.startingTurn, false)
  await client.request('chat.edit', { task_id: 'edit' })
  await client.request('chat.retry', { task_id: 'retry' })
  await client.request('chat.steer', { task_id: 'guidance' })
  await client.request('chat.send', { task_id: 'quick' })
  await client.request('chat.send', { task_id: 'replay', handoff: { last_message_id: 'reply' } })
  await assert.rejects(client.request('chat.send', { task_id: 'bad' }), /invalid/)
  assert.deepEqual(active, ['first', 'edit', 'retry'])
  assert.equal(client.startingTurn, false)
  const exit = new Promise(resolve => client.once('exit', resolve))
  const close = client.close()
  await assert.rejects(client.request('chat.send', { task_id: 'late' }), /not running/)
  await close
  assert.equal(await exit, 0)
})

test('approval delivery waits for the Core receipt and surfaces closed requests', async t => {
  const client = new CoreClient(process.execPath, ['-e', `
    const input = require('node:readline').createInterface({ input: process.stdin })
    input.on('line', line => {
      const { id, method, params } = JSON.parse(line)
      if (method !== 'approval.respond') throw new Error('unexpected RPC')
      const result = params.request_id === 'waiting' ? { ok: true } : { ok: false, reason: 'closed' }
      process.stdout.write(JSON.stringify({ id, result }) + '\\n')
    })
  `])
  t.after(() => client.close())
  assert.deepEqual(await client.respondApproval('permission', 'waiting', { option_id: 'allow' }), { ok: true })
  assert.deepEqual(await client.respondApproval('elicitation', 'closed', { action: 'decline' }), { ok: false, reason: 'closed' })
})

test('a failed write to Core cannot report a delivered local approval', { timeout: 8000 }, async t => {
  const client = new CoreClient(process.execPath, ['-e', `
    require('node:fs').closeSync(0)
    process.stdout.write(JSON.stringify({ method: 'input.closed' }) + '\\n')
    setInterval(() => {}, 1000)
  `])
  t.after(() => client.close())
  await new Promise(resolve => client.once('notification', resolve))
  assert.deepEqual(await client.respondApproval('permission', 'waiting', { option_id: 'allow' }),
    { ok: false, reason: 'unavailable' })
})
