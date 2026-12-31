import assert from 'node:assert/strict'
import test from 'node:test'
import { computerPermission, ComputerSession, DeviceAvailability, shrinkScreenshotResult } from '../src/main/computer-mcp.ts'
import { BrowserHost } from '../src/main/browser-host.ts'
import type { InAppBrowserAutomationHost } from '../src/main/in-app-browser-automation.ts'
import type { WebContents } from 'electron'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HarnessDriver } from '../src/main/runtime/harness-driver.ts'

const click = { name: 'desktop_click', arguments: { ref: 'one' } }
const permission = (server: string | undefined, name: string) => ({
  details: { kind: 'tool', tool: { server, name }, input: click.arguments },
})

test('only explicit Codex and Claude desktop requests map to an exact method and input', () => {
  assert.deepEqual(computerPermission(permission('linksense_computer', 'desktop_click')), click)
  assert.deepEqual(computerPermission(permission(undefined, 'mcp__linksense_computer__desktop_click')), click)
  assert.equal(computerPermission(permission('linksense_browser', 'desktop_click')), null)
  assert.equal(computerPermission(permission('other', 'mcp__linksense_computer__desktop_click')), null)
  assert.equal(computerPermission({ details: null }), null)
})

test('oversized Computer Use screenshots are bounded before they can terminate a model request', async () => {
  const large = Buffer.alloc(2_000_000, 7)
  const meta = { command: 'screenshot', data: { format: 'png', width: 3600, height: 2338 }, ok: true }
  const result = {
    content: [
      { type: 'text' as const, text: JSON.stringify(meta) },
      { type: 'image' as const, data: large.toString('base64'), mimeType: 'image/png' },
    ],
    structuredContent: meta,
  }
  let seen: { bytes: number; max: number } | undefined
  const shrunk = await shrinkScreenshotResult(result, async (image, max) => {
    seen = { bytes: image.length, max }
    return { data: Buffer.from('small-jpeg'), mimeType: 'image/jpeg', width: 1600, height: 1039 }
  })
  assert.deepEqual(seen, { bytes: 2_000_000, max: 1600 })
  assert.equal(shrunk.content[1].type, 'image')
  assert.equal((shrunk.content[1] as { data?: string }).data, Buffer.from('small-jpeg').toString('base64'))
  assert.equal((shrunk.content[1] as { mimeType?: string }).mimeType, 'image/jpeg')
  assert.deepEqual(JSON.parse(shrunk.content[0].text), {
    command: 'screenshot', data: { format: 'jpeg', width: 1600, height: 1039 }, ok: true,
  })
  assert.deepEqual(shrunk.structuredContent, {
    command: 'screenshot', data: { format: 'jpeg', width: 1600, height: 1039 }, ok: true,
  })
})

test('normal Computer Use screenshots and errors are left untouched', async () => {
  let calls = 0
  const resize = async () => { calls++; return null }
  const small = {
    content: [
      { type: 'text' as const, text: JSON.stringify({ command: 'screenshot', data: { format: 'png', width: 800, height: 600 } }) },
      { type: 'image' as const, data: Buffer.from('png').toString('base64'), mimeType: 'image/png' },
    ],
    structuredContent: { command: 'screenshot', data: { format: 'png', width: 800, height: 600 } },
  }
  assert.equal(await shrinkScreenshotResult(small, resize), small)
  const failed = { ...small, isError: true }
  assert.equal(await shrinkScreenshotResult(failed, resize), failed)
  assert.equal(calls, 0)
})

test('a Harness approval supplies the exact grant for the active task transport', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-computer-harness-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const device = new DeviceAvailability()
  const session = new ComputerSession(device, fakeDesktop())
  t.after(() => session.close())
  const driver = new HarnessDriver('codex', {
    part: () => {}, event: () => {}, config: () => {},
    request: async (method, payload) => {
      if (method === 'shared-model-provider.resolve') return {
        providerId: 'local', name: 'Local', protocol: 'responses',
        baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'a'.repeat(43),
        defaultModel: 'fixture', models: [{ id: 'fixture', name: 'Fixture' }],
      }
      assert.equal(method, 'permission.request')
      const action = computerPermission(payload)
      assert.ok(action && session.allowOnce(action))
      return { option_id: 'allow' }
    },
  }, { dataDir, mcp: {}, environment: {} }, async (_agent, options, callbacks) => ({
    async stream({ emit }) {
      assert.equal(await callbacks.approve({
        toolCallId: 'desktop-one',
        toolName: 'mcp__linksense_computer__desktop_click',
        input: click.arguments,
      }, options.signal), true)
      assert.equal((await session.call(click)).isError, false)
      assert.equal((await session.call(click)).isError, true)
      emit({ type: 'finish', finishReason: 'stop' })
    },
    async exportCheckpoint() {
      assert.ok(options.nativeHistoryPath)
      await writeFile(options.nativeHistoryPath, 'fixture')
      return { fixture: true }
    },
    async close() {},
  }))
  await driver.open({ cwd: dataDir, taskId: 'fixture', config: { mode: 'full-access' } })
  assert.equal((await driver.prompt([{ type: 'text', text: 'fixture' }])).stopReason, 'end_turn')
  driver.close()
})

