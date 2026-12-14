import assert from 'node:assert/strict'
import test from 'node:test'
import { computerPermission, ComputerSession, DeviceAvailability } from '../src/main/computer-mcp.ts'
import { BrowserHost } from '../src/main/browser-host.ts'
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

test('loopback MCP isolates task secrets, stops watching on lock and accepts only a fresh approval', async t => {
  const host = new BrowserHost(() => {}, () => assert.fail('unexpected browser frame'), fakeDesktop)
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
  await host.command('task', { type: 'watch', pageId: 'no-read-while-locked' })
  assert.equal((await client.callTool(click)).isError, true)
  host.device.unblock('lock')
  assert.equal((await client.callTool(click)).isError, true)
  assert.ok(host.computer('task')?.allowOnce(click))
  assert.equal((await client.callTool(click)).isError, false)
  assert.equal((await client.callTool(click)).isError, true)
  await host.forget('task')
  assert.equal((await fetch(computerUrl, { method: 'POST', signal: AbortSignal.timeout(5_000) })).status, 404)
})

test('a capture racing lock is dropped and slow CDP detach cannot break a new watch after unlock', async t => {
  const frames: string[] = []
  const host = new BrowserHost(() => {}, frame => frames.push(frame.data))
  await host.start()
  t.after(() => host.close())
  const task = host.ensure('task', process.cwd())
  let captures = 0
  const detach = Promise.withResolvers<void>()
  const captured = Promise.withResolvers<{ data: string }>()
  const ready = Promise.withResolvers<void>()
  const page = {
    url: () => 'about:blank', isClosed: () => false, setViewportSize: async () => {},
    context: () => ({
      newCDPSession: async () => ({
        on: () => {},
        send: async (method: string) => {
          if (method !== 'Page.captureScreenshot') return {}
          if (++captures > 1) return { data: 'fresh' }
          ready.resolve()
          return captured.promise
        },
        detach: () => detach.promise,
      }),
    }),
  }
  task.pages.set('tab', { page, title: 'Fixture' })
  const watch = () => host.command('task', { type: 'watch', pageId: 'tab' })
  const first = watch()
  await ready.promise
  host.device.block('lock')
  captured.resolve({ data: 'stale-frame' })
  await first
  assert.deepEqual(frames, [])
  host.device.unblock('lock')
  const next = watch()
  detach.resolve()
  await next
  assert.deepEqual(frames, ['fresh'])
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
