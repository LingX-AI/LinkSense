// Run after `pnpm --filter @linksense/desktop-next build`.
// Uses an isolated Claude Code config and a local fake Anthropic endpoint to verify
// Regenerate keeps every previous reply reachable from the bottom pager.
/* global localStorage, window */
import assert from 'node:assert/strict'
import { closeSmokeApp } from './close-smoke-app.mjs'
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
const directory = await mkdtemp(join(tmpdir(), 'linksense-versions-gui-'))
const screenshotDirectory = process.env.LINKSENSE_VERSIONS_SCREENSHOT_DIR
if (screenshotDirectory) await mkdir(screenshotDirectory, { recursive: true })
const claudeBin = process.env.LINKSENSE_CLAUDE_BIN || join(homedir(), '.local', 'bin', 'claude')
assert.ok(existsSync(claudeBin), `Set LINKSENSE_CLAUDE_BIN to a Claude Code executable (${claudeBin} is missing)`)

const fixtureKey = 'fixture-key-for-versions-test'
const initialPrompt = 'Please summarize the release markers for the archive fixture.'
const followUpPrompt = 'Now list the follow-up marker for the archive fixture.'
const markers = [
  'VERSION_ONE_MARKER',
  'VERSION_TWO_MARKER',
  'VERSION_THREE_MARKER',
  'VERSION_FOUR_MARKER',
]
const requests = []
let initialCalls = 0

function anthropicReply(text, index) {
  const usage = { input_tokens: 12_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 8 }
  return [
    ['message_start', { type: 'message_start', message: {
      id: 'msg_versions_' + index, type: 'message', role: 'assistant', model: 'claude-sonnet-4-5-20250929',
      content: [], stop_reason: null, stop_sequence: null, usage,
    } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 8 } }],
    ['message_stop', { type: 'message_stop' }],
  ].map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')
}

const server = createServer(async (request, response) => {
  let body = ''
  for await (const chunk of request) body += chunk
  if (request.url === '/v1/messages/count_tokens') {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ input_tokens: 12_000 }))
    return
  }
  if (request.method === 'POST' && request.url?.startsWith('/v1/messages')) {
    requests.push(body)
    const index = requests.length
    let text
    if (body.includes(followUpPrompt)) text = markers[3]
    else if (body.includes(initialPrompt)) {
      initialCalls += 1
      text = markers[Math.min(initialCalls - 1, 2)]
    } else {
      text = markers[Math.min(index - 1, 3)]
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' })
    response.end(anthropicReply(text, index))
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
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
}
for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'LINKSENSE_CORE_BIN', 'LINKSENSE_AGENT_TRANSPORT']) {
  delete env[key]
}

