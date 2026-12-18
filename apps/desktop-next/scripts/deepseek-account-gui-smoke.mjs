// Run after pnpm build on macOS or Linux. A temporary dsh speaks ACP over stdio.
// The packaged app can be exercised by passing its executable as the first argument.
/* global window, document, localStorage */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtureCodex } from './fixture-codex.mjs'
import { _electron } from 'playwright'

const root = join(import.meta.dirname, '..')
const home = await mkdtemp(join(tmpdir(), 'linksense-account-'))
const bin = join(home, 'bin')
const profile = join(home, 'profile')
const cli = join(bin, 'dsh')
const exe = process.argv[2]
let app
try {
  await mkdir(bin)
  await mkdir(profile)
  await symlink(process.execPath, join(bin, 'node'))
  app = await _electron.launch({
    executablePath: exe || createRequire(import.meta.url)('electron'),
    args: exe ? [] : [root],
    env: {
      PATH: bin, SHELL: '/usr/bin/false', HOME: home, USERPROFILE: home, CI: 'true',
      LINKSENSE_CODEX_BIN: fixtureCodex,
      LINKSENSE_CLAUDE_BIN: join(bin, 'missing-claude'),
      LINKSENSE_PI_BIN: join(bin, 'missing-pi'),
      LINKSENSE_DATA_DIR: profile, CODEX_HOME: join(home, '.codex'), DSH_HOME: join(home, '.dsh'),
    },
  })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.name))
  page.setDefaultTimeout(15000)
  await page.locator('.task-welcome').waitFor()
  await page.evaluate(() => {
    localStorage.setItem('linksense.language', 'en-US')
    localStorage.setItem('linksense.providers.enabled', JSON.stringify({ codex: true, dsh: true }))
    localStorage.setItem('linksense.providers.default', 'dsh')
    return window.linksense.saveModelProviders({ activeId: 'fixture', providers: [
      { id: 'fixture', name: 'Fixture', baseUrl: 'http://127.0.0.1:1/v1', defaultModel: 'one',
        models: [{ id: 'one', name: 'Shared One' }, { id: 'two', name: 'Shared Two' }] },
    ] })
  })
  await page.reload()
  const open = page.locator('.sidebar-settings-trigger')
  const back = page.locator('.sidebar-back-to-app')
  const nav = page.locator('.settings-category-list button')
  const source = page.locator('#settings-default-agent')
  const trigger = page.locator('.pill-model')
  const input = page.locator('.composer-area .composer-command-input [role="textbox"]')
  const send = page.locator('.composer-area .send')
  const request = (method, params) => page.evaluate(
    ([method, params]) => window.linksense.request(method, params), [method, params],
  )
  // Losing the selected CLI must not cause a new draft to be sent to another provider.
  await open.click()
  await nav.nth(2).click()
  assert.equal(await source.inputValue(), 'dsh')
  assert.ok(await source.isEnabled())
  await source.selectOption('codex')
  await back.click()
  await input.fill('Shared provider request')
  await trigger.filter({ hasText: 'Shared One' }).waitFor()
  await copyFile(join(root, 'test/deepseekAccountFixture.cjs'), cli)
  await chmod(cli, 0o700)
  await writeFile(join(bin, 'unavailable'), '')
  const rescan = async () => {
    await open.click()
    await nav.nth(2).click()
    await page.getByRole('button', { name: 'Rescan', exact: true }).click()
    await page.locator('.settings-rescan[aria-busy="false"]').waitFor()
    await page.locator('.provider-row').filter({ hasText: 'DeepSeek Harness' }).getByRole('switch').waitFor()
  }
  await rescan()
  await nav.nth(2).click()
  await source.selectOption('dsh')
  await back.click()
  const sourceIssue = page.locator('.composer-hint[role=alert]')
  await sourceIssue.waitFor()
  await sourceIssue.getByRole('button', { name: 'Manage models', exact: true }).waitFor()
  assert.ok(await send.isDisabled())
  assert.equal(await input.innerText(), 'Shared provider request')
  await open.click()
  await nav.nth(2).click()
  const dshRow = page.locator('.provider-row').filter({ hasText: 'DeepSeek Harness' })
  const codexRow = page.locator('.provider-row').filter({ hasText: 'Codex' })
  await dshRow.getByRole('alert').filter({ hasText: 'Current conversation' }).waitFor()
  await dshRow.getByRole('button', { name: 'Manage models for DeepSeek Harness', exact: true }).waitFor()
  assert.equal(await dshRow.getByRole('button', { name: /Sign-in/ }).count(), 0)
  assert.equal(await codexRow.locator('.provider-diagnostic').count(), 0)
  assert.equal(await page.locator('.provider-row').filter({ hasText: 'Needs attention' }).count(), 0)
  const checkLayout = async () => assert.deepEqual(
    await page.locator('.provider-row').evaluateAll(rows =>
      rows.filter(row => row.scrollWidth > row.clientWidth + 1).map(row => row.innerText)), [])
  const settingsHost = await app.browserWindow(page)
  const resizeSettings = async (width, height) => {
    await settingsHost.evaluate((win, size) => win.setContentSize(...size), [width, height])
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height])
  }
  const agentsSection = page.locator('section[aria-labelledby="settings-local-heading"]')
  const evidence = process.env.LINKSENSE_AGENT_STATUS_EVIDENCE
  await resizeSettings(1080, 750)
  await checkLayout()
  if (evidence) await agentsSection.screenshot({ animations: 'disabled', path: join(evidence, 'agent-status-error.png') })
  await resizeSettings(780, 570)
  await checkLayout()
  if (evidence) await agentsSection.screenshot({ animations: 'disabled', path: join(evidence, 'agent-status-narrow.png') })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('html[data-theme=dark]').waitFor({ state: 'attached' })
  await checkLayout()
  if (evidence) await agentsSection.screenshot({ animations: 'disabled', path: join(evidence, 'agent-status-dark.png') })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.locator('html[data-theme=light]').waitFor({ state: 'attached' })
  await resizeSettings(1080, 750)
  await rm(join(bin, 'unavailable'))
  await back.click()
  await trigger.filter({ hasText: 'Shared One' }).waitFor()
  await trigger.click()
  const choices = page.locator('.mp-model-list button')
  await choices.first().waitFor()
  assert.equal(await choices.count(), 2)
  assert.equal(await page.locator('.mp-effort-trigger').count(), 1)
  await choices.filter({ hasText: 'Shared Two' }).click()
  await trigger.filter({ hasText: 'Shared Two' }).waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await input.innerText(), 'Shared provider request')
  await rescan()
  await back.click()
  await trigger.filter({ hasText: 'Shared Two' }).waitFor()
  const agentPicker = page.locator('.task-agent-picker')
  await agentPicker.filter({ hasText: 'DeepSeek Harness' }).waitFor()
  const agentTrigger = agentPicker.getByRole('button')
  const host = await app.browserWindow(page)
  await host.evaluate(win => win.setContentSize(900, 700))
  await agentTrigger.press('Enter')
  const menu = page.locator('[role=menu][data-trigger="task-agent-picker"]')
  const selectedAgent = menu.getByRole('menuitemradio', { name: 'DeepSeek Harness', exact: true })
  await selectedAgent.waitFor()
  assert.equal(await selectedAgent.getAttribute('aria-checked'), 'true')
  const agentLogos = menu.locator('.task-agent-glyph img')
  await agentLogos.first().waitFor()
  assert.ok(await agentLogos.count() >= 1)
  assert.ok(await agentLogos.first().evaluate(image => image.complete && image.naturalWidth > 0))
  assert.equal(await agentPicker.locator('.task-agent-trigger-logo').count(), 1)
  if (process.env.LINKSENSE_AGENT_SCREENSHOT) {
    await page.screenshot({ path: process.env.LINKSENSE_AGENT_SCREENSHOT, animations: 'disabled' })
  }
  await menu.getByText('Setup required', { exact: true }).waitFor()
  assert.deepEqual(await menu.locator('.popover-item-label').evaluateAll(rows =>
    rows.filter(row => row.scrollWidth > row.clientWidth).map(row => row.textContent)), [])
  const triggerBox = await agentPicker.boundingBox()
  const menuBox = await menu.boundingBox()
  const height = await page.evaluate(() => window.innerHeight)
  assert.ok(menuBox.y >= 0 && menuBox.y + menuBox.height <= height)
  if (triggerBox.y + triggerBox.height + menuBox.height + 16 <= height) {
    assert.ok(menuBox.y >= triggerBox.y + triggerBox.height, 'keep the draft visible when space is available below')
  }
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert.ok(await agentTrigger.evaluate(button => button === document.activeElement))
  await agentTrigger.press('Enter')
  await selectedAgent.press('Enter')
  await menu.waitFor({ state: 'hidden' })
  assert.ok(await input.evaluate(field => field === document.activeElement))
  assert.equal(await input.innerText(), 'Shared provider request')
  await host.evaluate(win => win.setContentSize(780, 570))
  await agentTrigger.click()
  const setupAction = menu.getByRole('menuitem', { name: /Claude Code/ })
  await setupAction.waitFor()
  const narrowBounds = await menu.boundingBox()
  const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
  assert.ok(narrowBounds && narrowBounds.x >= 0 && narrowBounds.y >= 0 &&
    narrowBounds.x + narrowBounds.width <= viewport.width && narrowBounds.y + narrowBounds.height <= viewport.height)
  await setupAction.press('Enter')
  const setup = page.getByRole('dialog', { name: 'Claude Code', exact: true })
  await setup.waitFor()
  await page.keyboard.press('Escape')
  await setup.waitFor({ state: 'hidden' })
  await menu.waitFor({ state: 'hidden' })
  assert.match(await agentTrigger.innerText(), /DeepSeek Harness/)
  assert.equal(await input.innerText(), 'Shared provider request')
  await send.click()
  await page.getByText('shared-reply', { exact: true }).first().waitFor()
  assert.equal(await page.locator('.session-agent').count(), 0)
  assert.equal(await agentPicker.count(), 0)
  const [task] = await request('task.list', { project_id: null })
  const current = { task_id: task.id, agent: 'dsh' }
  const choose = value => request('agent.set_config', { ...current, config_id: 'model', value })
  await assert.rejects(choose('billed'), /DSH_UNAVAILABLE/)
  await assert.rejects(choose('personal'), /DSH_UNAVAILABLE/)
  await writeFile(join(bin, 'reject'), '')
  await assert.rejects(choose(JSON.stringify(['linksense-fixture', 'one'])), /DSH_UNAVAILABLE/)
  await request('agent.disconnect', { agent: 'dsh' })
  await trigger.filter({ hasText: 'Shared Two' }).waitFor({ state: 'hidden' })
  const disconnected = page.locator('.composer-hint[role=status]').filter({ hasText: 'The session is disconnected.' })
  await disconnected.waitFor()
  await open.click()
  await nav.nth(2).click()
  await dshRow.getByRole('switch').waitFor()
  assert.equal(await dshRow.locator('.provider-diagnostic').count(), 0, 'Graceful exit is not a device error')
  assert.equal(await codexRow.locator('.provider-diagnostic').count(), 0)
  if (evidence) {
    await resizeSettings(1080, 750)
    await agentsSection.screenshot({ animations: 'disabled', path: join(evidence, 'agent-status-normal.png') })
  }
  await back.click()
  await disconnected.getByRole('button', { name: 'Reconnect', exact: true }).click()
  await trigger.filter({ hasText: 'Shared Two' }).waitFor()
  const calls = (await readFile(join(bin, 'calls'), 'utf8')).trim().split('\n')
  assert.equal(calls.filter(method => method === 'session/prompt').length, 1)
  assert.ok(calls.filter(method => method === 'session/new').length >= 2)
  assert.ok(calls.includes('session/set_config_option'))
  assert.deepEqual(calls.slice(-2), ['initialize', 'session/resume'])
  assert.deepEqual(errors, [])
  console.log('DeepSeek provider selection, isolation, rescan, prompt and resume passed (ACP fixture)')
} finally {
  await app?.close()
  await rm(home, { recursive: true, force: true, maxRetries: 5 })
}
