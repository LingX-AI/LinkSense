// Real Electron, renderer, IPC and local Core. The two native executables are fixtures.
// No System Settings URL is opened and no task is sent to a provider.
/* global window, document, localStorage */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import process from 'node:process'
import console from 'node:console'

if (process.platform !== 'darwin') process.exit(0)
const require = createRequire(import.meta.url)
const { _electron } = require('playwright')
const root = resolve(import.meta.dirname, '..')
const directory = await mkdtemp(join(tmpdir(), 'linksense-permission-gui-'))
const guidePath = join(directory, 'resources', 'permission-guide', 'bin')
const state = join(directory, 'state.json')
const log = join(directory, 'events')
const events = () => readFile(log, 'utf8')
async function waitForEvent(line, count = 1) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if ((await events()).split('\n').filter(value => value === line).length >= count) return
    await delay(50)
  }
  assert.fail('Missing ' + line + ' in ' + await events())
}
const capture = process.env.LINKSENSE_PERMISSION_SCREENSHOTS
const env = {
  ...process.env,
  LINKSENSE_DATA_DIR: directory,
  LINKSENSE_CORE_BIN: join(root, 'core/target/release/linksense-core'),
  LINKSENSE_COMPUTER_BIN: join(directory, 'fixture-computer'),
}
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
delete env.LINKSENSE_AGENT_TRANSPORT
async function permissions(accessibility = 'missing', screen = 'missing', version = '1.4.0') {
  await writeFile(state + '.tmp', JSON.stringify({
    ok: true, data: { version, permissions: {
      accessibility: { state: accessibility }, screen_recording: { state: screen }, automation: { state: 'missing' },
    } },
  }))
  await rename(state + '.tmp', state)
}

