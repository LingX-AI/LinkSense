// Exercise the actual packaged app and native worker. Only the model response is a fixture.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron } from 'playwright'
import { sseBrowserNavigation, sseResponse } from '../test/responsesFixture.ts'

assert.ok(process.argv[2], 'Pass the installed LinkSense executable')
const executablePath = resolve(process.argv[2])
const windows = process.platform === 'win32'
const root = await mkdtemp(join(tmpdir(), 'linksense-installed-'))
const directory = join(root, 'Profile')
const projectPath = join(root, 'Project 测试')
const env = {
  ...process.env, LINKSENSE_DATA_DIR: directory,
  CODEX_HOME: join(root, 'codex'), CLAUDE_CONFIG_DIR: join(root, 'claude'),
}
for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'LINKSENSE_AGENT_TRANSPORT',
  'LINKSENSE_CORE_BIN', 'LINKSENSE_CODEX_BIN', 'LINKSENSE_COMPUTER_BIN', 'LINKSENSE_CLAUDE_BIN']) {
  delete env[key]
}

let requests = 0
let browserUrl
let browserAgent = ''
let navigationSent = false
const server = createServer((req, res) => {
  req.resume()
  if (req.method === 'GET' && req.url === '/browser-check') {
    browserAgent = req.headers['user-agent'] ?? ''
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end('<title>Browser check</title><h1>Fixture page</h1>')
    return
  }
  if (req.method !== 'POST' || req.url !== '/v1/responses') {
    res.writeHead(404).end()
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  if (!navigationSent) {
    navigationSent = true
    res.end(sseBrowserNavigation(browserUrl))
    return
  }
  res.end(sseResponse('installed-reply-' + ++requests))
})

let app
const errors = []
async function launch() {
  app = await _electron.launch({ executablePath, args: [], env, timeout: 60_000 })
  const page = await app.firstWindow()
  page.on('pageerror', e => errors.push(e.name))
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true)
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory)
  await page.locator('.task-welcome').waitFor({ timeout: 30_000 })
  return page
}

async function send(page, taskId, turn) {
  await page.evaluate(({ taskId, turn }) => window.linksense.request('chat.send', {
    task_id: taskId, agent: 'codex', text: turn === 1 ? 'Open the fixture in the task browser.' : 'Reply without tools.',
  }), { taskId, turn })
  const deadline = performance.now() + 75_000
  while (performance.now() < deadline) {
    const history = await page.evaluate(id => window.linksense.request('chat.history', { task_id: id }), taskId)
    const reply = history.at(-1)
    if (reply?.status === 'error') throw new Error('Packaged Codex turn failed')
    if (history.length === 2 * turn && reply?.status === 'done') {
      assert.ok(reply.parts.some(part => part.type === 'text' && part.text === 'installed-reply-' + turn))
      assert.equal(requests, turn)
      return
    }
    await delay(300)
  }
  throw new Error('Packaged Codex turn timed out')
}

