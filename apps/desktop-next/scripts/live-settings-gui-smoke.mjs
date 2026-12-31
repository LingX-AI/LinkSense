// Run after building the desktop. The isolated gateway never contacts a model provider.
/* global localStorage, window */
import assert from 'node:assert/strict'
import { closeSmokeApp } from './close-smoke-app.mjs'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron } from 'playwright'
import { fixtureCodex } from './fixture-codex.mjs'
import { sseResponse } from '../test/responsesFixture.ts'

const require = createRequire(import.meta.url)
const root = join(import.meta.dirname, '..')
const directory = await mkdtemp(join(tmpdir(), 'linksense-live-settings-'))
const env = {
  ...process.env,
  LINKSENSE_DATA_DIR: directory, HOME: directory, USERPROFILE: directory,
  CODEX_HOME: join(directory, 'codex'),
  CLAUDE_CONFIG_DIR: join(directory, 'claude'),
  LINKSENSE_CODEX_BIN: process.env.LINKSENSE_TEST_CODEX_BIN || fixtureCodex,
}
for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'LINKSENSE_CORE_BIN', 'LINKSENSE_AGENT_TRANSPORT']) delete env[key]
for (const name of ['CLAUDE', 'PI', 'DSH']) env[`LINKSENSE_${name}_BIN`] = join(directory, 'missing')
env.LINKSENSE_CORE_BIN = join(root, 'core/target/release', process.platform === 'win32' ? 'linksense-core.exe' : 'linksense-core')

const fixture = [
  { id: 'fixture-deepseek', name: 'Fixture DeepSeek', reasoning: { levels: ['low'], defaultLevel: 'low' } },
  { id: 'fixture-gpt', name: 'Fixture GPT', reasoning: { levels: ['medium', 'high'], defaultLevel: 'medium' } },
]
const fixtureKey = 'fixture-key-for-local-test'
const calls = []
const sideInputs = []
const finishFirstReply = Promise.withResolvers()
let held
const server = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/responses') {
    response.writeHead(404).end()
    return
  }
  if (request.headers.authorization !== 'Bearer ' + fixtureKey) {
    response.writeHead(401).end()
    return
  }
  let input = ''
  for await (const chunk of request) input += chunk
  const payload = JSON.parse(input)
  const { model, reasoning } = payload
  calls.push({ model, effort: reasoning?.effort })
  if (calls.length > 4) sideInputs.push(payload)
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  if (calls.length === 1 || calls.length === 4) held = response
  else {
    const reply = sseResponse(calls.length > 4 ? 'Isolated side reply'
      : calls.length === 2 ? 'Current turn complete' : 'Next turn complete')
    const outputDone = reply.indexOf('event: response.output_item.done')
    const firstReply = calls.length === 2
    response.write(reply.slice(0, outputDone))
    if (firstReply) await finishFirstReply.promise
    else await delay(80)
    response.end(reply.slice(outputDone))
  }
})

