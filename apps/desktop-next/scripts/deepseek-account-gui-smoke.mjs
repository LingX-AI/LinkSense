// Run the bundled DSH against a loopback model without a personal DSH installation.
// The packaged app can be exercised by passing its executable as the first argument.
/* global window, document, localStorage */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtureCodex } from './fixture-codex.mjs'
import { _electron } from 'playwright'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { sseResponse } from '../test/responsesFixture.ts'

const root = join(import.meta.dirname, '..')
const home = await mkdtemp(join(tmpdir(), 'linksense-account-'))
const bin = join(home, 'bin')
const profile = join(home, 'profile')
const calls = []
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/responses') return res.writeHead(404).end()
  let body = ''
  for await (const chunk of req) body += chunk
  const request = JSON.parse(body)
  const { model } = request
  // Durable DSH also asks for a one-line next-step suggestion after a turn.
  if (JSON.stringify(request.input ?? request.messages ?? request).includes('Suggest the single most useful next action')) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(sseResponse('Next step suggestion', model))
    return
  }
  calls.push(model)
  res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(sseResponse('shared-reply-' + calls.length, model))
})
const exe = process.argv[2]
let app
try {
  await mkdir(bin)
  await mkdir(profile)
  await mkdir(join(home, '.dsh'))
  await writeFile(join(home, '.dsh/settings.json'), JSON.stringify({ model: 'personal' }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  app = await _electron.launch({
    executablePath: exe || createRequire(import.meta.url)('electron'),
    args: exe ? [] : [root],
    env: {
      PATH: '/usr/bin:/bin', SHELL: '/usr/bin/false', HOME: home, USERPROFILE: home, CI: 'true',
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
  await page.evaluate(port => {
    localStorage.setItem('linksense.language', 'en-US')
    localStorage.setItem('linksense.providers.enabled', JSON.stringify({ codex: true, dsh: true }))
    localStorage.setItem('linksense.providers.default', 'dsh')
    return window.linksense.saveModelProviders({ activeId: 'fixture', providers: [
      { id: 'fixture', name: 'Fixture', baseUrl: 'http://127.0.0.1:' + port + '/v1', defaultModel: 'one',
        models: [{ id: 'one', name: 'Shared One' }, { id: 'two', name: 'Shared Two' }] },
    ] })
  }, server.address().port)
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
  const agents = await request('agent.list', { rescan: true })
  assert.equal(agents.find(agent => agent.id === 'dsh').runtime.source, 'builtin')
  await input.fill('Shared provider request')
  await trigger.filter({ hasText: 'Shared One' }).waitFor()
  const rescan = async () => {
    await open.click()
    await nav.nth(2).click()
    await page.getByRole('button', { name: 'Rescan', exact: true }).click()
    await page.locator('.settings-rescan[aria-busy="false"]').waitFor()
    await page.locator('.provider-row').filter({ hasText: 'DeepSeek Harness' }).getByRole('switch').waitFor()
  }
  await rescan()
  assert.match(await source.innerText(), /DeepSeek Harness/)
  assert.ok(await source.isEnabled())
  const dshRow = page.locator('.provider-row').filter({ hasText: 'DeepSeek Harness' })
  const codexRow = page.locator('.provider-row').filter({ hasText: 'Codex' })
  assert.equal(await dshRow.locator('.provider-diagnostic').count(), 0)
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
  await page.getByText('shared-reply-1', { exact: true }).first().waitFor()
  assert.equal(await page.locator('.session-agent').count(), 0)
  assert.equal(await agentPicker.count(), 0)
  const [task] = await request('task.list', { project_id: null })
  const current = { task_id: task.id, agent: 'dsh' }
  const choose = value => request('agent.set_config', { ...current, config_id: 'model', value })
  for (const foreign of ['billed', 'personal', JSON.stringify(['linksense-fixture', 'one'])]) {
    await assert.rejects(choose(foreign), /MODEL_PROVIDER_MODEL_MISSING/)
  }
  assert.deepEqual(await request('agent.model_source', current), { provider_id: 'fixture', model_id: 'two' })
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
  await input.fill('Resume the shared conversation')
  await send.click()
  await page.getByText('shared-reply-2', { exact: true }).waitFor()
  assert.deepEqual(calls, ['two', 'two'])
  assert.deepEqual(errors, [])
  console.log('DeepSeek provider selection, isolation, rescan, prompt and resume passed (bundled DSH)')
} finally {
  server.closeAllConnections()
  server.close()
  await app?.close()
  await rm(home, { recursive: true, force: true, maxRetries: 5 })
}