try {
  await mkdir(directory)
  await mkdir(projectPath)
  await writeFile(join(projectPath, '报告 1.md'), 'preview-ok')
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const page = await launch()
  console.log('Packaged window opened with an isolated profile')
  await page.evaluate(() => localStorage.setItem('linksense.language', 'zh-CN'))
  await page.reload()
  await page.locator('.task-welcome').waitFor()
  if (windows) {
    assert.equal(await page.evaluate(async () =>
      (await document.fonts.load('14px "LinkSense OPPO Sans"', '新建任务')).length > 0), true)
    assert.equal(await app.evaluate(() => process.arch), 'x64')
  }
  for (const width of [800, 1200]) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 680), width)
    await page.locator('.sidebar-titlebar button').click()
    await page.locator('.main-titlebar > button').waitFor()
    if (windows) {
      const metrics = await page.locator('.main-titlebar').evaluate(el => {
        const rect = navigator.windowControlsOverlay.getTitlebarAreaRect()
        return { width: rect.width, innerWidth, right: el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight) }
      })
      assert.ok(metrics.width > 0 && metrics.width < metrics.innerWidth && metrics.right <= metrics.width, JSON.stringify(metrics))
    }
    await page.locator('.main-titlebar > button').click()
    await page.locator('.sidebar-titlebar button').waitFor()
  }
  if (windows) {
    const status = await page.evaluate(() => window.linksense.computerStatus())
    assert.equal(status.available, true)
    assert.equal(status.platform, 'win32')
    assert.equal(status.version, '1.4.0')
    await page.locator('.sidebar-settings-trigger').click()
    await page.locator('.settings-category-list').getByRole('button', { name: '设备与权限', exact: true }).click()
    await page.locator('.computer-permissions [data-permission=accessibility]').waitFor()
    const versionRow = page.locator('.computer-version')
    await versionRow.getByText(status.version, { exact: true }).waitFor()
    assert.equal((await versionRow.innerText()).trim(), status.version)
    assert.equal(await versionRow.getByRole('button', { name: '刷新本机版本和权限' }).count(), 1)
    assert.equal(await page.locator('.computer-guide-action').count(), 0)
    const sandbox = page.locator('.windows-sandbox[aria-busy=false]')
    await sandbox.waitFor()
    const readiness = await sandbox.getAttribute('data-status')
    assert.ok(['ready', 'notConfigured', 'updateRequired'].includes(readiness), 'Native sandbox readiness unavailable')
    console.log('Codex Windows sandbox status:', readiness)
  }
  console.log('Checked title bar, sidebar and device-specific presentation')
  const port = server.address().port
  browserUrl = 'http://127.0.0.1:' + port + '/browser-check'
  await page.evaluate(port => window.linksense.saveModelProviders({
    activeId: 'fixture', followServerModel: false, providers: [{
      id: 'fixture', name: 'Fixture', baseUrl: 'http://127.0.0.1:' + port + '/v1',
      defaultModel: 'gpt-5', models: [{ id: 'gpt-5', name: 'Fixture model' }],
    }],
  }), port)
  const task = await page.evaluate(async path => {
    const project = await window.linksense.request('project.create', { name: 'Test', path })
    return window.linksense.request('task.create', { title: 'Installed task', project_id: project.id })
  }, projectPath)
  const preview = await page.evaluate(id =>
    window.linksense.inspectProjectFile(id, { path: '报告 1.md' }), task.id)
  assert.equal(preview.content, 'preview-ok')
  console.log('Core opened a Unicode workspace and returned a file preview')
  assert.deepEqual(await page.evaluate(() => Object.keys(window.linksense).filter(key => /^(on)?browser/i.test(key))), [])
  // Only authorize this task's single navigation to the loopback fixture.
  await page.evaluate(({ id, url }) => {
    let used = false
    window.linksense.onPermissionRequest(async ({ task_id, agent, details }) => {
      const allow = !used && task_id === id && agent === 'codex' && details?.tool?.server === 'linksense_browser' &&
        details.tool.name === 'browser_navigate' && details.input?.url === url
      if (allow) used = true
      return { option_id: allow ? 'allow' : 'deny' }
    })
  }, { id: task.id, url: browserUrl })
  await send(page, task.id, 1)
  assert.ok(browserAgent.includes('Chrome/'), 'Codex must navigate in native Chrome or Edge')
  assert.doesNotMatch(browserAgent, /HeadlessChrome|Electron/)
  assert.equal(await page.locator('.browser-panel').count(), 0)
  console.log('Bundled Codex opened the fixture in a native browser and completed the first turn')
  await app.close()
  app = null
  const reopened = await launch()
  await send(reopened, task.id, 2)
  assert.deepEqual(errors, [])
  console.log('Restored the same task after restart and completed the follow-up')
} finally {
  if (app) {
    const timeout = setTimeout(() => app.process().kill('SIGKILL'), 10_000)
    try { await app.close() } finally { clearTimeout(timeout) }
  }
  server.closeAllConnections()
  server.close()
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 })
}
