// Run after `pnpm --filter @linksense/desktop-next build`.
// Uses an isolated Claude Code config and a local fake Anthropic endpoint.
/* global window, document, localStorage */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import process from 'node:process'

const require = createRequire(import.meta.url)
const { _electron } = require(process.env.LINKSENSE_PLAYWRIGHT_MODULE || 'playwright')
const root = fileURLToPath(new URL('../', import.meta.url))
const directory = await mkdtemp(join(tmpdir(), 'linksense-context-gui-'))
const screenshotDirectory = process.env.LINKSENSE_CONTEXT_SCREENSHOT_DIR
if (screenshotDirectory) await mkdir(screenshotDirectory, { recursive: true })
const claudeBin = process.env.LINKSENSE_CLAUDE_BIN || join(homedir(), '.local', 'bin', 'claude')
assert.ok(existsSync(claudeBin), `Set LINKSENSE_CLAUDE_BIN to a Claude Code executable (${claudeBin} is missing)`)

const fixtureToken = 'fixture-token-for-context-test'
const fixtureKey = 'fixture-key-for-context-test'
const fakeUsage = { input_tokens: 12_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 }
const fakeOutput = [
  ['message_start', { type: 'message_start', message: {
    id: 'msg_context_fixture', type: 'message', role: 'assistant', model: 'claude-sonnet-4-5-20250929',
    content: [], stop_reason: null, stop_sequence: null, usage: fakeUsage,
  } }],
  ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello from isolated Claude' } }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }],
  ['message_stop', { type: 'message_stop' }],
].map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')

let receivedReference = false
const server = createServer(async (request, response) => {
  let body = ''
  for await (const chunk of request) body += chunk
  if (request.url === '/v1/messages/count_tokens') {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ input_tokens: 12_000 }))
    return
  }
  if (request.method === 'POST' && request.url?.startsWith('/v1/messages')) {
    receivedReference ||= body.includes('@notes/fixture.txt')
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' })
    response.end(fakeOutput)
    return
  }
  response.writeHead(404).end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')

const env = {
  ...process.env,
  LINKSENSE_DATA_DIR: directory,
  HOME: directory,
  USERPROFILE: directory,
  CLAUDE_CONFIG_DIR: join(directory, 'claude'),
  CODEX_HOME: join(directory, 'codex'),
  LINKSENSE_CLAUDE_BIN: claudeBin,
  LINKSENSE_CODEX_BIN: join(directory, 'missing-codex'),
  LINKSENSE_PI_BIN: join(directory, 'missing-pi'),
  LINKSENSE_DSH_BIN: join(directory, 'missing-dsh'),
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
  ANTHROPIC_AUTH_TOKEN: fixtureToken,
  ANTHROPIC_API_KEY: fixtureKey,
  ANTHROPIC_MODEL: 'claude-sonnet-4-5-20250929',
  ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-4-5-20250929',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
}
for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'LINKSENSE_CORE_BIN', 'LINKSENSE_AGENT_TRANSPORT']) {
  delete env[key]
}