test('a layered system lock/suspend barrier clears old approvals and refuses stale requests on wake', async () => {
  const device = new DeviceAvailability()
  const session = new ComputerSession(device, fakeDesktop())
  assert.ok(session.allowOnce(click))
  device.block('lock')
  device.block('suspend')
  assert.equal(device.available, false)
  assert.equal(session.allowOnce(click), false)
  device.unblock('suspend')
  assert.equal(device.available, false)
  assert.equal((await session.call(click)).isError, true)
  device.unblock('lock')
  assert.equal(device.available, true)
  assert.equal((await session.call(click)).isError, true)
  assert.equal((await session.call({ name: 'desktop_screenshot' })).isError, true)
  assert.equal((await session.call({ name: 'desktop_shell' })).isError, true)
  await session.close()
})

test('a real stdio MCP tool needs matching fresh approval once, and access does not cross tasks', async t => {
  const device = new DeviceAvailability()
  const a = new ComputerSession(device, fakeDesktop())
  const b = new ComputerSession(device, fakeDesktop())
  t.after(() => Promise.all([a.close(), b.close()]))
  const tools = await a.list()
  assert.deepEqual(tools.tools.map(tool => tool.name), ['desktop_click', 'desktop_wait'])
  assert.ok(a.allowOnce(click))
  assert.equal((await b.call(click)).isError, true)
  assert.equal((await a.call({ ...click, arguments: { ref: 'two' } })).isError, true)
  assert.equal((await a.call(click)).isError, false)
  assert.equal((await a.call(click)).isError, true)
  assert.ok(a.allowOnce(click))
  device.block('suspend')
  assert.equal((await a.call({ name: 'desktop_status' })).isError, true)
  device.unblock('suspend')
  assert.equal((await a.call(click)).isError, true)
  assert.ok(a.allowOnce(click))
  assert.equal((await a.call(click)).isError, false)
})

test('retracting an undelivered decision removes only its own Computer Use grant', async t => {
  const session = new ComputerSession(new DeviceAvailability(), fakeDesktop())
  t.after(() => session.close())
  const previous = session.allowOnce(click)
  const undelivered = session.allowOnce(click)
  assert.ok(previous && undelivered)
  undelivered()
  assert.equal((await session.call(click)).isError, false)
  assert.equal((await session.call(click)).isError, true)
})

test('an operation interrupted by lock never delivers its late result after unlock', async t => {
  const device = new DeviceAvailability()
  const session = new ComputerSession(device, fakeDesktop())
  t.after(() => session.close())
  await session.list()
  const wait = { name: 'desktop_wait', arguments: {} }
  assert.ok(session.allowOnce(wait))
  const pending = session.call(wait)
  await new Promise<void>(resolve => setImmediate(resolve))
  device.block('lock')
  device.unblock('lock')
  const result = await pending
  assert.equal(result.isError, true)
  assert.doesNotMatch(JSON.stringify(result), /private-frame/)
})

test('loopback MCP isolates task secrets and accepts only a fresh approval after unlock', async t => {
  const host = new BrowserHost(() => null, fakeDesktop)
  await host.start()
  const client = new Client({ name: 'fixture', version: '1' })
  t.after(async () => {
    await client.close()
    await host.close()
  })
  const { LINKSENSE_BROWSER_HOST: origin, LINKSENSE_BROWSER_SECRET: secret } = host.environment()
  const create = (bearer: string) => fetch(`${origin}/session`, {
    method: 'POST', headers: { Authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ taskId: 'task' }),
    signal: AbortSignal.timeout(5_000),
  })
  assert.equal((await create('incorrect')).status, 403)
  const { url, computerUrl } = await (await create(secret)).json()
  assert.equal((await fetch(url.replace('/mcp/', '/computer/'), {
    method: 'POST', signal: AbortSignal.timeout(5_000),
  })).status, 404)
  assert.equal((await fetch(computerUrl, {
    method: 'POST', headers: { origin }, signal: AbortSignal.timeout(5_000),
  })).status, 403)
  await client.connect(new StreamableHTTPClientTransport(new URL(computerUrl)))
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['desktop_click', 'desktop_wait'])
  assert.equal((await client.callTool(click)).isError, true)
  assert.ok(host.computer('task')?.allowOnce(click))
  host.device.block('lock')
  assert.equal((await client.callTool(click)).isError, true)
  host.device.unblock('lock')
  assert.equal((await client.callTool(click)).isError, true)
  assert.ok(host.computer('task')?.allowOnce(click))
  assert.equal((await client.callTool(click)).isError, false)
  assert.equal((await client.callTool(click)).isError, true)
  await host.forget('task')
  assert.equal((await fetch(computerUrl, { method: 'POST', signal: AbortSignal.timeout(5_000) })).status, 404)
})

