import assert from 'node:assert/strict'
import test from 'node:test'
import { closeDraftWindow, createQuitHandler, quitOnWindowClose, quitPrompt } from '../src/main/quit.ts'
import { supportedLocales } from '../src/main/locale.ts'
import { CoreClient } from '../src/main/core-client.ts'

test('Windows close keeps the task window alive through confirmation and allows the final close', async () => {
  const events: string[] = []
  let quitRequested = Promise.resolve()
  const event = { preventDefault: () => events.push('prevent') }
  const guard = quitOnWindowClose(() => { quitRequested = quit({ preventDefault() {} }) })
  const quit = createQuitHandler({
    isActive: () => true,
    confirm: async () => events.length > 1,
    cleanup: () => [() => { guard.allowClose(); guard.onClose(event); events.push('closed') }],
    exit: () => { events.push('exit') },
  })
  guard.onClose(event)
  await quitRequested
  assert.deepEqual(events, ['prevent'])
  guard.onClose(event)
  await quitRequested
  assert.deepEqual(events, ['prevent', 'prevent', 'closed', 'exit'])
})

test('idle quit prevents the native default and completes cleanup before exiting once', async () => {
  const calls: string[] = []
  const quit = createQuitHandler({
    isActive: () => false,
    confirm: () => assert.fail('no pending tasks'),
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
  let exited = 0
  const quit = createQuitHandler({
    isActive: () => true,
    confirm: () => ++asked === 1 ? decision.promise : Promise.resolve(true),
    cleanup: () => [() => { closed++ }],
    exit: () => { exited++ },
  })
  const event = { preventDefault: () => undefined }
  const first = quit(event)
  await quit(event)
  assert.equal(asked, 1)
  decision.resolve(false)
  await first
  assert.deepEqual([closed, exited], [0, 0])
  await quit(event)
  assert.deepEqual([asked, closed, exited], [2, 1, 1])
})

test('a failed confirmation leaves the app running', async () => {
  const quit = createQuitHandler({
    isActive: () => true,
    confirm: async () => { throw new Error() },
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
  client.on('turn-accepted', (task: string) => active.push(task))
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