let app
try {
  app = await _electron.launch({ executablePath: require('electron'), args: [root], env })
  let page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.locator('.task-welcome').waitFor()
  await page.evaluate(() => {
    localStorage.setItem('linksense.language', 'en-US')
    localStorage.setItem('linksense.providers.enabled', JSON.stringify({ claude: true }))
    localStorage.setItem('linksense.providers.default', 'claude')
  })
  await page.reload()
  const input = page.locator('.composer-command-input').getByRole('textbox')
  await input.waitFor()
  const cwd = await page.evaluate(async () => {
    const [task] = await window.linksense.request('task.list', { project_id: null })
    return (await window.linksense.request('task.context', { task_id: task.id })).cwd
  })
  assert.ok(cwd.startsWith(directory + '/') || cwd.startsWith('/private' + directory + '/'))
  await mkdir(join(cwd, 'notes'), { recursive: true })
  await writeFile(join(cwd, 'notes', 'fixture.txt'), 'Isolated file reference')
  await page.clock.install()
  await page.clock.pauseAt(new Date(Date.now() + 1000))
  await input.fill('Hello Claude context fixture @fixture')
  await page.keyboard.press('Enter')
  assert.match(await input.innerText(), /@fixture/, 'Enter during the search must not send the partial query')
  await page.clock.resume()
  await page.getByRole('option').filter({ hasText: 'fixture.txt' }).waitFor()
  await page.keyboard.press('Enter')
  await input.locator('.composer-mention-token').waitFor()
  await page.keyboard.press('Enter')
  await page.locator('.msg-assistant').filter({ hasText: 'Hello from isolated Claude' }).waitFor()
  const sentFile = page.locator('.msg-user .bubble').first().getByRole('button', { name: 'fixture.txt', exact: true })
  await sentFile.waitFor()
  assert.equal(await sentFile.getAttribute('title'), 'notes/fixture.txt')
  assert.ok(receivedReference, 'the picked path reached the isolated Claude service')
  assert.equal(await input.locator('.composer-mention-token').count(), 0)
  await input.fill('/')
  const slash = page.getByRole('listbox', { name: 'Agent skills and commands', exact: true })
  await slash.waitFor()
  const quickCommands = await slash.getByRole('option').allTextContents()
  for (const command of ['/compact', '/model', '/permissions', '/context', '/rename', '/resume', 'All commands']) {
    assert.ok(quickCommands.some(label => label.startsWith(command)), `${command} is in the quick command menu`)
  }
  await slash.getByRole('option', { name: 'All commands', exact: true }).click()
  const allCommands = await slash.getByRole('option').allTextContents()
  for (const command of [
    '/compact', '/model', '/permissions', '/context', '/rename', '/resume', '/skills', '/mcp',
    '/config', '/theme', '/add-dir', '/diff', '/clear', '/usage', '/autocompact',
  ]) {
    assert.ok(allCommands.some(label => label.startsWith(command)), `${command} is in the full command list`)
  }
  assert.ok(allCommands.length >= 30, 'The full command list includes native Claude Code commands')
  assert.equal(allCommands.some(label => label.includes('/clearreset')), false, 'Aliases remain separate from command names')
  await input.fill('')
  await page.keyboard.press('Escape')

  const runSlash = async (name, expectedDialog) => {
    await input.fill('/')
    await slash.waitFor()
    await slash.getByRole('option', { name: 'All commands', exact: true }).click()
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    await slash.getByRole('option', { name: new RegExp(`^${escaped}(?:\\s|$)`) }).click()
    await expectedDialog.waitFor()
    await page.keyboard.press('Escape')
    await expectedDialog.waitFor({ state: 'hidden' })
  }
  await runSlash('/context', page.getByRole('dialog', { name: 'Context', exact: true }))
  await runSlash('/model', page.locator('.mp'))
  await runSlash('/permissions', page.getByRole('menu').filter({ has: page.getByRole('menuitemradio') }))
  await runSlash('/rename', page.getByRole('dialog', { name: 'Rename chat', exact: true }))
  await runSlash('/resume', page.getByRole('dialog', { name: 'Search tasks, projects, and tools…', exact: true }))
  await input.fill('')
  await page.keyboard.press('Escape')

  const ring = page.locator('.context-usage-trigger')
  await ring.waitFor()
  const footerOrder = await page.locator('.composer-context-options').evaluate(element =>
    [...element.children].flatMap(child =>
      child.matches('.context-usage-trigger') ? ['context']
        : child.querySelector('.pill-model') ? ['model']
          : child.matches('.permission-menu') ? ['permission']
            : []))
  assert.deepEqual(footerOrder.slice(0, 3), ['context', 'model', 'permission'],
    'Context, model and permission controls keep their compact left-to-right order')
  const nativeWindow = await app.browserWindow(page)
  const windowSize = await nativeWindow.evaluate(win => win.getSize())
  await nativeWindow.evaluate(win => win.setSize(760, 620))
  const compactFooter = await page.locator('.composer-context-bar').evaluate(element => {
    const options = element.querySelector('.composer-context-options')
    const model = element.querySelector('.pill-model')
    const permission = element.querySelector('.permission-menu .pill')
    return {
      height: element.getBoundingClientRect().height,
      optionRows: new Set([...options.children].map(child =>
        Math.round(child.getBoundingClientRect().top + child.getBoundingClientRect().height / 2))).size,
      modelWidth: model.getBoundingClientRect().width,
      modelHeight: model.getBoundingClientRect().height,
      modelPadding: parseFloat(getComputedStyle(model).paddingLeft),
      modelLabelDisplay: getComputedStyle(model.querySelector('.pill-label')).display,
      modelEffortDisplay: model.querySelector('.mp-level')
        ? getComputedStyle(model.querySelector('.mp-level')).display : null,
      modelChevronDisplay: getComputedStyle(model.querySelector('.pill-chevron')).display,
      modelIconDisplay: getComputedStyle(model.querySelector('.pill-model-icon')).display,
      permissionWidth: permission.getBoundingClientRect().width,
      permissionHeight: permission.getBoundingClientRect().height,
      permissionPadding: parseFloat(getComputedStyle(permission).paddingLeft),
      permissionLabelDisplay: getComputedStyle(permission.querySelector('.pill-label')).display,
      permissionChevronDisplay: getComputedStyle(permission.querySelector('.pill-chevron')).display,
    }
  })
  assert.ok(compactFooter.height <= 29, 'Narrow composer controls stay on one row')
  assert.equal(compactFooter.optionRows, 1, 'Context, model and permission stay vertically aligned')
  assert.equal(compactFooter.modelWidth, 24)
  assert.equal(compactFooter.modelHeight, 24)
  assert.equal(compactFooter.modelPadding, 0)
  assert.equal(compactFooter.modelLabelDisplay, 'none')
  if (compactFooter.modelEffortDisplay !== null) assert.equal(compactFooter.modelEffortDisplay, 'none')
  assert.equal(compactFooter.modelChevronDisplay, 'none')
  assert.notEqual(compactFooter.modelIconDisplay, 'none')
  const model = page.locator('.composer-context-bar .pill-model')
  const permission = page.locator('.composer-context-bar .permission-menu .pill')
  await model.hover()
  assert.equal(await model.evaluate(button => button.getBoundingClientRect().width), 24,
    'Hovering keeps the compact model control icon-only')
  await model.click()
  const modelPopup = page.locator('.popover.mp')
  await modelPopup.waitFor()
  const openModel = await model.evaluate(button => ({
    width: button.getBoundingClientRect().width,
    label: getComputedStyle(button.querySelector('.pill-label')).display,
    chevron: getComputedStyle(button.querySelector('.pill-chevron')).display,
    icon: getComputedStyle(button.querySelector('.pill-model-icon')).display,
  }))
  assert.equal(openModel.width, 24)
  assert.equal(openModel.label, 'none')
  assert.equal(openModel.chevron, 'none')
  assert.notEqual(openModel.icon, 'none')
  await page.keyboard.press('Escape')
  await modelPopup.waitFor({ state: 'hidden' })
  assert.equal(compactFooter.permissionWidth, 24)
  assert.equal(compactFooter.permissionHeight, 24)
  assert.equal(compactFooter.permissionPadding, 0)
  assert.equal(compactFooter.permissionLabelDisplay, 'none')
  assert.equal(compactFooter.permissionChevronDisplay, 'none')
  await permission.hover()
  assert.equal(await permission.evaluate(button => button.getBoundingClientRect().width), 24,
    'Hovering keeps the compact permission control icon-only')
  await permission.click()
  await page.getByRole('menu').filter({ has: page.getByRole('menuitemradio') }).waitFor()
  const openPermission = await permission.evaluate(button => ({
    width: button.getBoundingClientRect().width,
    label: getComputedStyle(button.querySelector('.pill-label')).display,
    chevron: getComputedStyle(button.querySelector('.pill-chevron')).display,
  }))
  assert.deepEqual(openPermission, { width: 24, label: 'none', chevron: 'none' },
    'Opening the permission menu keeps the compact icon-only control')
  await page.keyboard.press('Escape')
  await page.getByRole('menu').filter({ has: page.getByRole('menuitemradio') }).waitFor({ state: 'hidden' })
  await nativeWindow.evaluate((win, size) => win.setSize(...size), windowSize)
  assert.match(await ring.getAttribute('aria-label'), /^Context /)
  await ring.click()
  const dialog = page.getByRole('dialog', { name: 'Context', exact: true })
  await dialog.waitFor()
  await dialog.getByText(/used$/).waitFor()
  assert.match(await dialog.locator('.context-usage-overview').innerText(), /\/ 200k/)
  for (const label of ['System tools', 'Skills', 'Free space', 'System tools (deferred)']) {
    await dialog.getByText(label, { exact: true }).first().waitFor()
  }
  const deferred = dialog.locator('.context-usage-row').filter({ hasText: 'System tools (deferred)' })
  assert.match(await deferred.innerText(), /—/)

  const skillsGroup = dialog.locator('details.context-usage-group').filter({ hasText: 'Skills' }).first()
  await skillsGroup.locator('summary').click()
  await skillsGroup.getByText('Built-in', { exact: true }).first().waitFor()

  const compactionMenu = dialog.locator('.context-compaction-menu')
  const compactionTrigger = compactionMenu.locator('button')
  await compactionTrigger.click()
  const menu = page.getByRole('menu').filter({ has: page.getByRole('menuitemradio') })
  await menu.waitFor()
  const options = menu.getByRole('menuitemradio')
  assert.deepEqual(await options.allTextContents(), ['Auto', '1M', '500k', '400k', '300k', '200k', '100k'])
  await menu.getByRole('menuitemradio', { name: '100k', exact: true }).click()
  await compactionTrigger.getByText('100k', { exact: true }).waitFor()
  await dialog.waitFor()
  await dialog.getByText('Compacts around 67k', { exact: true }).waitFor()
  await page.waitForFunction(() => document.querySelector('.context-usage-overview')?.textContent?.includes('/ 100k'))
  await menu.waitFor({ state: 'hidden' })
  await compactionTrigger.click()
  assert.equal(await page.getByRole('menuitemradio', { name: '100k', exact: true }).getAttribute('aria-checked'), 'true')
  await page.keyboard.press('Escape')

  if (screenshotDirectory) {
    await page.screenshot({ path: join(screenshotDirectory, 'context-claude.png'), animations: 'disabled' })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.screenshot({ path: join(screenshotDirectory, 'context-claude-dark.png'), animations: 'disabled' })
    await page.emulateMedia({ colorScheme: 'light' })
  }
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(errors.length, 0, errors.join('\n'))

  await app.close()
  app = await _electron.launch({ executablePath: require('electron'), args: [root], env })
  page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  await page.locator('.nav-task-row').first().waitFor()
  await page.locator('.nav-task-row').first().locator('.nav-item').click()
  await page.locator('.msg-assistant').filter({ hasText: 'Hello from isolated Claude' }).waitFor()
  await page.locator('.context-usage-trigger').waitFor()
  await page.locator('.context-usage-trigger').click()
  const restored = page.getByRole('dialog', { name: 'Context', exact: true })
  await restored.waitFor()
  await restored.locator('.context-compaction-trigger').getByText('100k', { exact: true }).waitFor()
  await restored.getByText('Compacts around 67k', { exact: true }).waitFor()
  await page.keyboard.press('Escape')

  const reply = page.locator('.msg-assistant').filter({ hasText: 'Hello from isolated Claude' }).last()
  await reply.hover()
  await reply.getByRole('button', { name: 'Ask in side chat', exact: true }).click()
  const side = page.locator('.side-chat-composer')
  const question = side.getByRole('textbox', { name: 'Ask a quick question' })
  const refs = side.locator('.composer-mention-token')
  await question.fill('@notes')
  const mentionList = page.getByRole('listbox', { name: 'Workspace file mentions' })
  await mentionList.getByRole('option', { selected: true }).filter({ hasText: 'notes' }).waitFor()
  await question.press('Tab')
  await refs.first().waitFor()
  await page.keyboard.insertText('@fixture')
  await mentionList.getByRole('option').filter({ hasText: 'fixture.txt' }).waitFor()
  await question.press('Enter')
  await refs.nth(1).waitFor()
  assert.deepEqual(await refs.allTextContents(), ['notes/', 'fixture.txt'])
  await question.press('Backspace')
  await question.press('Backspace')
  assert.deepEqual(await refs.allTextContents(), ['notes/'])
  await question.press('ControlOrMeta+z')
  await refs.nth(1).waitFor()
  assert.equal(await page.locator('.composer-area .composer-mention-token').count(), 0)

  const mainInput = page.locator('.composer-area .composer-command-input').getByRole('textbox')
  const messageCount = await page.locator('.chat-workspace .msg').count()
  await page.evaluate(() => localStorage.removeItem('linksense.recent-commands.claude'))
  await mainInput.fill('/')
  await page.getByRole('option', { name: /^\/compact(?:\s|$)/, selected: true }).waitFor()
  await mainInput.press('Enter')
  const compacted = page.locator('.thread').getByText('Context compacted', { exact: true })
  await compacted.waitFor({ timeout: 5000 })
  assert.equal(await page.locator('.chat-workspace .msg').count(), messageCount)
  await page.reload()
  await page.locator('.nav-task-row').first().locator('.nav-item').click()
  await compacted.waitFor()

  console.log(JSON.stringify({ passed: true, directory, checks: [
    'Claude main and side chat file and folder mentions, removal, undo and draft isolation',
    'manual Claude compaction appears in the thread and is restored after reload',
    'Claude context categories and deferred rows',
    'expandable skills with translated sources',
    'nested auto-compact menu stays inside the context popover',
    '100k compaction window updates the live threshold',
    'context settings restore after app restart',
  ] }))
} finally {
  server.closeAllConnections()
  server.close()
  const timeout = app && setTimeout(() => app.process().kill('SIGKILL'), 9000)
  try { await app?.close() } finally {
    clearTimeout(timeout)
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
  }
}
