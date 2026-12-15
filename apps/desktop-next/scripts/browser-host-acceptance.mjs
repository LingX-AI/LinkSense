// Exercise the exact browser MCP contract used by both local runtimes.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { BrowserHost } from '../src/main/browser-host.ts'

const cwd = await mkdtemp(join(tmpdir(), 'linksense-browser-host-'))
const host = new BrowserHost()
const clients = []
const visits = []
const fixture = createServer((req, res) => {
  if (req.url !== '/') { res.writeHead(404).end(); return }
  visits.push(req.headers['user-agent'])
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.end(`<!doctype html><title>Browser Use</title><h1></h1><button>Mark reviewed</button>
  <script>
    function render() { document.querySelector('h1').textContent = localStorage.review || 'Fresh session' }
    document.querySelector('button').onclick = () => { localStorage.review = 'Reviewed'; render() }
    render()
  </script>`)
})
try {
  fixture.listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  await host.start()
  const { LINKSENSE_BROWSER_HOST: origin, LINKSENSE_BROWSER_SECRET: secret } = host.environment()
  const create = async taskId => {
    const res = await fetch(origin + '/session', {
      method: 'POST', headers: { Authorization: 'Bearer ' + secret },
      body: JSON.stringify({ taskId, cwd }), signal: AbortSignal.timeout(5000),
    })
    const { url } = await res.json()
    const client = new Client({ name: 'acceptance', version: '1' })
    clients.push(client)
    await client.connect(new StreamableHTTPClientTransport(new URL(url)))
    assert.ok((await client.listTools()).tools.some(tool => tool.name === 'browser_navigate'))
    return { url, client }
  }
  const call = async (session, name, args = {}) => {
    const result = await session.client.callTool({ name, arguments: args })
    assert.ok(!result.isError, name + ' failed')
    return result.content.map(item => item.text).join('\n')
  }
  const navigate = session => call(session, 'browser_navigate', { url: 'http://127.0.0.1:' + fixture.address().port + '/' })
  assert.equal((await fetch(origin + '/session', { method: 'POST', signal: AbortSignal.timeout(5000) })).status, 403)
  const first = await create('first')
  const second = await create('second')
  assert.notEqual(first.url, second.url)
  assert.equal((await fetch(first.url, { headers: { Origin: 'https://example.com' }, signal: AbortSignal.timeout(5000) })).status, 403)
  assert.equal(visits.length, 0)
  await navigate(first)
  assert.match(visits[0], /Chrome\//)
  assert.doesNotMatch(visits[0], /HeadlessChrome|Electron/, 'Tasks must use a visible native browser')
  const snapshot = await call(first, 'browser_snapshot')
  assert.match(snapshot, /Fresh session/)
  const ref = snapshot.match(/button "Mark reviewed" \[ref=(\w+)\]/)?.[1]
  assert.ok(ref, 'Missing button reference')
  await call(first, 'browser_click', { target: ref })
  assert.match(await call(first, 'browser_snapshot'), /Reviewed/)
  await navigate(second)
  assert.match(await call(second, 'browser_snapshot'), /Fresh session/)
  assert.match(await call(first, 'browser_snapshot'), /Reviewed/)
  // Closing the last Chrome tab and immediately navigating must not reuse
  // the closing Playwright backend or retry the side effect.
  const priorVisits = visits.length
  await call(first, 'browser_tabs', { action: 'close' })
  await navigate(first)
  assert.equal(visits.length, priorVisits + 1)
  assert.match(await call(first, 'browser_snapshot'), /Fresh session/)
  await call(first, 'browser_close')
  await navigate(first)
  assert.match(await call(first, 'browser_snapshot'), /Fresh session/)
  await host.forget('first')
  assert.equal((await fetch(first.url, { signal: AbortSignal.timeout(5000) })).status, 404)
  assert.match(await call(second, 'browser_snapshot'), /Fresh session/)
  console.log('Native Browser Use passed navigation, snapshot, click, storage isolation, close, reopen and task cleanup')
} finally {
  await Promise.allSettled(clients.map(client => client.close()))
  await host.close()
  fixture.closeAllConnections()
  fixture.close()
  await rm(cwd, { recursive: true, force: true, maxRetries: 5 })
}
