// Run after `pnpm --filter @linksense/desktop-next build`.
// Uses an isolated Claude Code config and a local fake Anthropic endpoint.
/* global window, document, localStorage */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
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

const server = createServer(async (request, response) => {
  let body = ''
  for await (const chunk of request) body += chunk
  if (request.url === '/v1/messages/count_tokens') {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ input_tokens: 12_000 }))
    return
  }
  if (request.method === 'POST' && request.url?.startsWith('/v1/messages')) {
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
  const input = page.locator('.composer-area textarea')
  await input.waitFor()
  await input.fill('Hello Claude context fixture')
  await page.locator('.composer .send:not(.stop)').click()
  await page.locator('.msg-assistant').filter({ hasText: 'Hello from isolated Claude' }).waitFor()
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

  console.log(JSON.stringify({ passed: true, directory, checks: [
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