let app
try {
  await mkdir(guidePath, { recursive: true })
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: 'linksense-guide-test', main: 'index.js' }))
  await writeFile(join(directory, 'index.js'), 'require(' + JSON.stringify(join(root, 'out/main/index.js')) + ')')
  await writeFile(log, '')
  await writeFile(env.LINKSENSE_COMPUTER_BIN, `#!/bin/sh
echo "$*" >> "$LINKSENSE_DATA_DIR/events"
[ "$*" = "status" ] || exit 64
cat "$LINKSENSE_DATA_DIR/state.json"
`, { mode: 0o700 })
  const helper = join(guidePath, 'linksense-permission-guide')
  await writeFile(helper, `#!/bin/sh
[ "$#" -eq 3 ] && [ -d "$3/Contents/MacOS" ] || exit 64
echo "open $1 $2" >> "$LINKSENSE_DATA_DIR/events"
echo ready
read -r unused
echo "close $1" >> "$LINKSENSE_DATA_DIR/events"
exit 0
`, { mode: 0o700 })
  await permissions()
  app = await _electron.launch({ executablePath: require('electron'), args: [directory], env })
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory)
  assert.equal(await app.evaluate(({ app }) => app.getAppPath()), directory)
  await app.evaluate(() => {
    const original = globalThis.fetch
    globalThis.runtimeRequests = 0
    globalThis.fetch = async (url, options) => {
      if (url !== 'https://api.github.com/repos/vercel-labs/agent-desktop/releases/latest') return original(url, options)
      globalThis.runtimeRequests++
      throw new Error('Bundled components must not check upstream releases')
    }
  })
  const runtimeRequests = () => app.evaluate(() => globalThis.runtimeRequests)
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(9000)
  const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) =>
    BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
  async function snapshot(name) {
    if (!capture) return
    await mkdir(capture, { recursive: true })
    await page.mouse.move(170, 18)
    await page.screenshot({ path: join(capture, name + '.png'), scale: 'css' })
  }
  await page.locator('.task-welcome').waitFor()
  await page.evaluate(() => {
    localStorage.setItem('linksense.language', 'zh-CN')
    localStorage.setItem('linksense.theme', 'light')
  })
  await page.reload()
  await page.locator('.sidebar-settings-trigger').click()
  await page.getByPlaceholder('搜索设置').fill('屏幕录制')
  await page.locator('.settings-category-list').getByRole('button', { name: '设备与权限', exact: true }).click()
  const view = page.locator('.computer-permissions')
  const row = key => view.locator('[data-permission="' + key + '"]')
  const ax = row('accessibility')
  const screen = row('screenRecording')
  const ready = view.locator('.computer-granted')
  await ax.getByRole('button').waitFor()
  assert.doesNotMatch(await view.innerText(), /org\.linksense\.desktop|agent-desktop|权限身份/)
  const versionRow = view.locator('.computer-version')
  assert.equal((await versionRow.innerText()).trim(), '1.4.0')
  assert.equal(await runtimeRequests(), 0)
  assert.equal(await row('automation').getByRole('button').count(), 0)
  assert.equal(await ready.count(), 0)
  assert.ok(!(await events()).includes('open '))
  const invalid = await page.evaluate(() => window.linksense.computerOpenPermissionGuide({
    id: window.crypto.randomUUID(), locale: 'zh-CN', permission: 'automation',
  }))
  assert.equal(invalid, 'failed')
  await snapshot('permissions')
  await permissions('missing', 'missing', '1.4.2')
  await versionRow.getByRole('button', { name: '刷新本机版本和权限' }).click()
  await versionRow.getByText('1.4.2', { exact: true }).waitFor()
  assert.equal((await versionRow.innerText()).trim(), '1.4.2')
  assert.equal(await ready.count(), 0)
  assert.equal(await runtimeRequests(), 0, 'manual refresh must only read the installed version')
  await ax.getByRole('button').click()
  await ax.locator('.computer-guidance').waitFor()
  await waitForEvent('open accessibility zh-CN')
  assert.equal(await screen.getByRole('button').isDisabled(), true)
  await size(900, 640)
  await ax.scrollIntoViewIfNeeded()
  await snapshot('guide')
  assert.ok(await view.evaluate(el => el.scrollWidth <= el.clientWidth))
  await ax.getByRole('button').click()
  await ax.locator('.computer-guidance').waitFor({ state: 'hidden' })
  assert.equal(await ready.count(), 0)
  await waitForEvent('close accessibility')
  await permissions('granted')
  await page.evaluate(() => window.dispatchEvent(new window.Event('focus')))
  await ax.locator('.computer-granted').waitFor()
  await screen.getByRole('button').click()
  await screen.locator('.computer-guidance').waitFor()
  await waitForEvent('open screenRecording zh-CN')
  await permissions('granted', 'granted')
  await screen.locator('.computer-granted').waitFor()
  assert.equal(await ready.count(), 2)
  assert.equal(await runtimeRequests(), 0, 'permission refreshes must not poll the release feed')
  assert.match(await events(), /open screenRecording zh-CN/)
  await page.locator('.sidebar-back-to-app').click()
  await page.locator('.task-welcome').waitFor()
  const task = await page.evaluate(() => window.linksense.request('task.create', { title: '核对桌面报表' }))
  const db = new DatabaseSync(join(directory, 'linksense.db'))
  db.prepare('INSERT INTO messages(id,task_id,role,agent,parts,status,created_at) VALUES(?,?,?,?,?,?,?)')
    .run('sample', task.id, 'user', 'codex', JSON.stringify([{ type: 'text', text: '帮我查看刚打开的报表。' }]), 'done', new Date().toISOString())
  db.close()
  await page.reload()
  await page.locator('.recent-task button[data-location=local]').filter({ hasText: task.title }).click()
  await app.evaluate(({ ipcMain }) => {
    const answers = []
    ipcMain.permissionAnswers = answers
    ipcMain.removeHandler('core:approval-response')
    ipcMain.handle('core:approval-response', (_event, payload) => {
      answers.push([payload.key, payload.result?.option_id])
      return { ok: true }
    })
  })
  const answers = () => app.evaluate(({ ipcMain }) => ipcMain.permissionAnswers)
  const card = page.locator('.permission-approval')
  const allow = card.locator('label.approval-option:has(input[value="allow"]) [data-slot="radio"]')
  const submit = card.locator('.approval-submit')
  const send = async (key, agent, tool) => {
    await app.evaluate(({ BrowserWindow }, msg) => BrowserWindow.getAllWindows()[0].webContents.send('core:permission-request', msg), {
      key, params: {
        task_id: task.id, request_id: key, agent, presentation: 'linksense', title: 'Tool', tool_call: {},
        details: { kind: 'tool', tool, files: [], input: {} },
        options: [
          { id: 'allow', kind: 'allow_once', label: 'Allow' },
          { id: 'deny', kind: agent === 'claude' ? 'reject_once' : 'cancel', label: 'Decline' },
        ],
      },
    })
    await card.waitFor()
    await delay(350) // Permission cards ignore pointer clicks during their entrance.
  }
  const closed = () => card.waitFor({ state: 'hidden' })
  await permissions('granted', 'missing')
  await send('screen', 'codex', { server: 'linksense_computer', name: 'desktop_screenshot' })
  const action = card.locator('.computer-guide-action')
  await action.waitFor()
  assert.match(await action.getAttribute('aria-label'), /屏幕录制/)
  assert.ok(await allow.isDisabled() && await submit.isDisabled())
  await card.evaluate(el => el.requestSubmit())
  assert.deepEqual(await answers(), [])
  await snapshot('approval')
  await action.click()
  await waitForEvent('open screenRecording zh-CN', 2)
  await permissions('granted', 'granted')
  await page.waitForFunction(() => document.querySelector('.approval-submit')?.disabled === false)
  assert.deepEqual(await answers(), [])
  await snapshot('review')
  await submit.click()
  await closed()
  assert.deepEqual(await answers(), [['screen', 'allow']])
  await send('existing', 'codex', { server: 'linksense_computer', name: 'desktop_click' })
  await page.waitForFunction(() => document.querySelector('.approval-submit')?.disabled === false)
  assert.equal(await card.locator('.approval-access').count(), 0, 'Granted tasks need no second guide')
  await permissions()
  await page.evaluate(() => window.dispatchEvent(new window.Event('focus')))
  await action.waitFor()
  assert.ok(await allow.isDisabled() && await submit.isDisabled(), 'Revocation disables the current grant')
  await card.locator('.approval-cancel').click()
  await closed()
  await send('control', 'claude', { name: 'mcp__linksense_computer__desktop_click' })
  await action.waitFor()
  assert.match(await action.getAttribute('aria-label'), /辅助功能/)
  await action.click()
  await waitForEvent('open accessibility zh-CN', 2)
  await card.locator('label.approval-option:has(input[value="deny"])').click()
  await submit.click()
  await closed()
  assert.deepEqual((await answers()).at(-1), ['control', 'deny'])
  await waitForEvent('close accessibility', 2)
  await rename(helper, helper + '.disabled')
  await send('failure', 'codex', { server: 'linksense_computer', name: 'desktop_click' })
  await action.click()
  await card.getByRole('alert').waitFor()
  assert.ok(await submit.isDisabled())
  await card.locator('.approval-cancel').press('Escape')
  await closed()
  assert.deepEqual((await answers()).at(-1), ['failure', 'deny'])
  const before = await events()
  await send('browser', 'codex', { server: 'linksense_browser', name: 'browser_click' })
  assert.equal(await card.locator('.approval-access').count(), 0)
  await card.locator('.approval-cancel').click()
  await closed()
  await delay(100)
  assert.equal(await events(), before)
  assert.doesNotMatch(before, /--guide|--request|automation/)
  await writeFile(state, JSON.stringify({ ok: false, error: 'private diagnostic from fixture' }))
  const unavailable = await page.evaluate(() => window.linksense.computerStatus())
  assert.equal(unavailable.available, false)
  assert.doesNotMatch(JSON.stringify(unavailable), /private diagnostic/)
  await permissions()
  await rename(helper + '.disabled', helper)
  await page.evaluate(() => {
    localStorage.setItem('linksense.language', 'fr-FR')
    localStorage.setItem('linksense.theme', 'dark')
  })
  await size(760, 550)
  await page.reload()
  await page.locator('.sidebar-settings-trigger').click()
  await page.locator('.settings-category-list button').nth(2).click()
  await ax.getByRole('button').click()
  // Unsupported stored locales fall back to a supported UI locale.
  for (let attempt = 0; attempt < 60; attempt++) {
    const opened = (await events()).split('\n').filter(line => /^open accessibility (zh-CN|en-US)$/.test(line))
    if (opened.length >= 3) break
    if (attempt === 59) assert.fail('Missing supported accessibility locale in ' + await events())
    await delay(50)
  }
  assert.doesNotMatch(await events(), /fr-FR/)
  assert.ok(await view.locator('.settings-row').evaluateAll(rows =>
    rows.every(row => row.scrollWidth <= row.clientWidth + 1)))
  await ax.scrollIntoViewIfNeeded()
  await snapshot('narrow-fr')
  await page.locator('.sidebar-back-to-app').click()
  await waitForEvent('close accessibility', 3)
  assert.deepEqual(errors, [])
  console.log('Passed permission settings, recheck, local Codex and Claude decisions, missing helper and browser isolation')
} finally {
  if (app) await app.close()
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
}