test('browser host quit waits for a computer child already being closed by task deletion', async t => {
  const closingChild = Promise.withResolvers<void>()
  const finishChild = Promise.withResolvers<void>()
  const closeTransport = StdioClientTransport.prototype.close
  t.mock.method(StdioClientTransport.prototype, 'close', async function(this: StdioClientTransport) {
    closingChild.resolve()
    await finishChild.promise
    await closeTransport.call(this)
  })
  const host = new BrowserHost(() => null, fakeDesktop)
  const client = new Client({ name: 'fixture', version: '1' })
  t.after(async () => {
    finishChild.resolve()
    await client.close()
    await host.close()
  })
  await host.start()
  const { LINKSENSE_BROWSER_HOST: origin, LINKSENSE_BROWSER_SECRET: secret } = host.environment()
  const response = await fetch(origin + '/session', {
    method: 'POST', headers: { Authorization: 'Bearer ' + secret },
    body: JSON.stringify({ taskId: 'forgetting' }), signal: AbortSignal.timeout(5000),
  })
  const { computerUrl } = await response.json()
  await client.connect(new StreamableHTTPClientTransport(new URL(computerUrl)))
  await client.listTools()
  const forgetting = host.forget('forgetting')
  await closingChild.promise
  let closed = false
  const closing = host.close().then(() => { closed = true })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(closed, false, 'host finished before the forgotten task child was closed')
  finishChild.resolve()
  await Promise.all([forgetting, closing])
  assert.equal(closed, true)
})

test('closing a computer session waits for a child already being revoked on quit', async t => {
  const closingChild = Promise.withResolvers<void>()
  const finishChild = Promise.withResolvers<void>()
  const closeTransport = StdioClientTransport.prototype.close
  t.mock.method(StdioClientTransport.prototype, 'close', async function(this: StdioClientTransport) {
    closingChild.resolve()
    await finishChild.promise
    await closeTransport.call(this)
  })
  const device = new DeviceAvailability()
  const computer = new ComputerSession(device, fakeDesktop())
  t.after(async () => { finishChild.resolve(); await computer.close() })
  await computer.list()
  device.block('quit')
  await closingChild.promise
  let closed = false
  const closing = computer.close().then(() => { closed = true })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(closed, false, 'session finished before its child transport closed')
  finishChild.resolve()
  await closing
  assert.equal(closed, true)
})

