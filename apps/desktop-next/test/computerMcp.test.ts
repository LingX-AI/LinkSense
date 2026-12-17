import assert from 'node:assert/strict'
import test from 'node:test'
import { computerPermission, ComputerSession, DeviceAvailability } from '../src/main/computer-mcp.ts'
import { BrowserHost } from '../src/main/browser-host.ts'
import type { InAppBrowserAutomationHost } from '../src/main/in-app-browser-automation.ts'
import type { WebContents } from 'electron'
import { chromium } from 'playwright'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CodexDriver } from '../src/main/runtime/codex.ts'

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

test('native Codex elicitation supplies the exact grant for the task transport', async t => {
  const device = new DeviceAvailability()
  const session = new ComputerSession(device, fakeDesktop())
  t.after(() => session.close())
  const driver = new CodexDriver({
    part: () => {}, event: () => {}, config: () => {},
    request: async (method, payload) => {
      assert.equal(method, 'permission.request')
      const action = computerPermission(payload)
      assert.ok(action && session.allowOnce(action))
      return { option_id: 'allow' }
    },
  })
  await driver['request']({
    id: 'permission', method: 'mcpServer/elicitation/request',
    params: {
      serverName: 'linksense_computer',
      _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: click.name, tool_params: click.arguments },
    },
  })
  assert.equal((await session.call(click)).isError, false)
  assert.equal((await session.call(click)).isError, true)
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
  const host = new BrowserHost(fakeDesktop)
  await host.start()
  const client = new Client({ name: 'fixture', version: '1' })
  t.after(async () => {
    await client.close()
    await host.close()
  })
  const { LINKSENSE_BROWSER_HOST: origin, LINKSENSE_BROWSER_SECRET: secret } = host.environment()
  const create = (bearer: string) => fetch(`${origin}/session`, {
    method: 'POST', headers: { Authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ taskId: 'task', cwd: process.cwd() }),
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

test('listing Browser Use tools stays lazy and blocked or unsafe calls never start a native browser', async t => {
  const launch = t.mock.method(chromium, 'launch', async () => { throw new Error('fixture does not open a window') })
  let displayReads = 0
  const host = new BrowserHost(undefined, () => {
    displayReads++
    return { x: -1024, y: 24, width: 1024, height: 600 }
  })
  await host.start()
  const client = new Client({ name: 'fixture', version: '1' })
  t.after(async () => {
    await client.close()
    await host.close()
  })
  const { LINKSENSE_BROWSER_HOST: origin, LINKSENSE_BROWSER_SECRET: secret } = host.environment()
  const response = await fetch(origin + '/session', {
    method: 'POST', headers: { Authorization: 'Bearer ' + secret },
    body: JSON.stringify({ taskId: 'browser', cwd: process.cwd() }),
    signal: AbortSignal.timeout(5000),
  })
  const { url } = await response.json()
  await client.connect(new StreamableHTTPClientTransport(new URL(url)))
  assert.ok((await client.listTools()).tools.some(tool => tool.name === 'browser_navigate'))
  assert.equal(launch.mock.callCount(), 0)
  host.device.block('lock')
  assert.equal((await client.callTool({ name: 'browser_snapshot', arguments: {} })).isError, true)
  host.device.unblock('lock')
  for (const url of ['file:///private.txt', 'javascript:void(0)', 'https://user:password@example.com']) {
    assert.equal((await client.callTool({ name: 'browser_navigate', arguments: { url } })).isError, true)
    assert.equal((await client.callTool({ name: 'browser_tabs', arguments: { action: 'new', url } })).isError, true)
  }
  assert.equal(launch.mock.callCount(), 0)
  assert.equal(displayReads, 0)

  await client.callTool({ name: 'browser_snapshot', arguments: {} })
  assert.equal(displayReads, 1)
  assert.equal(launch.mock.callCount(), 1)
  const [options] = launch.mock.calls[0].arguments
  assert.deepEqual(options?.args, ['--window-size=912,513', '--window-position=-968,67'])
  assert.equal(options?.headless, false)
})

test('browser tools use the built-in browser instead of starting a native Browser Use window', async t => {
  const launch = t.mock.method(chromium, 'launch', async () => { throw new Error('fixture does not open a window') })
  const opened: string[] = []
  let navigatedBack = 0
  const fakeContents = {
    getURL: () => 'https://example.com/',
    getTitle: () => 'Example',
    isDestroyed: () => false,
    executeJavaScript: async () => 'Example',
  } as unknown as WebContents
  const bridge: InAppBrowserAutomationHost = {
    tabs: () => [],
    ensureVisible: () => {},
    activeWebContents: () => fakeContents,
    openInApp: async url => { opened.push(url) },
    navigate: async url => { opened.push(url) },
    newTab: async url => { if (url) opened.push(url) },
    selectTab: async () => {},
    closeTab: async () => {},
    goBack: async () => { navigatedBack += 1 },
    waitForIdle: async () => {},
  }
  const browserScopes: string[] = []
  const host = new BrowserHost(undefined, undefined, taskId => {
    browserScopes.push(taskId)
    return bridge
  })
  await host.start()
  const client = new Client({ name: 'fixture', version: '1' })
  t.after(async () => {
    await client.close()
    await host.close()
  })
  const { LINKSENSE_BROWSER_HOST: origin, LINKSENSE_BROWSER_SECRET: secret } = host.environment()
  const response = await fetch(origin + '/session', {
    method: 'POST', headers: { Authorization: 'Bearer ' + secret },
    body: JSON.stringify({ taskId: 'open', cwd: process.cwd() }),
    signal: AbortSignal.timeout(5000),
  })
  const { url } = await response.json()
  await client.connect(new StreamableHTTPClientTransport(new URL(url)))

  const tools = (await client.listTools()).tools
  assert.ok(tools.some(tool => tool.name === 'open_in_app_browser'))
  assert.ok(tools.some(tool => tool.name === 'browser_find'))
  assert.equal(tools.some(tool => tool.name === 'browser_file_upload'), false)
  assert.match(tools.find(tool => tool.name === 'browser_navigate')?.description ?? '', /built-in browser/i)

  const open = await client.callTool({ name: 'open_in_app_browser', arguments: { url: 'https://example.com/' } })
  assert.notEqual(open.isError, true)
  assert.deepEqual(opened, ['https://example.com/'])
  assert.equal(browserScopes.at(-1), 'open')

  const navigate = await client.callTool({ name: 'browser_navigate', arguments: { url: 'https://example.com/next' } })
  assert.notEqual(navigate.isError, true)
  assert.deepEqual(opened, ['https://example.com/', 'https://example.com/next'])
  assert.equal(launch.mock.callCount(), 0)

  const back = await client.callTool({ name: 'browser_navigate_back', arguments: {} })
  assert.notEqual(back.isError, true)
  assert.equal(navigatedBack, 1)

  const invalid = await client.callTool({ name: 'open_in_app_browser', arguments: { url: 'file:///private.txt' } })
  assert.equal(invalid.isError, true)
  assert.deepEqual(opened, ['https://example.com/', 'https://example.com/next'])

  const unsupported = await client.callTool({ name: 'browser_file_upload', arguments: { paths: [] } })
  assert.equal(unsupported.isError, true)
  assert.equal(launch.mock.callCount(), 0)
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