function completeWithTool(response) {
  // An unknown tool elicits a tool-error result and another inference, without running anything.
  const item = { type: 'function_call', id: 'fixture-item', call_id: 'fixture-call',
    name: 'linksense_fixture_unknown_tool', arguments: '{}', status: 'completed' }
  const events = [
    ['response.created', { response: { id: 'fixture-turn', status: 'in_progress' } }],
    ['response.output_item.added', { output_index: 0, item }],
    ['response.output_item.done', { output_index: 0, item }],
    ['response.completed', { response: { id: 'fixture-turn', status: 'completed', output: [item] } }],
  ]
  response.end(events.map(([type, entry]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...entry })}\n\n`).join(''))
}

let app
try {
  for (let i = 1; i <= 40; i++) {
    const name = 'fixture-command-' + String(i).padStart(2, '0')
    const skill = join(directory, '.agents', 'skills', name)
    await mkdir(skill, { recursive: true })
    const description = ('This fixture has a long command description that should remain readable while scrolling. ').repeat(9).trim()
    await writeFile(join(skill, 'SKILL.md'), '---\nname: ' + name + '\ndescription: ' + description + '\n---\nConfirm the fixture selection.\n')
  }
  await mkdir(join(directory, 'samples'))
  await writeFile(join(directory, 'samples', 'picked note.txt'), 'SELECTED_FIXTURE_CONTENT')
  await writeFile(join(directory, 'samples', 'other.txt'), 'NOT_SELECTED_CONTENT')
  await Promise.all(Array.from({ length: 24 }, (_, index) =>
    writeFile(join(directory, 'samples', 'file-' + index + '.txt'), '')))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  await symlink(join(root, 'resources'), join(directory, 'resources'), 'junction')
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: 'linksense-live-settings', main: 'index.js' }))
  await writeFile(join(directory, 'index.js'),
    'require("electron").app.setPath("home", process.env.HOME)\nrequire(' + JSON.stringify(join(root, 'out/main/index.js')) + ')')
  app = await _electron.launch({ executablePath: require('electron'), args: [directory], env })
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory)
  assert.equal(await app.evaluate(({ app }) => app.getPath('home')), directory)
  const page = await app.firstWindow()
  page.setDefaultTimeout(9000)
  await page.locator('.task-welcome').waitFor()
  const project = await page.evaluate(async ({ models, port, apiKey, folder }) => {
    localStorage.setItem('linksense.language', 'en-US')
    localStorage.setItem('linksense.new-chat.agent-config', JSON.stringify({ codex: { mode: 'read-only' } }))
    // This fixture counts requests from the active turn and side chat.
    localStorage.setItem('linksense.next-step-suggestions', 'false')
    await window.linksense.saveModelProviders({
      activeId: 'fixture',
      providers: [{ id: 'fixture', name: 'Fixture', baseUrl: 'http://127.0.0.1:' + port + '/v1',
        apiKey, defaultModel: models[0].id, models }],
    })
    return window.linksense.request('project.create', { name: 'Fixture project', path: folder })
  }, { models: fixture, port: server.address().port, apiKey: fixtureKey, folder: directory })
  await page.reload()
  const sidebar = page.locator('.sidebar')
  await sidebar.getByRole('button', { name: 'Open settings', exact: true }).click()
  await page.getByRole('button', { name: 'General', exact: true }).click()
  const preference = page.getByLabel('Follow-ups during a run')
  const choosePreference = async label => {
    await preference.click()
    await page.getByRole('option', { name: label, exact: true }).click()
  }
  assert.equal((await preference.innerText()).trim(), 'Guide the current turn')
  await choosePreference('Queue for the next turn')
  await page.waitForFunction(() => localStorage.getItem('linksense.running-message-action') === 'queue')
  await page.getByRole('button', { name: 'Back to app', exact: true }).click()
  await page.keyboard.press('ControlOrMeta+k')
  const finder = page.locator('.task-finder')
  await finder.getByRole('combobox').fill('Fixture project')
  await finder.getByRole('option', { name: /New chat in this project · Fixture project/ }).click()
  await finder.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => localStorage.getItem('linksense.new-chat.project')), project.id)
  await page.getByRole('button', { name: 'New chat in Fixture project', exact: true }).click()
  const input = page.locator('.composer-area .composer-command-input [role="textbox"]')
  const modelButton = page.locator('.pill-model')
  const permission = page.locator('.permission-menu > button')
  const send = page.locator('.composer .send:not(.stop)')
  const stop = page.locator('.composer .send.stop')
  const controls = page.getByRole('group', { name: 'Session controls', exact: true })
  await controls.getByText('Fixture project', { exact: true }).waitFor()
  await permission.filter({ hasText: 'Read only' }).and(page.locator(':enabled')).waitFor()
  assert.ok(await controls.locator('.task-agent-picker > button').isEnabled(), 'The restored mode leaves the Agent picker enabled')
  assert.ok(await modelButton.isEnabled(), 'The restored mode leaves the model picker enabled')
  await permission.click()
  await page.getByRole('menuitemradio', { name: 'Ask for approval', exact: true }).click()
  await permission.filter({ hasText: 'Ask for approval' }).and(page.locator(':enabled')).waitFor()
  assert.equal(await controls.locator('.task-location-picker').getByText('Local', { exact: true }).count(), 1)
  assert.equal(await controls.locator('.composer-context-label').getByText('Local', { exact: true }).count(), 0,
    'The local composer does not repeat the redundant execution-mode label')
  const add = page.locator('.composer-add-trigger')
  const composerRow = page.locator('.composer-row')
  const plusOffset = await page.locator('.composer').evaluate(composer => {
    const input = composer.querySelector('[role="textbox"]').getBoundingClientRect()
    const icon = composer.querySelector('.composer-add-trigger svg')
    const bounds = icon.getBoundingClientRect()
    return Math.abs(bounds.top + bounds.height / 2 - input.top - input.height / 2)
  })
  assert.ok(plusOffset <= 2, 'The plus glyph aligns with the single-line editor')
  await add.focus()
  await composerRow.click({ position: { x: 28, y: 1 } })
  assert.ok(await input.evaluate(field => field === document.activeElement), 'Clicking between Add and Send focuses the local input')
  await page.keyboard.type('Footer draft')
  assert.equal(await input.innerText(), 'Footer draft')
  await input.press('Home')
  for (let i = 0; i < 6; i++) await input.press('ArrowRight')
  await composerRow.click({ position: { x: 28, y: 1 } })
  assert.equal(await input.evaluate(() => document.getSelection()?.anchorOffset), 6, 'Clicking the toolbar preserves the caret')
  await add.click()
  const attachFiles = page.getByRole('menuitem', { name: /^Attach files or photos/ })
  await attachFiles.waitFor()
  await page.keyboard.press('Escape')
  await attachFiles.waitFor({ state: 'hidden' })
  const slashCommands = page.getByRole('listbox', { name: 'Agent skills and commands', exact: true })
  const allCommands = slashCommands.getByRole('option', { name: 'All commands', exact: true })
  const checkCommandPopup = async ({ stacked = false } = {}) => {
    await page.locator('.composer-command-preview').waitFor()
    const bounds = await slashCommands.evaluate(list => {
      const box = element => element.getBoundingClientRect().toJSON()
      const popup = list.closest('.composer-command-panel')
      const preview = popup.querySelector('.composer-command-preview')
      return {
        popup: box(popup), results: box(list.parentElement), preview: box(preview),
        viewport: innerHeight, listHeight: list.clientHeight,
        listScrolls: list.scrollHeight > list.clientHeight,
        previewScrolls: preview.scrollHeight > preview.clientHeight,
      }
    })
    const { popup, results, preview, viewport } = bounds
    assert.ok(popup.top >= 0 && popup.bottom <= viewport, 'The command popup fits a short window')
    assert.ok(popup.height <= Math.min(320, viewport * 0.42) + 1, 'The command popup has a responsive height cap')
    assert.ok(results.bottom <= popup.bottom + 1 && preview.bottom <= popup.bottom + 1,
      'The command list and description stay within the popup: ' + JSON.stringify(bounds))
    assert.ok(stacked ? preview.top >= results.bottom : Math.abs(preview.top - results.top) < 1,
      'The command description follows the width of the compose area')
    assert.ok(bounds.listHeight >= 32 && bounds.listScrolls && bounds.previewScrolls,
      'The command list and description both remain readable and scroll within the popup: ' + JSON.stringify(bounds))
  }
  const resize = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height])
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height])
  }
  const beforeSlash = await input.boundingBox()
  await input.fill('/')
  await allCommands.waitFor()
  await slashCommands.getByRole('option', { name: 'All skills', exact: true }).waitFor()
  assert.equal(await slashCommands.getByRole('option').count(), 10, 'Show common commands and a path to the full inventory')
  const quickCommands = await slashCommands.getByRole('option').allTextContents()
  for (const command of ['model', 'permissions', 'resume', 'skills', 'All skills', 'All commands']) {
    assert.ok(quickCommands.some(label => label.startsWith(command)), `${command} is a quick command`)
  }
  await slashCommands.getByRole('option', { name: 'model', exact: true }).click()
  const quickModelMenu = page.locator('.mp')
  await quickModelMenu.waitFor()
  await page.keyboard.press('Escape')
  await quickModelMenu.waitFor({ state: 'hidden' })
  await input.fill('/')
  await allCommands.waitFor()
  assert.equal((await input.boundingBox()).y, beforeSlash.y, 'The slash menu must not move the composer')
  await slashCommands.getByRole('option', { name: 'All skills', exact: true }).click()
  await slashCommands.getByRole('option', { name: 'fixture-command-40', exact: true }).waitFor({ state: 'attached' })
  await input.press('ArrowUp')
  assert.ok(await slashCommands.evaluate(list => list.scrollTop > 0), 'Keyboard selection scrolls the full catalog')
  await resize(800, 540)
  await checkCommandPopup()
  const commandPreview = page.locator('.composer-command-preview')
  const listScrollTop = await slashCommands.evaluate(list => list.scrollTop)
  await commandPreview.hover()
  await page.mouse.wheel(0, 160)
  await page.waitForFunction(() => document.querySelector('.composer-command-preview')?.scrollTop > 0)
  assert.equal(await slashCommands.evaluate(list => list.scrollTop), listScrollTop, 'The description scrolls independently')
  await resize(1200, 800)
  await input.press('ArrowLeft')
  await allCommands.waitFor()
  await input.fill('/fixture-command-1')
  const activeCommand = slashCommands.getByRole('option', { selected: true })
  const firstCommand = await activeCommand.innerText()
  await input.press('ArrowDown')
  const otherCommand = await activeCommand.innerText()
  assert.notEqual(firstCommand, otherCommand, 'Arrow keys move the active suggestion')
  await page.locator('.composer-command-preview').getByText('/' + otherCommand, { exact: true }).waitFor()
  await input.press('Enter')
  await slashCommands.waitFor({ state: 'hidden' })
  assert.equal(await input.innerText(), '/' + otherCommand + ' ')
  assert.equal(await input.evaluate(field => field === document.activeElement), true)
  assert.equal(calls.length, 0, 'Choosing a command must not send the draft')

  await input.fill('Review /fixture-command-16')
  await input.press('Tab')
  assert.equal(await input.innerText(), 'Review /fixture-command-16 ')
  assert.equal(await page.locator('.composer-highlighted-command').textContent(), '/fixture-command-16')
  await input.pressSequentially('with arguments')
  assert.equal(await input.innerText(), 'Review /fixture-command-16 with arguments')
  await input.fill('/fixture-no-match')
  await page.getByRole('status').getByText('No matching skills or commands', { exact: true }).waitFor()
  await input.press('Escape')
  await slashCommands.waitFor({ state: 'hidden' })
  assert.equal(await input.innerText(), '/fixture-no-match')
  await input.fill('https://example.com/fixture-command-16')
  assert.equal(await slashCommands.count(), 0, 'URLs should stay ordinary draft text')

  await input.fill('Keep this draft')
  await add.click()
  await page.getByRole('menuitem', { name: /^Slash commands/ }).click()
  await slashCommands.waitFor()
  assert.equal(await input.innerText(), '/ Keep this draft')
  assert.equal(await input.evaluate(() => document.getSelection()?.anchorOffset), 1)
  await input.pressSequentially('fixture-command-16')
  await slashCommands.getByRole('option', { name: 'fixture-command-16', exact: true }).click()
  assert.equal(await input.innerText(), '/fixture-command-16 Keep this draft')
  assert.equal(calls.length, 0)
  await input.fill('/')
  assert.equal(await activeCommand.textContent(), 'fixture-command-16', 'The chosen command appears first when reopening')
  console.log('Slash commands preserve the draft, focus and composer position across keyboard and mouse selection')

  await input.fill('')
  await modelButton.click()
  await modelButton.filter({ hasText: 'Fixture DeepSeek' }).waitFor()
  await controls.getByText('Fixture DeepSeek · Fixture', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.pill-model:focus').waitFor()
  await input.fill('Test the current turn @sam')
  const firstMentions = page.getByRole('listbox', { name: 'Workspace file mentions' })
  await firstMentions.getByRole('option', { selected: true }).filter({ hasText: 'samples' }).waitFor()
  await input.press('ArrowRight')
  await firstMentions.getByRole('option', { name: 'picked note.txt', exact: true }).click()
  await page.keyboard.insertText('and mail@example.com')
  await send.click()
  await stop.waitFor()
  const firstBubble = page.locator('.msg-user .bubble').first()
  const sentReference = firstBubble.getByRole('button', { name: 'picked note.txt', exact: true })
  await sentReference.waitFor()
  assert.equal(await sentReference.textContent(), 'picked note.txt')
  assert.equal(await sentReference.locator('svg.lucide-file').count(), 1)
  assert.equal(await firstBubble.textContent(), 'Test the current turn picked note.txt and mail@example.com')
  assert.equal(await page.getByRole('button', { name: 'mail@example.com', exact: true }).count(), 0)
  await sentReference.press('Enter')
  const fileTab = page.getByRole('tab', { name: 'picked note.txt', exact: true, selected: true })
  await fileTab.waitFor()
  await page.locator('.preview-pane').getByText('SELECTED_FIXTURE_CONTENT', { exact: true }).waitFor()
  await page.locator('.preview-pane').getByRole('button', { name: 'Hide preview panel', exact: true }).click()
  for (let tries = 0; !held && tries < 80; tries++) await delay(100)
  assert.deepEqual(calls, [{ model: 'fixture-deepseek', effort: 'low' }])
  assert.ok(await modelButton.isEnabled(), 'The current turn must leave the model switch available')
  await modelButton.click()
  await page.locator('.mp-model-list button').filter({ hasText: 'Fixture GPT' }).click()
  await modelButton.filter({ hasText: 'Fixture GPT' }).waitFor()
  await controls.getByText('Fixture GPT · Fixture', { exact: true }).waitFor()
  await page.keyboard.press('ControlOrMeta+Shift+e')
  const effortMenu = page.getByRole('menu', { name: 'Reasoning effort', exact: true })
  await effortMenu.getByRole('menuitemradio', { name: /^High\b/ }).click()
  await effortMenu.waitFor({ state: 'hidden' })
  await modelButton.filter({ hasText: /High/ }).waitFor()

  assert.ok(await permission.isEnabled(), 'An active turn must leave permissions selectable')
  await permission.click()
  await page.getByText('Applies next turn', { exact: true }).waitFor()
  const permissionModes = page.getByRole('menuitemradio')
  assert.deepEqual(await permissionModes.locator('.popover-item-label').allTextContents(), ['Read only', 'Ask for approval', 'Full access'])
  assert.equal(await page.getByRole('menuitemradio', { name: 'Ask for approval', exact: true }).getAttribute('aria-checked'), 'true')
  await page.getByRole('menuitemradio', { name: /^Read only/ }).click()
  await page.getByText('This turn · Ask for approval / Next turn · Read only', { exact: true }).waitFor()
  assert.equal(await permission.locator('.pill-label').textContent(), 'Ask for approval')
  await permission.click()
  await page.getByRole('menuitemradio', { name: 'Full access', exact: true }).click()
  await permission.filter({ hasText: 'Full access' }).waitFor()
  const accessColors = await permission.evaluate(button => ({
    arrow: getComputedStyle(button.querySelector('.pill-chevron')).color,
    label: getComputedStyle(button.querySelector('.pill-label')).color,
  }))
  assert.equal(accessColors.arrow, accessColors.label, 'The Full access chevron uses the warning color')
  const permissionSize = () => permission.evaluate(button => {
    const style = getComputedStyle(button)
    return {
      width: button.getBoundingClientRect().width,
      height: button.getBoundingClientRect().height,
      paddingLeft: style.paddingLeft,
      paddingRight: style.paddingRight,
      gap: style.gap,
    }
  })
  const restingPermissionSize = await permissionSize()
  await permission.hover()
  assert.deepEqual(await permissionSize(), restingPermissionSize, 'Hovering the permission control keeps its compact size')
  assert.ok(await stop.isVisible())
  assert.equal(calls.length, 1, 'Changing settings must not restart the in-flight request')

  const recent = sidebar.locator('.recent-task').filter({ hasText: 'Test the current turn' })
  const projectTask = sidebar.locator('.project-tasks-inner .nav-task-row').filter({ hasText: 'Test the current turn' })
  for (const row of [recent, projectTask]) {
    const status = row.locator('.nav-working')
    await status.waitFor()
    const layout = () => status.evaluate(element => {
      const row = element.closest('.nav-task-row')
      const diameter = element.querySelector('.nav-working-spinner').offsetWidth
      const box = element.getBoundingClientRect()
      const ringRight = box.left + (box.width + diameter) / 2
      const menu = row.querySelector('.nav-actions .nav-more').getBoundingClientRect()
      const paddingRight = parseFloat(getComputedStyle(row.querySelector('.nav-item')).paddingRight)
      return {
        diameter,
        rightGap: Math.round(row.getBoundingClientRect().right - ringRight),
        ringCenter: Math.round(box.left + box.width / 2),
        menuCenter: Math.round(menu.left + menu.width / 2),
        menuCoversRing: menu.left <= ringRight - diameter && menu.right >= ringRight,
        paddingRight,
        menuFits: row.getBoundingClientRect().right - menu.left <= paddingRight,
      }
    })
    const normal = await layout()
    assert.equal(normal.diameter, 10, 'The running ring uses a compact diameter')
    assert.equal(normal.rightGap + normal.diameter / 2, 22, 'The running ring shares the right-hand status slot')
    assert.equal(normal.menuCenter, normal.ringCenter, 'The action button shares the running ring slot')
    assert.ok(normal.menuCoversRing, 'The action button covers the running ring')
    await row.locator('.nav-item').hover()
    const hovered = await layout()
    assert.equal(hovered.diameter, normal.diameter, 'Showing the row actions keeps the running ring in place')
    assert.equal(hovered.rightGap, normal.rightGap, 'Showing the row actions keeps the running ring in place')
    assert.equal(hovered.ringCenter, normal.ringCenter, 'Showing the row actions keeps the running ring in place')
    assert.equal(hovered.menuCenter, normal.menuCenter, 'Showing the row actions keeps the running ring slot')
    assert.ok(hovered.menuCoversRing, 'The action button still covers the running ring on hover')
    assert.ok(hovered.paddingRight > normal.paddingRight && hovered.menuFits,
      'Hovering reserves room for the row actions without reserving it at rest')
    await delay(180)
    assert.equal(await status.evaluate(element => getComputedStyle(element).opacity), '0',
      'The action button replaces the visible running ring on hover')
  }
  await recent.locator('.nav-actions .nav-more').click()
  const renameAction = page.getByRole('menuitem', { name: 'Rename', exact: true })
  await renameAction.waitFor()
  await page.keyboard.press('Escape')
  await renameAction.waitFor({ state: 'hidden' })
  await sidebar.getByRole('button', { name: 'Filter recent conversations' }).click()
  await page.getByRole('menuitemradio', { name: 'In progress', exact: true }).click()
  await recent.waitFor()
  await sidebar.getByRole('button', { name: 'Filter recent conversations' }).click()
  await page.getByRole('menuitemradio', { name: 'All conversations', exact: true }).click()

  const queue = page.getByRole('region', { name: 'Queued messages' })
  await input.fill('Take this draft back')
  await input.press('Enter')
  await queue.getByText('Take this draft back', { exact: true }).waitFor()
  await queue.getByRole('button', { name: 'Return to composer' }).click()
  await queue.waitFor({ state: 'detached' })
  assert.equal(await input.innerText(), 'Take this draft back')
  assert.equal(calls.length, 1, 'Recalled input must never reach the model')

  await input.fill('Include the signed totals')
  await page.getByRole('button', { name: 'Send options', exact: true }).click()
  await page.getByRole('menuitem', { name: /^Guide the current turn/ }).click()
  await page.getByText(/Include the signed totals/).first().waitFor()
  assert.equal(calls.length, 1, 'Guidance must keep the current request and turn')

  await input.fill('Test the next turn')
  await input.press('Enter')
  await queue.getByText('Test the next turn', { exact: true }).waitFor()
  if (process.env.LINKSENSE_QUEUE_SCREENSHOT) {
    await input.fill('Check the export format')
    await page.getByRole('button', { name: 'Send options' }).click()
    const menu = page.locator('[data-trigger="running-message-menu"]')
    await menu.waitFor()
    const bounds = await menu.boundingBox()
    const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
    assert.ok(bounds.x >= 0 && bounds.y >= 0 &&
      bounds.x + bounds.width <= viewport.width && bounds.y + bounds.height <= viewport.height)
    await page.screenshot({ path: process.env.LINKSENSE_QUEUE_SCREENSHOT, animations: 'disabled' })
    await page.keyboard.press('Escape')
    await input.fill('')
  }
  completeWithTool(held)
  const firstReply = page.locator('.msg-assistant').filter({ hasText: 'Current turn complete' })
  const liveOutput = firstReply.locator('.work-details .msg-output-count')
  assert.equal(await firstReply.locator('.work-details .lucide-activity').count(), 0,
    'Completed work details do not add a leading wave icon')
  await liveOutput.getByText('21 chars', { exact: true }).waitFor()
  assert.equal(await liveOutput.locator('.sr-only').textContent(), 'Characters received in this reply · 21')
  const outputScreenshots = process.env.LINKSENSE_MESSAGE_OUTPUT_SCREENSHOTS
  if (outputScreenshots) {
    const nativeWindow = await app.browserWindow(page)
    const size = await nativeWindow.evaluate(win => win.getSize())
    await nativeWindow.evaluate(win => win.setSize(760, 620))
    await page.screenshot({ path: join(outputScreenshots, 'reply-streaming.png') })
    assert.ok(await liveOutput.evaluate(element => {
      const metrics = element.getBoundingClientRect()
      return metrics.left >= 0 && metrics.right <= window.innerWidth
    }))
    await nativeWindow.evaluate((win, size) => win.setSize(...size), size)
  }
  await sidebar.getByRole('button', { name: 'Resource library', exact: true }).click()
  finishFirstReply.resolve()
  await recent.locator('.nav-unread').waitFor()
  assert.equal(await recent.evaluate(row => {
    const dot = row.querySelector('.nav-unread').getBoundingClientRect()
    return Math.round(row.getBoundingClientRect().right - dot.left - dot.width / 2)
  }), 22, 'Unread and running states occupy the same slot')
  await projectTask.locator('.nav-unread').waitFor()
  await recent.locator('.nav-item').click()
  await recent.locator('.nav-unread').waitFor({ state: 'detached' })
  await projectTask.locator('.nav-unread').waitFor({ state: 'detached' })
  await page.getByText('Current turn complete', { exact: true }).waitFor()
  await stop.waitFor({ state: 'detached' })
  await page.getByText('Next turn complete', { exact: true }).waitFor()
  await stop.waitFor({ state: 'detached' })
  await queue.waitFor({ state: 'detached' })
  const firstOutput = firstReply.locator('.msg-output-count')
  await firstOutput.waitFor()
  assert.equal(await firstOutput.locator('.sr-only').textContent(), 'Output tokens this reply · 2')
  assert.ok(await firstOutput.evaluate(element => element.checkVisibility({ opacityProperty: true })),
    'The first reply keeps its token count visible after a later reply completes')
  await page.locator('.msg-assistant').filter({ hasText: 'Next turn complete' })
    .locator('.msg-output-count .sr-only').filter({ hasText: 'Output tokens this reply · 2' }).waitFor()
  assert.equal(await page.locator('.session-footer').count(), 0)
  if (outputScreenshots) await page.screenshot({ path: join(outputScreenshots, 'reply-completed.png') })
  assert.deepEqual(calls, [
    { model: 'fixture-deepseek', effort: 'low' },
    // A running Harness turn keeps its starting model and effort.
    { model: 'fixture-deepseek', effort: 'low' },
    { model: 'fixture-gpt', effort: 'high' },
  ])
  await permission.click()
  await page.getByRole('menuitemradio', { name: 'Read only', exact: true }).click()
  await permission.filter({ hasText: 'Read only' }).waitFor()
  await input.fill('Test Escape outside the composer')
  await send.click()
  for (let tries = 0; calls.length < 4 && tries < 80; tries++) await delay(100)
  assert.equal(calls.length, 4)
  await stop.waitFor()
  // The current read-only turn cannot be steered even if the next turn can.
  await permission.click()
  await page.getByRole('menuitemradio', { name: /^Full access/ }).click()
  await page.getByText('This turn · Read only / Next turn · Full access', { exact: true }).waitFor()
  assert.equal(await permission.locator('.pill-label').textContent(), 'Read only')
  await input.fill('Read-only follow-up')
  await page.getByRole('button', { name: 'Send options', exact: true }).click()
  assert.ok(await page.getByRole('menuitem', { name: /^Guide the current turn/ }).isDisabled())
  await page.getByRole('menuitem', { name: /^Queue for the next turn/ }).click()
  await queue.getByText('Read-only follow-up', { exact: true }).waitFor()
  await queue.getByRole('button', { name: 'Return to composer' }).click()
  await queue.waitFor({ state: 'detached' })
  await input.fill('')
  const shortcuts = page.getByRole('button', { name: 'Keyboard shortcuts', exact: true })
  await shortcuts.click()
  await page.getByRole('dialog', { name: 'Keyboard shortcuts', exact: true }).waitFor()
  await page.mouse.click(4, 4)
  await page.getByRole('dialog', { name: 'Keyboard shortcuts', exact: true }).waitFor({ state: 'hidden' })
  await shortcuts.click()
  await page.getByRole('dialog', { name: 'Keyboard shortcuts', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: 'Keyboard shortcuts', exact: true }).waitFor({ state: 'hidden' })
  assert.ok(await stop.isVisible(), 'Closing a dialog must not interrupt a task')
  await shortcuts.focus()
  await page.keyboard.press('Escape')
  await stop.waitFor({ state: 'detached' })
  await permission.filter({ hasText: 'Full access' }).waitFor()
  assert.equal(calls.length, 4, 'Stopping must not send another model request')

  const response = page.locator('.msg-assistant .md').filter({ hasText: 'Next turn complete' })
  const selectResponse = async () => {
    await response.evaluate(node => {
      node.scrollIntoView({ block: 'center' })
      const paragraph = node.querySelector('p')
      const selection = window.getSelection()
      const range = document.createRange()
      range.selectNodeContents(paragraph)
      selection.removeAllRanges()
      selection.addRange(range)
      node.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }))
    })
  }
  await input.fill('Keep the main draft')
  await selectResponse()
  const selection = page.locator('.message-selection-popup')
  await selection.getByRole('button', { name: 'Quote', exact: true }).click()
  await selection.locator('input').fill('Explain this later')
  await selection.locator('input').press('Enter')
  const quotation = page.locator('.quote-draft-row')
  await quotation.getByText('Next turn complete', { exact: true }).waitFor()
  assert.equal(await input.innerText(), 'Keep the main draft')
  await selectResponse()
  await selection.getByRole('button', { name: 'Ask in side chat', exact: true }).click()
  const side = page.getByRole('complementary', { name: 'Side chat', exact: true })
  const sideInput = side.getByRole('textbox', { name: 'Ask a quick question', exact: true })
  const composerQuote = side.locator('.side-chat-composer .sent-quote')
  await composerQuote.waitFor()
  await resize(1200, 540)
  const splitter = page.getByRole('separator', { name: 'Resize panel', exact: true })
  await splitter.press('End')
  await input.fill('/fixture-command-1')
  await checkCommandPopup({ stacked: true })
  await input.press('Escape')
  await input.fill('Keep the main draft')
  await splitter.dblclick()
  await resize(1200, 800)
  await sideInput.focus()
  await delay(180)
  const sideFocus = await side.locator('.side-chat-composer').evaluate(form => ({
    inputOutline: getComputedStyle(form.querySelector('[role="textbox"]')).outlineStyle,
    ring: getComputedStyle(form).boxShadow,
  }))
  assert.equal(sideFocus.inputOutline, 'none', 'The inner side-chat editor has no rectangular focus outline')
  assert.notEqual(sideFocus.ring, 'none', 'The outer side-chat composer shows the focus ring')
  const options = page.getByRole('listbox', { name: 'Workspace file mentions' })
  const chips = side.locator('.composer-mention-token')
  await sideInput.fill('What does the sample reply say? @sam')
  await options.getByRole('option', { selected: true }).filter({ hasText: 'samples' }).waitFor()
  await sideInput.press('Tab')
  await chips.first().waitFor()
  await page.keyboard.insertText('@sam')
  await options.getByRole('option', { selected: true }).filter({ hasText: 'samples' }).waitFor()
  await sideInput.press('ArrowRight')
  assert.match(await sideInput.innerText(), /@samples\/$/)
  await options.getByRole('option', { name: 'picked note.txt', exact: true }).waitFor({ state: 'attached' })
  const mentionList = await options.evaluate(list => ({
    height: list.closest('.composer-mention-panel').getBoundingClientRect().height,
    viewport: innerHeight, scrollable: list.scrollHeight > list.clientHeight,
  }))
  assert.ok(mentionList.height <= Math.min(320, mentionList.viewport * 0.42) + 1, 'The side-chat file picker uses the same height cap')
  assert.ok(mentionList.scrollable, 'Long file lists scroll inside the popup')
  await sideInput.press('ArrowUp')
  assert.equal(await options.getByRole('option', { selected: true }).innerText(), 'picked note.txt')
  assert.ok(await options.evaluate(list => list.scrollTop > 0), 'Keyboard selection scrolls the file picker')
  assert.ok(await page.getByRole('button', { name: 'Parent folder' }).isVisible(), 'The parent folder control stays visible')
  await options.getByRole('option').filter({ hasText: 'picked note.txt' }).click()
  await chips.nth(1).waitFor()
  assert.deepEqual(await chips.allTextContents(), ['samples/', 'picked note.txt'])
  assert.equal(await input.innerText(), 'Keep the main draft')
  await page.keyboard.insertText('and @samples/other.txt')
  await sideInput.press('Escape')
  await options.waitFor({ state: 'hidden' })
  await sideInput.press('Enter')
  await side.getByText('Isolated side reply', { exact: true }).waitFor()
  const firstSideTurn = side.locator('.side-chat-turn').first()
  await firstSideTurn.getByRole('button', { name: 'picked note.txt', exact: true }).waitFor()
  await firstSideTurn.getByRole('button', { name: 'other.txt', exact: true }).waitFor()
  assert.equal(await firstSideTurn.locator('.msg-user .bubble').textContent(),
    'What does the sample reply say? @samples/ picked note.txt and other.txt')
  // The streamed text can be visible before the turn has finished.
  const footer = firstSideTurn.locator('.msg-assistant .msg-response-footer')
  await footer.waitFor()
  assert.equal(await footer.count(), 1,
    'Side-chat replies use the main message footer')
  assert.equal(await firstSideTurn.locator('.msg-assistant .msg-actions [data-copy]').count(), 1,
    'Side-chat replies share the main chat copy action')
  await composerQuote.waitFor({ state: 'detached' })
  const sentSource = firstSideTurn.locator('.sent-quote')
  await sentSource.waitFor()
  assert.match(await sentSource.innerText(), /Next turn complete/)
  await sentSource.locator('summary').click()
  assert.equal(await sentSource.locator('.sent-quote-preview').evaluate(element =>
    getComputedStyle(element).display), 'none')
  assert.equal(await sentSource.locator('.sent-quote-label').innerText(), 'Quote')
  await sentSource.locator('summary').click()
  assert.match(JSON.stringify(sideInputs[0].input), /Next turn complete/)
  assert.match(JSON.stringify(sideInputs[0].input), /What does the sample reply say/)
  assert.match(JSON.stringify(sideInputs[0].input), /SELECTED_FIXTURE_CONTENT/)
  assert.match(JSON.stringify(sideInputs[0].input), /entries.*other\.txt/)
  assert.doesNotMatch(JSON.stringify(sideInputs[0].input), /NOT_SELECTED_CONTENT/)
  assert.equal(await chips.count(), 0)
  console.log('Side chat receives only picked references, with the main draft intact')
  const sideTools = sideInputs[0].tools ?? []
  const toolNames = sideTools.map(tool => tool.name || tool.type)
  assert.deepEqual(toolNames.filter(name => /shell_command|exec_command|apply_patch|web_search/.test(name)), [])
  // Codex can advertise ambient native MCP namespaces (for example ChatGPT's
  // mcp__node_repl) from the host installation; LinkSense-provided MCP tools
  // use the single-underscore mcp_<server>__<tool> form and must stay isolated.
  assert.deepEqual(sideTools.filter(tool => tool.name?.startsWith('mcp_') && !tool.name.startsWith('mcp__')).map(tool => tool.name),
    ['mcp_linksense_side_chat__send_to_main_chat'])
  assert.deepEqual(calls.at(-1), { model: 'fixture-gpt', effort: 'high' })
  await sideInput.fill('One short follow-up')
  await sideInput.press('Enter')
  await side.getByText('Isolated side reply', { exact: true }).nth(1).waitFor()
  assert.equal(await side.locator('.side-chat-composer .sent-quote').count(), 0)
  assert.equal(await side.locator('.side-chat-turn').nth(1).locator('.sent-quote').count(), 0)
  assert.match(JSON.stringify(sideInputs[1].input), /Isolated side reply/)
  assert.doesNotMatch(JSON.stringify(sideInputs[1].input), /SELECTED_FIXTURE_CONTENT/)
  await side.getByRole('button', { name: 'Bring to main chat', exact: true }).last().click()
  await side.waitFor()
  assert.deepEqual(await input.locator('.cm-line').allTextContents(),
    ['Keep the main draft', '', 'From side chat', 'Isolated side reply'])
  assert.equal(await input.evaluate(field => field === document.activeElement), true,
    'Bringing a side-chat reply back focuses the main composer')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('side-chat:ask')
    ipcMain.handle('side-chat:ask', () => { throw new Error('SIDE_CHAT_UNAVAILABLE') })
  })
  await sideInput.fill('Retry @picked')
  await options.getByRole('option').filter({ hasText: 'picked note.txt' }).click()
  await chips.first().waitFor()
  await sideInput.press('Enter')
  await side.locator('.side-chat-turn').nth(2).waitFor()
  await chips.first().waitFor()
  assert.equal(await chips.first().getAttribute('aria-label'), 'samples/picked note.txt', 'Failed sends restore the reference')
  await input.fill('Keep the main draft')
  await quotation.getByRole('button', { name: 'Remove quote' }).click()
  await quotation.waitFor({ state: 'detached' })

  await sidebar.getByRole('button', { name: 'Open settings', exact: true }).click()
  await page.getByRole('button', { name: 'General', exact: true }).click()
  assert.equal((await preference.innerText()).trim(), 'Queue for the next turn')
  await choosePreference('Guide the current turn')
  await page.waitForFunction(() => localStorage.getItem('linksense.running-message-action') === 'steer')
  await page.getByRole('button', { name: 'Back to app', exact: true }).click()
  const callsBeforeCommands = calls.length
  await input.fill('/')
  await allCommands.click()
  await slashCommands.getByRole('option', { name: 'model', exact: true }).waitFor()
  assert.equal(await slashCommands.getByRole('option', { name: /^compact(?:\s|$)/ }).count(), 0)
  await input.press('Escape')
  await slashCommands.waitFor({ state: 'hidden' })
  assert.equal(calls.length, callsBeforeCommands, 'Unsupported manual compaction never sends a request')
  console.log('Running status, queue, recall, native guidance and the default send preference passed')
  console.log('Live task controls saved the new model, effort and permissions for the next turn of a custom-provider task')
} finally {
  finishFirstReply.resolve()
  if (held && !held.writableEnded) held.end(sseResponse('Fixture ended'))
  server.closeAllConnections()
  server.close()
  try { await closeSmokeApp(app) } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
  }
}
