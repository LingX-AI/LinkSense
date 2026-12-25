// Exercise the real Codex -> BrowserHost -> built-in browser automation loop without Chrome.
/* global document, localStorage, window */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron } from 'playwright'
import { closeSmokeApp } from './close-smoke-app.mjs'
import { fixtureCodex } from './fixture-codex.mjs'

const require = createRequire(import.meta.url)
const root = join(import.meta.dirname, '..')
const directory = await mkdtemp(join(tmpdir(), 'linksense-browser-automation-'))
let base = ''
let userAgent = ''
let submitted = ''
let responses = 0

function encodeEvents(events) {
  return events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`).join('')
}

function responseText(text) {
  const item = {
    type: 'message', id: 'message-1', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
  return encodeEvents([
    ['response.created', { response: { id: 'resp-text', status: 'in_progress' } }],
    ['response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } }],
    ['response.output_text.delta', { output_index: 0, content_index: 0, item_id: 'message-1', delta: text }],
    ['response.output_item.done', { output_index: 0, item }],
    ['response.completed', { response: { id: 'resp-text', status: 'completed', output: [item] } }],
  ])
}

function responseTool(step, name, args) {
  const item = {
    type: 'function_call', id: `item-${step}`, call_id: `call-${step}`, status: 'completed',
    name: 'mcp_linksense_browser__' + name, arguments: JSON.stringify(args),
  }
  return encodeEvents([
    ['response.created', { response: { id: `resp-${step}`, status: 'in_progress' } }],
    ['response.output_item.added', { output_index: 0, item }],
    ['response.output_item.done', { output_index: 0, item }],
    ['response.completed', { response: { id: `resp-${step}`, status: 'completed', output: [item] } }],
  ])
}

const server = createServer((request, response) => {
  request.resume()
  if (request.method === 'GET' && request.url === '/') {
    userAgent = request.headers['user-agent'] ?? ''
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end(`<!doctype html><title>Search home</title>
      <form method="get" action="/search">
        <input id="q" name="q" placeholder="搜索" />
        <button type="submit">搜索</button>
      </form>`)
    return
  }
  if (request.method === 'GET' && request.url.startsWith('/search')) {
    submitted = new URL(request.url, base).searchParams.get('q') ?? ''
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end(`<!doctype html><title>Search results</title>
      <a id="result-link" href="/result">Open result</a>
      <p id="snippet">花生十三415 的搜索结果摘要</p>`)
    return
  }
  if (request.method === 'GET' && request.url === '/result') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end('<!doctype html><title>Result</title><p>花生十三415 result page</p><span data-label="&lt;/script&gt; 花生%">matched</span>')
    return
  }
  if (request.method !== 'POST' || request.url !== '/v1/responses') {
    response.writeHead(404).end()
    return
  }
  responses += 1
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const step = responses
  if (step === 1) response.end(responseTool(1, 'open_in_app_browser', { url: `${base}/` }))
  else if (step === 2) response.end(responseTool(2, 'browser_find', { regex: 'textbox|search|搜索' }))
  else if (step === 3) response.end(responseTool(3, 'browser_type', { target: 'e1', text: '花生十三415', submit: true }))
  else if (step === 4) response.end(responseTool(4, 'browser_snapshot', {}))
  else if (step === 5) response.end(responseTool(5, 'browser_click', { target: 'e1' }))
  else if (step === 6) response.end(responseTool(6, 'browser_evaluate', {
    target: '[data-label="</script> 花生%"]', function: 'element => element.textContent',
  }))
  else response.end(responseText('automation-complete'))
})

let app
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  base = `http://127.0.0.1:${port}`
  const env = { ...process.env, LINKSENSE_DATA_DIR: directory, LINKSENSE_CODEX_BIN: fixtureCodex,
    CODEX_HOME: join(directory, 'codex'), CLAUDE_CONFIG_DIR: join(directory, 'claude') }
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'LINKSENSE_CORE_BIN', 'LINKSENSE_AGENT_TRANSPORT']) delete env[key]
  for (const provider of ['CLAUDE', 'PI', 'DSH']) env[`LINKSENSE_${provider}_BIN`] = join(directory, 'missing')
  app = await _electron.launch({ executablePath: require('electron'), args: [root], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.locator('.task-welcome').waitFor()
  const agents = await page.evaluate(() => window.linksense.request('agent.list', { rescan: true }))
  assert.ok(agents.find(agent => agent.id === 'codex')?.available, 'Fixture Codex is unavailable')
  await page.evaluate(async port => {
    localStorage.setItem('linksense.language', 'en-US')
    await window.linksense.saveModelProviders({
      activeId: 'fixture', providers: [{
        id: 'fixture', name: 'Fixture', baseUrl: `http://127.0.0.1:${port}/v1`,
        defaultModel: 'gpt-5', models: [{ id: 'gpt-5', name: 'Fixture model' }],
      }],
    })
  }, port)
  const task = await page.evaluate(async () =>
    window.linksense.request('task.create', { title: 'Built-in browser automation', project_id: null }))
  await app.evaluate(({ BrowserWindow }, taskId) => {
    BrowserWindow.getAllWindows()[0].webContents.send('notifications:open-task', taskId)
  }, task.id)
  await delay(300)
  await page.evaluate(taskId => {
    window.linksense.onPermissionRequest(({ task_id, details }, respond) => {
      void respond(task_id === taskId && details?.tool?.server === 'linksense_browser'
        ? { option_id: 'allow' }
        : { option_id: 'deny' })
    })
  }, task.id)
  await page.evaluate(({ taskId }) => window.linksense.request('chat.send', {
    task_id: taskId, agent: 'codex', text: 'Search for 花生十三415 using the built-in browser',
  }), { taskId: task.id })
  let history
  const deadline = performance.now() + 90_000
  while (performance.now() < deadline) {
    history = await page.evaluate(id => window.linksense.request('chat.history', { task_id: id }), task.id)
    const last = history.at(-1)
    if (last?.status === 'error') throw new Error('Codex turn failed')
    if (history.length >= 2 && last?.status === 'done' && JSON.stringify(last.parts).includes('automation-complete')) break
    await delay(300)
  }
  assert.ok(history && JSON.stringify(history.at(-1)?.parts).includes('automation-complete'), 'Codex turn did not complete')
  const calls = history.flatMap(row => row.parts ?? []).filter(part => part.type === 'tool_call')
  assert.deepEqual(calls.map(part => part.title), [
    'open_in_app_browser', 'browser_find', 'browser_type', 'browser_snapshot', 'browser_click', 'browser_evaluate',
  ].map(name => 'mcp__linksense_browser__' + name))
  for (const call of calls) assert.equal(call.status, 'completed', `${call.title} failed`)
  assert.match(calls.at(-1).output, /matched/)
  assert.equal(await page.locator('.workbench-panel .browser-panel').count(), 0,
    'Agent browser automation stays in the background while the browser panel is collapsed')
  const finalPage = await app.evaluate(async ({ BrowserWindow }) => {
    const parent = BrowserWindow.getAllWindows()[0]
    const view = parent.contentView.children.find(child => child.webContents && child.webContents !== parent.webContents)
    return view ? view.webContents.executeJavaScript('({ url: location.href, body: document.body.innerText })') : null
  })
  assert.ok(finalPage, 'Built-in browser view was not attached')
  assert.match(userAgent, /Electron\//, 'Expected the built-in Chromium view to load the page')
  assert.equal(submitted, '花生十三415')
  assert.match(finalPage.url, /\/result$/)
  assert.match(finalPage.body, /花生十三415 result page/)
  await page.locator('.browser-toggle').click()
  const browser = page.locator('.workbench-panel .browser-panel')
  await browser.waitFor()
  await browser.getByRole('tab', { name: 'Result', exact: true, selected: true }).waitFor()
  await page.locator('.workbench-panel .workbench-tab-close').first().click()
  await browser.waitFor({ state: 'detached' })
  await page.locator('.browser-toggle').click()
  await browser.waitFor()
  await browser.getByRole('tab', { name: 'Result', exact: true, selected: true }).waitFor()
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1)
  assert.deepEqual(errors, [])
  console.log('Passed background built-in Browser Use automation, user reveal/collapse, and reopen without launching host Chrome')
} finally {
  try { await closeSmokeApp(app) } finally {
    server.closeAllConnections()
    server.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
  }
}