async function launch() {
  const application = await _electron.launch({ executablePath: require('electron'), args: [root], env })
  const page = await application.firstWindow()
  page.setDefaultTimeout(20_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  return { application, page, errors }
}

const versionsOf = async message => {
  const pager = message.locator('.msg-version-pager')
  await pager.waitFor()
  return (await pager.locator('.msg-version-count').textContent())?.trim()
}
const assistantWith = (page, marker) => page.locator('.msg-assistant').filter({ hasText: marker })
const clickPager = async (message, label) => message.getByRole('button', { name: label, exact: true }).click()

let app
try {
  let session = await launch()
  app = session.application
  let { page, errors } = session
  await page.locator('.task-welcome').waitFor()
  await page.evaluate(({ port, key }) => {
    localStorage.setItem('linksense.language', 'en-US')
    localStorage.setItem('linksense.next-step-suggestions', 'false')
    localStorage.setItem('linksense.providers.enabled', JSON.stringify({ claude: true }))
    localStorage.setItem('linksense.providers.default', 'claude')
    return window.linksense.saveModelProviders({ activeId: 'fixture', providers: [{
      id: 'fixture', name: 'Fixture', baseUrl: 'http://127.0.0.1:' + port + '/v1',
      protocol: 'anthropic-messages', anthropicAuth: 'api-key', apiKey: key,
      defaultModel: 'claude-sonnet-4-5-20250929',
      models: [{ id: 'claude-sonnet-4-5-20250929', name: 'Claude Sonnet 4.5', contextWindow: 200000 }],
    }] })
  }, { port: server.address().port, key: fixtureKey })
  await page.reload()
  const input = page.locator('.composer-command-input').getByRole('textbox')
  const send = page.locator('.composer .send:not(.stop)')
  await input.waitFor()

  const observeComposer = async () => {
    const height = await page.locator('.composer').evaluate(element => element.getBoundingClientRect().height)
    await page.evaluate(() => {
      window.__composerHintLog = []
      const composer = document.querySelector('.composer')
      const log = () => window.__composerHintLog.push({
        hints: [...composer.querySelectorAll('.composer-hint')].map(element => element.textContent?.trim() ?? ''),
        height: composer.getBoundingClientRect().height,
      })
      const observer = new MutationObserver(log)
      observer.observe(composer, { childList: true, subtree: true, characterData: true })
      window.__composerHintObserver = observer
      log()
    })
    return height
  }
  const finishComposerObservation = async baseHeight => {
    await page.waitForTimeout(700)
    const log = await page.evaluate(() => {
      window.__composerHintObserver.disconnect()
      return window.__composerHintLog
    })
    assert.ok(log.length > 0, 'Composer mutations were observed')
    for (const entry of log) {
      assert.equal(entry.hints.some(text => /Starting|disconnected|正在启动|未连接/i.test(text)), false,
        'Transient agent lifecycle status must not appear in the composer: ' + JSON.stringify(entry.hints))
      assert.ok(Math.abs(entry.height - baseHeight) <= 2,
        `Composer height must stay stable without hint-driven jumps (${baseHeight} -> ${entry.height}): ${JSON.stringify(log)}`)
    }
  }

  const firstSendHeight = await observeComposer()
  await input.fill(initialPrompt)
  await send.click()
  const firstReply = assistantWith(page, markers[0])
  await firstReply.waitFor()
  await finishComposerObservation(firstSendHeight)
  assert.equal(await firstReply.locator('.msg-version-pager').count(), 0, 'A fresh reply has no pager')

  await firstReply.hover()
  const retryHeight = await observeComposer()
  await firstReply.getByRole('button', { name: 'Retry response', exact: true }).click()
  const secondReply = assistantWith(page, markers[1])
  await secondReply.waitFor()
  await finishComposerObservation(retryHeight)
  assert.equal(await versionsOf(secondReply), '2 / 2', 'Regenerate shows both versions with the newest selected')
  assert.equal(await assistantWith(page, markers[0]).count(), 0, 'Only the selected version is rendered')

  await clickPager(secondReply, 'Previous version')
  await assistantWith(page, markers[0]).waitFor()
  assert.equal(await versionsOf(assistantWith(page, markers[0])), '1 / 2')
  assert.equal(await assistantWith(page, markers[1]).count(), 0, 'The newer reply hides while reviewing the previous one')
  assert.equal(await assistantWith(page, markers[0]).getByRole('button', { name: 'Retry response', exact: true }).count(), 0,
    'Regenerating an older archived reply is not offered')
  await clickPager(assistantWith(page, markers[0]), 'Next version')
  await assistantWith(page, markers[1]).waitFor()

  await assistantWith(page, markers[1]).hover()
  await assistantWith(page, markers[1]).getByRole('button', { name: 'Retry response', exact: true }).click()
  await assistantWith(page, markers[2]).waitFor()
  const thirdReply = assistantWith(page, markers[2])
  assert.equal(await versionsOf(thirdReply), '3 / 3', 'Repeated regenerates accumulate pages')

  await clickPager(thirdReply, 'Previous version')
  await assistantWith(page, markers[1]).waitFor()
  assert.equal(await versionsOf(assistantWith(page, markers[1])), '2 / 3')
  await clickPager(assistantWith(page, markers[1]), 'Previous version')
  await assistantWith(page, markers[0]).waitFor()
  assert.equal(await versionsOf(assistantWith(page, markers[0])), '1 / 3')
  await clickPager(assistantWith(page, markers[0]), 'Next version')
  await assistantWith(page, markers[1]).waitFor()
  await clickPager(assistantWith(page, markers[1]), 'Next version')
  await assistantWith(page, markers[2]).waitFor()
  assert.equal(await versionsOf(assistantWith(page, markers[2])), '3 / 3')
  assert.equal(requests.slice(1, 3).some(body => body.includes(markers[0]) || body.includes(markers[1])), false,
    'Archived replies never return to the agent prompt')

  if (screenshotDirectory) {
    await page.screenshot({ path: join(screenshotDirectory, 'versions-pager.png'), animations: 'disabled' })
    await assistantWith(page, markers[2]).hover()
    await clickPager(assistantWith(page, markers[2]), 'Previous version')
    await assistantWith(page, markers[1]).waitFor()
    await page.screenshot({ path: join(screenshotDirectory, 'versions-previous.png'), animations: 'disabled' })
    await clickPager(assistantWith(page, markers[1]), 'Next version')
    await assistantWith(page, markers[2]).waitFor()
  }
  assert.equal(errors.length, 0, errors.join('\n'))

  await closeSmokeApp(app)
  app = undefined
  session = await launch()
  app = session.application
  page = session.page
  errors = session.errors
  await page.locator('.nav-task-row').first().waitFor()
  await page.locator('.nav-task-row').first().locator('.nav-item').click()
  const restored = assistantWith(page, markers[2])
  await restored.waitFor()
  assert.equal(await versionsOf(restored), '3 / 3', 'Version history survives an app restart')
  await clickPager(restored, 'Previous version')
  await assistantWith(page, markers[1]).waitFor()
  await clickPager(assistantWith(page, markers[1]), 'Previous version')
  await assistantWith(page, markers[0]).waitFor()
  await clickPager(assistantWith(page, markers[0]), 'Next version')
  await assistantWith(page, markers[1]).waitFor()
  await clickPager(assistantWith(page, markers[1]), 'Next version')
  await assistantWith(page, markers[2]).waitFor()

  const followInput = page.locator('.composer-command-input').getByRole('textbox')
  await followInput.click()
  await page.keyboard.press('Meta+A')
  await page.keyboard.press('Backspace')
  await followInput.pressSequentially(followUpPrompt, { delay: 5 })
  await page.waitForFunction(expected => {
    const editor = document.querySelector('.composer-command-input [role="textbox"]')
    return editor?.textContent?.trim() === expected && !document.querySelector('.composer .send:not(.stop)')?.disabled
  }, followUpPrompt)
  await page.locator('.composer .send:not(.stop)').click()
  const followReply = assistantWith(page, markers[3])
  await followReply.waitFor()
  const followRequest = requests.at(-1)
  assert.ok(followRequest?.includes(followUpPrompt), 'Follow-up reaches the model')
  assert.ok(followRequest.includes(markers[2]), 'The active latest reply stays in the conversation context')
  for (const marker of markers.slice(0, 2)) {
    assert.equal(followRequest.includes(marker), false, `${marker} is kept out of the active conversation`)
  }
  const priorReply = assistantWith(page, markers[2])
  assert.equal(await versionsOf(priorReply), '3 / 3', 'Pager remains available after a newer turn is added')
  await clickPager(priorReply, 'Previous version')
  await assistantWith(page, markers[1]).waitFor()
  await clickPager(assistantWith(page, markers[1]), 'Previous version')
  await assistantWith(page, markers[0]).waitFor()
  await clickPager(assistantWith(page, markers[0]), 'Next version')
  await assistantWith(page, markers[1]).waitFor()
  await clickPager(assistantWith(page, markers[1]), 'Next version')
  await assistantWith(page, markers[2]).waitFor()
  assert.equal(errors.length, 0, errors.join('\n'))

  console.log(JSON.stringify({ passed: true, checks: [
    'Regenerate preserves the previous reply behind a bottom pager',
    'Repeated regenerates accumulate pages and switch in both directions',
    'Archived replies survive restart but never return to the active model context',
    'The pager stays available after a later follow-up turn',
  ] }))
} finally {
  server.closeAllConnections()
  server.close()
  try { await closeSmokeApp(app) } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
  }
}