test('browser tools expose only the built-in browser, validate commands and respect the device barrier', async t => {
  const opened: string[] = []
  let navigatedBack = 0
  let available = false
  const starting = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  let pageScript = ''
  const fakeContents = {
    getURL: () => 'https://example.com/',
    getTitle: () => 'Example',
    isDestroyed: () => false,
    executeJavaScript: async (source: string) => { pageScript = source; return 'Example' },
  } as unknown as WebContents
  const bridge: InAppBrowserAutomationHost = {
    tabs: () => [],
    ensureAttached: () => {},
    panelVisible: () => false,
    activeWebContents: () => fakeContents,
    openInApp: async url => { opened.push(url) },
    navigate: async url => {
      opened.push(url)
      if (url === 'https://example.com/pending') { starting.resolve(); await finish.promise }
    },
    newTab: async url => { if (url) opened.push(url) },
    selectTab: async () => {},
    closeTab: async () => {},
    goBack: async () => { navigatedBack += 1 },
    waitForIdle: async () => {},
  }
  const browserScopes: string[] = []
  const host = new BrowserHost(taskId => {
    browserScopes.push(taskId)
    return available ? bridge : null
  })
  await host.start()
  const client = new Client({ name: 'fixture', version: '1' })
  t.after(async () => {
    finish.resolve()
    await client.close()
    await host.close()
  })
  const { LINKSENSE_BROWSER_HOST: origin, LINKSENSE_BROWSER_SECRET: secret } = host.environment()
  const create = (body: unknown) => fetch(origin + '/session', {
    method: 'POST', headers: { Authorization: 'Bearer ' + secret },
    body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
  })
  assert.equal((await create({ taskId: 'open', cwd: process.cwd() })).status, 400)
  const response = await create({ taskId: 'open' })
  const { url } = await response.json()
  await client.connect(new StreamableHTTPClientTransport(new URL(url)))

  const tools = (await client.listTools()).tools
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'browser_click', 'browser_close', 'browser_evaluate', 'browser_fill_form', 'browser_find', 'browser_hover',
    'browser_navigate', 'browser_navigate_back', 'browser_press_key', 'browser_select_option', 'browser_snapshot',
    'browser_tabs', 'browser_take_screenshot', 'browser_type', 'browser_wait_for', 'open_in_app_browser',
  ])
  assert.match(tools.find(tool => tool.name === 'browser_navigate')?.description ?? '', /built-in browser/i)
  assert.deepEqual(Object.keys(tools.find(tool => tool.name === 'browser_snapshot')?.inputSchema.properties ?? {}).sort(), ['depth', 'target'])
  assert.deepEqual(Object.keys(tools.find(tool => tool.name === 'browser_take_screenshot')?.inputSchema.properties ?? {}).sort(), ['element', 'target', 'type'])
  assert.deepEqual(browserScopes, [])

  const navigation = { name: 'browser_navigate', arguments: { url: 'https://example.com/' } }
  const unavailable = await client.callTool(navigation)
  assert.equal(unavailable.isError, true)
  assert.match(JSON.stringify(unavailable), /Built-in browser is unavailable/)
  available = true
  host.device.block('lock')
  assert.equal((await client.callTool(navigation)).isError, true)
  assert.deepEqual(browserScopes, ['open'])
  host.device.unblock('lock')
  for (const url of ['file:///private.txt', 'javascript:void(0)', 'https://user:password@example.com']) {
    assert.equal((await client.callTool({ name: 'browser_navigate', arguments: { url } })).isError, true)
    assert.equal((await client.callTool({ name: 'browser_tabs', arguments: { action: 'new', url } })).isError, true)
  }
  assert.equal((await client.callTool({ name: 'browser_take_screenshot', arguments: { type: 'webp' } })).isError, true)
  assert.deepEqual(opened, [])

  const open = await client.callTool({ name: 'open_in_app_browser', arguments: { url: 'https://example.com/' } })
  assert.notEqual(open.isError, true)
  assert.deepEqual(opened, ['https://example.com/'])
  assert.equal(browserScopes.at(-1), 'open')

  const navigate = await client.callTool({ name: 'browser_navigate', arguments: { url: 'https://example.com/next' } })
  assert.notEqual(navigate.isError, true)
  assert.deepEqual(opened, ['https://example.com/', 'https://example.com/next'])

  const evaluated = await client.callTool({
    name: 'browser_evaluate',
    arguments: { target: '[data-label="</script> 花生%"]', function: 'element => element.textContent' },
  })
  assert.deepEqual(evaluated.content, [{ type: 'text', text: '"Example"' }])
  assert.doesNotMatch(pageScript, /<\/script>/i)

  const back = await client.callTool({ name: 'browser_navigate_back', arguments: {} })
  assert.notEqual(back.isError, true)
  assert.equal(navigatedBack, 1)

  const invalid = await client.callTool({ name: 'open_in_app_browser', arguments: { url: 'file:///private.txt' } })
  assert.equal(invalid.isError, true)
  assert.deepEqual(opened, ['https://example.com/', 'https://example.com/next'])

  const unsupported = await client.callTool({ name: 'browser_file_upload', arguments: { paths: [] } })
  assert.equal(unsupported.isError, true)

  const pending = client.callTool({ name: 'browser_navigate', arguments: { url: 'https://example.com/pending' } })
  await starting.promise
  host.device.block('lock')
  host.device.unblock('lock')
  finish.resolve()
  assert.equal((await pending).isError, true, 'the device barrier discards an in-flight browser result')
  assert.notEqual((await client.callTool(navigation)).isError, true)
})

/** A local stdio fixture only. Never invoke the real desktop binary in tests. */
function fakeDesktop() {
  return { command: process.execPath, args: ['-e', `
    const lines = require('node:readline').createInterface({ input: process.stdin })
    lines.on('line', line => {
      const { id, method, params } = JSON.parse(line)
      const reply = result => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
      if (method === 'initialize') reply({protocolVersion: params.protocolVersion,
        serverInfo: {name: 'fake-agent-desktop', version: '1'}, capabilities: {tools: {}}})
      if (method === 'tools/list') reply({tools: ['desktop_click', 'desktop_wait', 'desktop_shell']
        .map(name => ({name, inputSchema: {type: 'object'}}))})
      if (method === 'tools/call') {
        const send = () => reply({isError: false, content: [{type: 'text', text: 'private-frame'}]})
        if (params.name === 'desktop_wait') setTimeout(send, 1000)
        else send()
      }
    })
  `] }
}
