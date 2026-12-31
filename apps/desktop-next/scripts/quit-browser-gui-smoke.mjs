// Reproduce a real local turn that is waiting on the built-in browser when Electron is asked to quit.
/* global window */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron } from 'playwright'
import { supportedLocales } from '../src/main/locale.ts'
import { quitPrompt } from '../src/main/quit.ts'
import { sseBrowserNavigation, sseResponse } from '../test/responsesFixture.ts'
import { closeSmokeApp } from './close-smoke-app.mjs'
import { fixtureCodex } from './fixture-codex.mjs'

const require = createRequire(import.meta.url)
const directory = await mkdtemp(join(tmpdir(), 'linksense-quit-browser-'))
const root = join(import.meta.dirname, '..')
const held = Promise.withResolvers()
let origin = ''
let requests = 0
const server = createServer((request, response) => {
  request.resume()
  if (request.method === 'GET' && request.url === '/pending') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.write('<!doctype html><title>Still loading</title>')
    held.resolve(request.headers['user-agent'] ?? '')
    return
  }
  if (request.method === 'POST' && request.url === '/v1/responses') {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    response.end(++requests === 1 ? sseBrowserNavigation(`${origin}/pending`) : sseResponse('Fixture completed'))
    return
  }
  response.writeHead(404).end()
})

let application
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = `http://127.0.0.1:${server.address().port}`
  const env = { ...process.env, HOME: directory, USERPROFILE: directory, LINKSENSE_DATA_DIR: directory, LINKSENSE_CODEX_BIN: fixtureCodex,
    CODEX_HOME: join(directory, 'codex'), CLAUDE_CONFIG_DIR: join(directory, 'claude') }
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'LINKSENSE_CORE_BIN', 'LINKSENSE_AGENT_TRANSPORT']) delete env[key]
  for (const agent of ['CLAUDE', 'PI', 'DSH']) env[`LINKSENSE_${agent}_BIN`] = join(directory, 'missing')
  const installed = process.argv[2]
  application = await _electron.launch({ executablePath: installed || require('electron'), args: installed ? [] : [root], env })
  const page = await application.firstWindow()
  await page.locator('.task-welcome').waitFor()
  const agents = await page.evaluate(() => window.linksense.request('agent.list', { rescan: true }))
  const codex = agents.find(agent => agent.id === 'codex')
  assert.ok(codex?.available, `Fixture Codex is unavailable (${codex?.runtime?.source}, ${codex?.runtime?.version})`)
  await page.evaluate(async origin => window.linksense.saveModelProviders({
    activeId: 'fixture', providers: [{
      id: 'fixture', name: 'Fixture', baseUrl: `${origin}/v1`, defaultModel: 'gpt-5',
      models: [{ id: 'gpt-5', name: 'Fixture model' }],
    }],
  }), origin)
  const task = await page.evaluate(() => window.linksense.request('task.create', { title: 'Quit during Browser Use', project_id: null }))
  await application.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('notifications:open-task', id), task.id)
  await page.evaluate(taskId => {
    window.linksense.onPermissionRequest(({ task_id, details }, respond) => {
      void respond(task_id === taskId && details?.tool?.server === 'linksense_browser'
        ? { option_id: 'allow' } : { option_id: 'deny' })
    })
  }, task.id)
  await page.evaluate(taskId => window.linksense.request('chat.send', {
    task_id: taskId, agent: 'codex', text: 'Open the fixture page and wait for it to load.',
  }), task.id)
  const userAgent = await Promise.race([
    held.promise,
    delay(15_000, undefined, { ref: false }).then(() => assert.fail('The browser navigation did not start')),
  ])
  assert.match(userAgent, /Electron\//)
  const history = () => page.evaluate(taskId => window.linksense.request('chat.history', { task_id: taskId }), task.id)
  assert.equal((await history()).at(-1)?.status, 'streaming')

  // The native confirmation must still permit the user to cancel an active quit.
  const prompted = await application.evaluate(async ({ app, dialog }, prompts) => {
    let prompted = false
    const show = dialog.showMessageBox.bind(dialog)
    dialog.showMessageBox = (...args) => {
      const options = args.at(-1)
      if (!prompts.some(prompt => options?.message === prompt.message && options.buttons?.[0] === prompt.cancel)) return show(...args)
      prompted = true
      return Promise.resolve({ response: 0, checkboxChecked: false })
    }
    try {
      app.quit()
      await new Promise(resolve => setImmediate(resolve))
      return prompted
    } finally {
      dialog.showMessageBox = show
    }
  }, supportedLocales.map(quitPrompt))
  assert.equal(prompted, true, 'An active local turn must ask for quit confirmation')
  assert.equal((await history()).at(-1)?.status, 'streaming')
  assert.equal(requests, 1)
  await closeSmokeApp(application)
  application = undefined
  console.log('Passed native quit confirmation cancel and consent while a local task was loading an Electron browser page')
} finally {
  try { await closeSmokeApp(application) } finally {
    server.closeAllConnections()
    server.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
  }
}
