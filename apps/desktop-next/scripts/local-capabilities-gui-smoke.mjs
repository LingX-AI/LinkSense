// Exercise the real desktop settings and private Codex host without opening a user profile.
/* global localStorage, window, Response */
import assert from 'node:assert/strict'
import process from 'node:process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { sseResponse } from '../test/responsesFixture.ts'
import console from 'node:console'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fixtureCodex } from './fixture-codex.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron } from 'playwright'

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..')
const directory = await realpath(await mkdtemp(join(tmpdir(), 'linksense-catalog-')))
const home = join(directory, 'user')
const codex = join(home, '.codex')
const shared = join(home, '.agents', 'skills', 'organize-notes')
const dedicated = join(codex, 'skills', 'weekly-report')
const claudeSkills = join(home, '.claude', 'skills')
const capture = process.env.LINKSENSE_CAPABILITY_SCREENSHOTS
const env = {
  ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: codex, CLAUDE_CONFIG_DIR: join(home, '.claude'),
  LINKSENSE_DATA_DIR: join(directory, 'profile'),
  LINKSENSE_CORE_BIN: join(root, 'core/target/release/linksense-core' + (process.platform === 'win32' ? '.exe' : '')),
}
for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'LINKSENSE_AGENT_TRANSPORT', 'LINKSENSE_CODEX_BIN']) {
  delete env[key]
}
env.LINKSENSE_CODEX_BIN = fixtureCodex
const server = createServer((req, res) => {
  req.resume()
  if (req.method !== 'POST' || req.url !== '/v1/responses') return res.writeHead(404).end()
  res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(sseResponse('catalog-ready'))
})
let app
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  await symlink(join(root, 'resources'), join(directory, 'resources'), 'junction')
  for (const dir of [shared, dedicated, claudeSkills, env.LINKSENSE_DATA_DIR]) await mkdir(dir, { recursive: true })
  const notes = '---\nname: organize-notes\ndescription: 将会议记录整理成要点和待办事项。\n---\n# Notes\n'
  await writeFile(join(shared, 'SKILL.md'), notes)
  await writeFile(join(dedicated, 'SKILL.md'), '---\nname: weekly-report\ndescription: 汇总本周项目进度和风险，生成团队周报。\n---\n# Report\n')
  await symlink(shared, join(claudeSkills, 'organize-notes'), 'junction')
  const file = join(codex, 'config.toml')
  const ready = join(directory, 'mcp-ready')
  const args = [join(root, 'test/localMcpFixture.mjs'), 'private-argument']
  const source = '[mcp_servers.notes]\ncommand=' + JSON.stringify(process.execPath) +
    '\nargs=' + JSON.stringify(args) + '\nenv={ FIXTURE_READY=' + JSON.stringify(ready) + ' }\n'
  await writeFile(file, source)
  await writeFile(join(home, '.claude.json'), JSON.stringify({
    mcpServers: { docs: { type: 'http', url: 'https://docs.example.org/private-url' } },
  }))
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: 'linksense-catalog', main: 'index.js' }))
  await writeFile(join(directory, 'index.js'),
    'require("electron").app.setPath("home", process.env.HOME)\nrequire(' + JSON.stringify(join(root, 'out/main/index.js')) + ')')
  app = await _electron.launch({ executablePath: require('electron'), args: [directory], env })
  assert.equal(await app.evaluate(({ app }) => app.getPath('home')), home)
  await app.evaluate(() => {
    const original = globalThis.fetch
    globalThis.fetch = (url, options) => String(url).startsWith('https://api.github.com/')
      ? Promise.resolve(new Response(null, { status: 503 })) : original(url, options)
  })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.name))
  page.setDefaultTimeout(10000)
  await page.locator('.task-welcome').waitFor()
  const view = page.locator('.local-capabilities')
  const panel = view.getByRole('tabpanel')
  const showTab = async tab => { await view.locator('#settings-capability-tab-' + tab).click() }
  const skills = panel
  const servers = panel
  const open = async (locale, width) => {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 825), width)
    await page.evaluate(lang => {
      localStorage.setItem('linksense.language', lang)
      localStorage.setItem('linksense.theme', lang === 'zh-CN' ? 'light' : 'dark')
    }, locale)
    await page.reload()
    await page.locator('.sidebar-settings-trigger').click()
    await page.locator('.settings-category-list').getByRole('button', {
      name: locale === 'zh-CN' ? '设备与权限' : 'Device & permissions', exact: true,
    }).click()
    await view.getByRole('tablist').waitFor()
    assert.equal(await view.getByRole('alert').count(), 0)
    assert.equal(await view.getByRole('tab').count(), 3)
    for (const tab of ['skills', 'mcp']) await view.locator('#settings-capability-tab-' + tab).click()
    await view.locator('#settings-capability-tab-skills').click()
  }
  const screenshot = async name => {
    if (!capture) return
    await mkdir(capture, { recursive: true })
    await page.mouse.move(100, 45)
    await page.locator('section[aria-labelledby="settings-codex-host-heading"]').screenshot({
      path: join(capture, name + '.png'), scale: 'css',
    })
  }
  await open('zh-CN', 1180)
  await showTab('skills')
  const row = (group, name) => group.locator('.settings-row').filter({ hasText: name })
  const sharedRow = row(skills, 'organize-notes')
  const dedicatedRow = row(skills, 'weekly-report')
  const chooseSource = async label => {
    await skills.getByRole('combobox').click()
    await page.getByRole('option', { name: label, exact: true }).click()
  }
  await chooseSource('全局')
  assert.equal(await sharedRow.count(), 1)
  assert.match(await sharedRow.innerText(), /Claude Code/)
  assert.equal(await dedicatedRow.count(), 0)
  await chooseSource('Codex')
  await skills.getByRole('searchbox').fill('weekly')
  const importSkill = dedicatedRow.getByRole('button', { name: '导入 weekly-report' })
  await importSkill.click()
  const toggle = dedicatedRow.getByRole('switch')
  await toggle.waitFor()
  await toggle.click()
  await dedicatedRow.locator('[aria-checked=false]').waitFor()
  await toggle.click()
  await dedicatedRow.locator('[aria-checked=true]').waitFor()
  await skills.getByRole('searchbox').fill('')
  await chooseSource('已关联')
  await showTab('mcp')
  const mcp = row(servers, 'notes')
  const importMcp = mcp.getByRole('button', { name: '导入 notes' })
  await importMcp.click()
  const review = page.getByRole('dialog')
  assert.ok((await review.innerText()).includes(basename(process.execPath)))
  assert.doesNotMatch(await view.innerText(), /private-/)
  await review.getByRole('button', { name: '取消' }).click()
  await importMcp.click()
  await review.getByRole('button', { name: '导入' }).click()
  await mcp.getByRole('button', { name: '取消关联 notes' }).waitFor()
  await mcp.getByRole('switch').click()
  await mcp.locator('[aria-checked=false]').waitFor()
  await mcp.getByRole('switch').click()
  await mcp.locator('[aria-checked=true]').waitFor()
  await showTab('skills')
  assert.equal(await skills.locator('.settings-row').count(), 1)
  await chooseSource('全局')
  await showTab('mcp')
  await chooseSource('全局').catch(async () => { await page.keyboard.press('Escape') })
  await showTab('skills')
  await screenshot('linked')
  await assert.rejects(readFile(ready), { code: 'ENOENT' })
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const id = await page.evaluate(async ({ folder, port }) => {
    await window.linksense.saveModelProviders({ activeId: 'fixture', providers: [{
      id: 'fixture', name: 'Fixture', baseUrl: 'http://127.0.0.1:' + port + '/v1',
      defaultModel: 'fixture', models: [{ id: 'fixture', name: 'Fixture' }],
    }] })
    const project = await window.linksense.request('project.create', { name: 'Test', path: folder })
    const task = await window.linksense.request('task.create', { title: 'Capabilities', project_id: project.id })
    await window.linksense.request('chat.send', { task_id: task.id, agent: 'codex', text: 'Show the linked tools' })
    return task.id
  }, { folder: workspace, port: server.address().port })
  for (let i = 0; i < 100 && !(await readFile(ready, 'utf8').catch(() => '')); i++) await delay(100)
  assert.equal(await readFile(ready, 'utf8'), 'ready')
  await page.waitForFunction(async id => {
    const events = await window.linksense.request('chat.events', { task_id: id })
    return events.some(entry => entry.kind === 'available_commands_update' &&
      entry.data.availableCommands.some(command => command.name === '$weekly-report'))
  }, id)
  assert.equal(await page.evaluate(async id => {
    const events = await window.linksense.request('chat.events', { task_id: id })
    return JSON.stringify(events).includes('private-argument')
  }, id), false)
  console.log('Real local worker advertised the linked skill and requested the linked MCP tool list')
  await open('en-US', 880)
  await showTab('skills')
  await skills.getByRole('searchbox').fill('weekly')
  await dedicatedRow.getByRole('button', { name: 'Unlink weekly-report' }).waitFor()
  assert.equal(await view.evaluate(el => el.scrollWidth <= el.clientWidth), true)
  await screenshot('narrow')
  const changed = source.replace('private-argument', 'changed-argument')
  await writeFile(file, changed)
  await view.getByRole('button', { name: 'Refresh', exact: true }).click()
  await showTab('mcp')
  await servers.locator('[data-state=changed]').waitFor()
  await mcp.getByRole('button', { name: 'Unlink notes' }).click()
  await mcp.getByRole('button', { name: 'Import notes' }).waitFor()
  await showTab('skills')
  await dedicatedRow.getByRole('button', { name: 'Unlink weekly-report' }).click()
  await dedicatedRow.getByRole('button', { name: 'Import weekly-report' }).waitFor()
  assert.equal(await readFile(join(shared, 'SKILL.md'), 'utf8'), notes)
  assert.equal(await readFile(file, 'utf8'), changed)
  assert.deepEqual(errors, [])
  console.log('Passed source filters, deduplication, linking, toggle, confirmation, reload, changed source and unlink')
} finally {
  server.closeAllConnections()
  server.close()
  await app?.close()
  await rm(directory, { recursive: true, force: true, maxRetries: 4 })
}
