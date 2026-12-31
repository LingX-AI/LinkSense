// Exercise the actual packaged app and native worker. Only the model response is a fixture.
import assert from 'node:assert/strict'
import { closeSmokeApp } from './close-smoke-app.mjs'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { AI_HARNESS_VERSIONS } from '@linksense/ai-adapter/versions'
import { supportedLocales } from '@linksense/shared'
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
  ...process.env, LINKSENSE_DATA_DIR: directory, HOME: root, USERPROFILE: root,
  CODEX_HOME: join(root, 'codex'), CLAUDE_CONFIG_DIR: join(root, 'claude'),
}
for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'LINKSENSE_AGENT_TRANSPORT',
  'LINKSENSE_CORE_BIN', 'LINKSENSE_CODEX_BIN', 'LINKSENSE_COMPUTER_BIN', 'LINKSENSE_CLAUDE_BIN']) {
  delete env[key]
}
// Explicit missing overrides also isolate the smoke test from developer and CI PATH entries.
for (const name of ['CODEX', 'CLAUDE', 'PI', 'DSH']) env[`LINKSENSE_${name}_BIN`] = join(root, 'not-installed')

let requests = 0
let browserUrl
let browserAgent = ''
let navigationSent = false
const server = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/browser-check') {
    req.resume()
    browserAgent = req.headers['user-agent'] ?? ''
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end('<title>Browser check</title><h1>Fixture page</h1>')
    return
  }
  if (req.method !== 'POST' || req.url !== '/v1/responses') {
    req.resume()
    res.writeHead(404).end()
    return
  }
  let body = ''
  req.on('data', chunk => { body += chunk })
  req.on('end', () => {
    // The restored task may request a next-step suggestion after a turn. Answer
    // it without counting it as a user turn or consuming the browser navigation.
    if (body.includes('Suggest the single most useful next action')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end(sseResponse('Review the next step'))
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
})

let app
const errors = []
async function launch({ restored = false } = {}) {
  app = await _electron.launch({ executablePath, args: [], env, timeout: 60_000 })
  const page = await app.firstWindow()
  page.on('pageerror', e => errors.push(e.name))
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true)
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory)
  if (restored) {
    // Session recovery restores the last local task instead of showing the welcome state.
    await page.locator('.composer-area .composer-command-input [role="textbox"]').waitFor({ timeout: 30_000 })
    assert.equal(await page.locator('.task-welcome').count(), 0)
  } else {
    await page.locator('.task-welcome').waitFor({ timeout: 30_000 })
  }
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
    if (reply?.status === 'error') {
      throw new Error(`Packaged Codex turn ${turn} failed (navigation sent: ${navigationSent}, page loaded: ${!!browserAgent}, replies: ${requests})`)
    }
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
  await app.evaluate(() => {
    const { existsSync } = process.getBuiltinModule('node:fs')
    const { join } = process.getBuiltinModule('node:path')
    for (const file of ['harness/runtime-worker.mjs', 'harness/node_modules/@ai-sdk/harness/package.json',
      'dsh/node_modules/@deepseek-ai/dsh/lib/bin.js', process.platform === 'win32' ? 'dsh/node.exe' : 'dsh/bin/node']) {
      if (!existsSync(join(process.resourcesPath, file))) throw new Error('Missing runtime resource ' + file)
    }
  })
  const resources = await app.evaluate(() => process.resourcesPath)
  const locales = windows ? join(dirname(executablePath), 'locales')
    : join(resources, '..', 'Frameworks', 'Electron Framework.framework', 'Resources')
  const suffix = windows ? '.pak' : '.lproj'
  const installed = (await readdir(locales)).filter(name => name.endsWith(suffix))
    .map(name => name.slice(0, -suffix.length).replaceAll('_', '-').toLowerCase())
  for (const locale of supportedLocales) {
    const language = locale.toLowerCase()
    assert.ok(installed.includes(language) || installed.includes(language.split('-')[0]), locale)
  }
  // The UI ships in the renderer bundle. No second frontend tree belongs in app.asar.
  const duplicated = await app.evaluate(() => {
    const { existsSync } = process.getBuiltinModule('node:fs')
    const { join } = process.getBuiltinModule('node:path')
    return ['react', 'mermaid', 'd3', 'react-i18next', 'react-markdown', '@openai/codex',
      '@linksense/ai-adapter', '@ai-sdk/harness',
      'playwright', 'playwright-core', '@playwright/mcp',
      '@openai/codex-' + process.platform + '-' + process.arch,
      '@anthropic-ai/claude-agent-sdk-' + process.platform + '-' + process.arch]
      .filter(name => existsSync(join(process.resourcesPath, 'app.asar', 'node_modules', name, 'package.json')))
  })
  assert.deepEqual(duplicated, [])
  await page.evaluate(() => {
    localStorage.setItem('linksense.language', 'zh-CN')
    localStorage.setItem('linksense.workspaceMode', 'code')
  })
  await page.reload()
  await page.locator('.task-welcome').waitFor()
  await page.locator('.task-welcome-actions').getByRole('button', { name: '了解项目', exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: '代码提示词', exact: true }).count(), 0)
  assert.equal(await page.locator('.composer-location .project-picker-trigger').count(), 1)
  if (windows) {
    assert.equal(await page.evaluate(async () =>
      (await document.fonts.load('14px "LinkSense OPPO Sans"', '新建任务')).length > 0), true)
    assert.equal(await app.evaluate(() => process.arch), 'x64')
  }
  for (const width of [800, 1200]) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 680), width)
    await page.locator('.sidebar-titlebar .sidebar-toggle').click()
    await page.locator('.main-titlebar .sidebar-toggle').waitFor()
    assert.equal(await page.locator('.titlebar [role=radiogroup]').count(), 0)
    if (windows) {
      const hasNativeTitleBar = await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0]
        return window.getContentBounds().y > window.getBounds().y
      })
      assert.ok(hasNativeTitleBar, 'The title bar reserves space above the window content')
      assert.equal(await page.evaluate(() => navigator.windowControlsOverlay?.visible ?? false), false)
      const titlebar = page.locator('.main-titlebar')
      assert.equal(await titlebar.evaluate(el => getComputedStyle(el).paddingRight), '14px')
      assert.notEqual(await titlebar.evaluate(el => getComputedStyle(el).getPropertyValue('app-region')), 'drag')
    }
    await page.locator('.main-titlebar .sidebar-toggle').click()
    await page.locator('.sidebar-titlebar .sidebar-toggle').waitFor()
    assert.equal(await page.locator('.titlebar [role=radiogroup]').count(), 0)
  }
  if (windows) console.log('Windows native title bar verified at 800px and 1200px without a window-controls overlay')
  const inventory = tab => tab.evaluate(() => window.linksense.request('agent.list'))
  const empty = await inventory(page)
  assert.equal(empty.length, 5)
  const builtIn = agents => agents.filter(agent => agent.runtime.source === 'builtin' && agent.available)
    .map(agent => agent.id).sort()
  assert.deepEqual(builtIn(empty), ['ai-sdk', 'dsh', 'pi'])
  assert.ok(empty.filter(agent => agent.runtime.source !== 'builtin').every(agent => !agent.available && agent.runtime.source === 'missing'))
  await assert.rejects(page.evaluate(() => window.linksense.request('agent.configure_local_clis', { paths: {} })),
    /INVALID_REQUEST/)
  const input = page.locator('.composer-area .composer-command-input [role="textbox"]')
  await input.fill('Keep this draft')
  assert.ok(await page.locator('.composer-area .send').isDisabled())
  await page.locator('.task-agent-picker > button').click()
  await page.locator('[data-trigger=task-agent-picker] [role^=menuitem]').filter({ hasText: 'Codex' }).click()
  const setup = page.locator('[data-slot="dialog-content"].runtime-setup')
  await setup.waitFor()
  await page.keyboard.press('Escape')
  await setup.waitFor({ state: 'hidden' })
  assert.equal(await input.innerText(), 'Keep this draft')
  assert.equal((await inventory(page)).find(agent => agent.id === 'codex').available, false)
  await page.locator('.sidebar-settings-trigger').click()
  await page.locator('.settings-category-list').getByRole('button', { name: '设备与权限', exact: true }).click()
  const row = page.locator('.provider-row').filter({ hasText: 'Codex' })
  await row.locator('button').click()
  await setup.locator('.settings-primary').click()
  await setup.locator('[data-slot="progress"], progress, [role="progressbar"]').first().waitFor()
  await Promise.race([
    row.getByRole('switch').waitFor({ timeout: 670_000 }),
    setup.getByRole('alert').waitFor({ timeout: 670_000 }).then(async () => {
      throw new Error('Runtime installation: ' + await setup.getByRole('alert').innerText())
    }),
  ])
  const installedAgents = await inventory(page)
  assert.deepEqual(builtIn(installedAgents), ['ai-sdk', 'dsh', 'pi'])
  const active = installedAgents.filter(agent => agent.available && agent.runtime.source !== 'builtin')
  assert.equal(active.length, 1)
  assert.equal(active[0].id, 'codex')
  assert.equal(active[0].runtime.source, 'managed')
  assert.equal(active[0].runtime.version, AI_HARNESS_VERSIONS.runtimes.codex)
  console.log('Clean install, cancellation and private Codex download passed')
  if (windows) {
    const status = await page.evaluate(() => window.linksense.computerStatus())
    assert.equal(status.available, true)
    assert.equal(status.platform, 'win32')
    assert.equal(status.version, '1.4.0')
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
    activeId: 'fixture', providers: [{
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
    window.linksense.onPermissionRequest(({ task_id, agent, details }, respond) => {
      const allow = !used && task_id === id && agent === 'codex' && details?.tool?.server === 'linksense_browser' &&
        details.tool.name === 'browser_navigate' && details.input?.url === url
      if (allow) used = true
      void respond({ option_id: allow ? 'allow' : 'deny' })
    })
  }, { id: task.id, url: browserUrl })
  await send(page, task.id, 1)
  await app.evaluate(({ BrowserWindow }, taskId) => {
    BrowserWindow.getAllWindows()[0].webContents.send('notifications:open-task', taskId)
  }, task.id)
  for (let attempt = 0; attempt < 100 && !browserAgent; attempt++) await delay(50)
  assert.match(browserAgent, /Electron\//, 'Codex must open the fixture in the built-in browser')
  assert.equal(await page.locator('.browser-panel').count(), 0,
    'Codex browser navigation runs in the background until the user opens the panel')
  await page.locator('.browser-toggle').click()
  await page.locator('.browser-panel').waitFor()
  console.log('Downloaded Codex opened the fixture in the built-in browser and completed the first turn')
  await closeSmokeApp(app)
  app = null
  const reopened = await launch({ restored: true })
  assert.equal(await reopened.evaluate(() => window.linksense.sessionRecoveryStatus()
    .then(status => status?.lastActiveTaskId)), task.id)
  assert.equal((await inventory(reopened)).find(item => item.id === 'codex').runtime.source, 'managed')
  await send(reopened, task.id, 2)
  assert.deepEqual(errors, [])
  console.log('Restored the same task after restart and completed the follow-up')
} finally {
  try { await closeSmokeApp(app) } finally {
    server.closeAllConnections()
    server.close()
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 })
  }
}
