// Real-user acceptance against the installed app with the real Claude Code runtime.
// Only the Anthropic model endpoint is a local deterministic SSE fixture.
/* global localStorage, window, document, getComputedStyle */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { closeSmokeApp } from './close-smoke-app.mjs'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import process from 'node:process'

const require = createRequire(import.meta.url)
const { _electron } = require(process.env.LINKSENSE_PLAYWRIGHT_MODULE || 'playwright')
const executablePath = resolve(process.env.LINKSENSE_EXECUTABLE || '/Applications/LinkSense.app/Contents/MacOS/LinkSense')
assert.ok(existsSync(executablePath), `Installed executable is missing: ${executablePath}`)
const claudeBin = process.env.LINKSENSE_CLAUDE_BIN || join(homedir(), '.local', 'bin', 'claude')
assert.ok(existsSync(claudeBin), `Real Claude Code runtime is missing: ${claudeBin}`)
const screenshots = process.env.LINKSENSE_REAL_USER_SCREENSHOTS
if (screenshots) await mkdir(screenshots, { recursive: true })

const root = await mkdtemp(join(tmpdir(), 'linksense-real-user-'))
const directory = join(root, 'Profile')
const projectPath = join(root, 'Q4 Launch')
await mkdir(directory, { recursive: true })
await mkdir(projectPath, { recursive: true })
await writeFile(join(projectPath, 'report.md'), [
  '# Q4 Launch Report',
  '',
  '| Milestone | Owner | Status |',
  '| --- | --- | --- |',
  '| Beta | Mina | Ready |',
  '| Launch | Arjun | On track |',
  '',
  'The approved launch budget is 120 credits.',
  '',
].join('\n'))
await writeFile(join(projectPath, 'notes.txt'), 'Launch checklist: beta, pricing, support handoff.\n')

const prompts = {
  plan: 'Plan the Q4 launch summary from the project notes.',
  budget: 'Add the budget note to the launch summary.',
  timeline: 'Add the timeline risk to the launch summary.',
  stopped: 'Start a long response that I will stop.',
  afterStop: 'After stopping, summarize the next step.',
  side: 'What changed in the launch report?',
  file: 'Summarize the report file with a mention.',
  scratch: 'Scratch task for cleanup.',
}
const markers = {
  v1: 'LAUNCH_SUMMARY_V1',
  v2: 'LAUNCH_SUMMARY_V2',
  budget: 'BUDGET_NOTE_REPLY_OK',
  timeline: 'TIMELINE_RISK_REPLY_OK',
  afterStop: 'AFTER_STOP_REPLY_OK',
  side: 'SIDE_CHAT_REPLY_OK',
  file: 'FILE_REPLY_OK',
  scratch: 'SCRATCH_REPLY_OK',
}

function anthropicReply(text, index) {
  const usage = { input_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 12 }
  return [
    ['message_start', { type: 'message_start', message: {
      id: 'msg_real_user_' + index, type: 'message', role: 'assistant', model: 'claude-sonnet-4-5-20250929',
      content: [], stop_reason: null, stop_sequence: null, usage,
    } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 12 } }],
    ['message_stop', { type: 'message_stop' }],
  ].map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')
}

function lastUserText(payload) {
  const messages = Array.isArray(payload?.messages) ? payload.messages : []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role !== 'user') continue
    const content = messages[index].content
    if (typeof content === 'string') return content
    if (Array.isArray(content)) return content.filter(block => block?.type === 'text').map(block => block.text).join('\n')
  }
  return ''
}

function writeReply(response, text, index) {
  if (response.destroyed || response.writableEnded) return
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' })
  response.end(anthropicReply(text, index))
}

let planCalls = 0
let replyIndex = 0
const requestLog = []
const holds = new Map()

const server = createServer(async (request, response) => {
  if (request.url === '/v1/messages/count_tokens') {
    for await (const _chunk of request) { /* drain */ }
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ input_tokens: 1000 }))
    return
  }
  if (request.method !== 'POST' || !request.url?.startsWith('/v1/messages')) {
    response.writeHead(404).end()
    return
  }
  let raw = ''
  for await (const chunk of request) raw += chunk
  let payload
  try { payload = JSON.parse(raw) } catch { response.writeHead(400).end(); return }
  const lastUser = lastUserText(payload)
  requestLog.push(lastUser.slice(0, 160))
  const index = ++replyIndex

  if (lastUser.includes(prompts.side)) { writeReply(response, markers.side, index); return }
  if (lastUser.includes(prompts.file)) { writeReply(response, `${markers.file}\n\n[Open the launch report](report.md)`, index); return }
  if (lastUser.includes(prompts.scratch)) { writeReply(response, markers.scratch, index); return }
  if (lastUser.includes(prompts.afterStop)) { writeReply(response, markers.afterStop, index); return }
  if (lastUser.includes(prompts.timeline)) { writeReply(response, markers.timeline, index); return }
  if (lastUser.includes(prompts.plan)) {
    planCalls += 1
    if (planCalls === 1) {
      const text = `## Launch summary\n\n${markers.v1}\n\nThe launch plan is on track with beta ready.\n\n\`\`\`text\nbudget: 120 credits\n\`\`\``
      // Delay the first token so the user can see the outer responding shimmer.
      await delay(1100)
      writeReply(response, text, index)
    } else {
      await delay(250)
      writeReply(response, `## Launch summary\n\n${markers.v2}\n\n| Milestone | Owner |\n| --- | --- |\n| Beta | Mina |\n\n[Open the launch report](report.md)`, index)
    }
    return
  }
  // A continued Claude session wraps earlier turns in a <handoff> block, so the
  // specific prompts above are matched before the ones that intentionally hold.
  if (lastUser.includes(prompts.budget) || lastUser.includes(prompts.stopped)) {
    const key = lastUser.includes(prompts.budget) ? prompts.budget : prompts.stopped
    holds.set(key, { response, index })
    response.on('close', () => {
      if (holds.get(key)?.response === response) holds.delete(key)
    })
    return
  }
  writeReply(response, 'GENERIC_FIXTURE_OK', index)
})

function releaseHold(key, text) {
  const held = holds.get(key)
  assert.ok(held, `No held response for ${key}`)
  holds.delete(key)
  writeReply(held.response, text, held.index)
}

const env = {
  ...process.env,
  LINKSENSE_DATA_DIR: directory,
  HOME: directory,
  USERPROFILE: directory,
  CLAUDE_CONFIG_DIR: join(root, 'claude'),
  CODEX_HOME: join(root, 'codex'),
  LINKSENSE_CLAUDE_BIN: claudeBin,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
}
for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'LINKSENSE_AGENT_TRANSPORT', 'LINKSENSE_CORE_BIN',
  'LINKSENSE_CODEX_BIN', 'LINKSENSE_PI_BIN', 'LINKSENSE_DSH_BIN', 'LINKSENSE_COMPUTER_BIN']) {
  delete env[key]
}
for (const name of ['CODEX', 'PI', 'DSH']) env[`LINKSENSE_${name}_BIN`] = join(root, 'not-installed')

const metrics = {}
const cases = []
const pageErrors = []
const consoleErrors = []
let app
let observedPage

function recordCase(id, title, extra = {}) {
  cases.push({ id, title, status: 'passed', ...extra })
  console.log(`PASS ${id}. ${title}`)
}

async function launch(label) {
  const started = performance.now()
  app = await _electron.launch({ executablePath, args: [], env, timeout: 60_000 })
  const page = await app.firstWindow()
  observedPage = page
  page.setDefaultTimeout(25_000)
  page.on('pageerror', error => pageErrors.push(`${label}: ${error.message}`))
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(`${label}: ${message.text()}`) })
  return { page, launchMs: Math.round(performance.now() - started) }
}

async function installPageObservers(page) {
  await page.evaluate(() => {
    window.__longTasks = []
    try {
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) window.__longTasks.push(Math.round(entry.duration))
      }).observe({ type: 'longtask', buffered: true })
    } catch { /* longtask observer is optional */ }
  })
}

const reply = (page, marker) => page.locator('.msg-assistant.status-done').filter({ hasText: marker })
const mainInput = page => page.locator('.composer-area .composer-command-input [role="textbox"]')
const sendButton = page => page.locator('.composer .send:not(.stop)')
const stopButton = page => page.locator('.composer .send.stop')
const sidebar = page => page.locator('.sidebar')
const snapshot = async (page, name) => {
  if (screenshots) await page.screenshot({ path: join(screenshots, name), animations: 'disabled' })
}

async function waitHeld(key, timeout = 15_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (holds.has(key)) return
    await delay(40)
  }
  throw new Error(`Model request for ${key} did not reach the fixture server`)
}

try {
  await mkdir(directory, { recursive: true })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port

  // ---- Case 1: clean launch and sidebar shell ----
  let { page, launchMs } = await launch('first')
  await installPageObservers(page)
  await page.locator('.task-welcome').waitFor({ timeout: 30_000 })
  metrics.coldLaunchMs = launchMs
  metrics.welcomeReadyMs = Math.round(performance.now())
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true)
  assert.equal(await page.locator('.task-welcome').count(), 1)
  await page.locator('.sidebar-titlebar .sidebar-toggle').click()
  await page.locator('.sidebar.collapsed').waitFor()
  await page.waitForFunction(() => Math.round(document.querySelector('.sidebar')?.getBoundingClientRect().width ?? -1) === 0)
  await page.locator('.main-titlebar:visible .sidebar-toggle').click()
  await page.locator('.sidebar:not(.collapsed)').waitFor()
  await page.waitForFunction(() => (document.querySelector('.sidebar')?.getBoundingClientRect().width ?? 0) > 0)
  recordCase(1, '冷启动进入欢迎页，侧栏折叠/展开正常', { coldLaunchMs: metrics.coldLaunchMs })

  // ---- Fixture provider/project setup ----
  const project = await page.evaluate(async ({ port, projectPath }) => {
    localStorage.setItem('linksense.language', 'en-US')
    localStorage.setItem('linksense.next-step-suggestions', 'false')
    localStorage.setItem('linksense.providers.enabled', JSON.stringify({ claude: true }))
    localStorage.setItem('linksense.providers.default', 'claude')
    await window.linksense.saveModelProviders({
      activeId: 'fixture',
      providers: [{
        id: 'fixture', name: 'Fixture', baseUrl: 'http://127.0.0.1:' + port + '/v1',
        protocol: 'anthropic-messages', anthropicAuth: 'api-key', apiKey: 'fixture-key',
        defaultModel: 'claude-sonnet-4-5-20250929',
        models: [{ id: 'claude-sonnet-4-5-20250929', name: 'Claude Sonnet 4.5', contextWindow: 200000 }],
      }],
    })
    return window.linksense.request('project.create', { name: 'Q4 Launch', path: projectPath })
  }, { port, projectPath })
  assert.ok(project.id)
  await page.reload()
  await installPageObservers(page)
  await page.locator('.task-welcome').waitFor({ timeout: 30_000 })

  // ---- Case 2: settings theme + language + queue preference ----
  const openSettings = async () => sidebar(page).getByRole('button', { name: 'Open settings', exact: true }).click()
  await openSettings()
  await page.getByRole('button', { name: 'Appearance', exact: true }).click()
  await page.locator('.settings-themes label').filter({ hasText: 'Dark' }).click()
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  const darkBackground = await page.locator('body').evaluate(element => getComputedStyle(element).backgroundColor)
  assert.notEqual(darkBackground, 'rgb(255, 255, 255)', 'Dark theme changes the app surface')
  await page.getByRole('button', { name: 'General', exact: true }).click()
  await page.locator('button.settings-language-select').click()
  await page.getByRole('option', { name: '简体中文', exact: true }).click()
  await page.waitForFunction(() => document.documentElement.lang === 'zh-CN')
  await page.locator('button.settings-language-select').click()
  await page.getByRole('option', { name: 'English', exact: true }).click()
  await page.waitForFunction(() => document.documentElement.lang === 'en-US')
  const preference = page.getByLabel('Follow-ups during a run')
  await preference.click()
  await page.getByRole('option', { name: 'Queue for the next turn', exact: true }).click()
  await page.waitForFunction(() => localStorage.getItem('linksense.running-message-action') === 'queue')
  await snapshot(page, '01-settings-dark.png')
  await page.getByRole('button', { name: 'Back to app', exact: true }).click()
  await page.locator('.task-welcome').waitFor()
  recordCase(2, '设置页：深色主题、简中/英文切换、运行中追问排队偏好均生效')

  // ---- Case 3: project selection, permission full access, local Claude task ----
  const permission = page.locator('.permission-menu > button')
  await permission.click()
  await page.getByRole('menuitemradio', { name: 'Full access', exact: true }).click()
  await permission.filter({ hasText: 'Full access' }).waitFor()
  const picker = page.locator('.project-picker-trigger')
  await picker.click()
  await page.getByRole('option').filter({ hasText: 'Q4 Launch' }).click()
  await page.locator('.project-picker-trigger').filter({ hasText: 'Q4 Launch' }).waitFor()
  const input = mainInput(page)
  const send = sendButton(page)
  await input.click()
  await input.fill(prompts.plan)
  const planStarted = performance.now()
  await send.click()
  await stopButton(page).waitFor()
  // The outer responding status uses the shimmer effect while waiting for the model.
  const shimmer = page.locator('.msg-assistant .shimmer').first()
  await shimmer.waitFor()
  metrics.firstShimmerMs = Math.round(performance.now() - planStarted)
  const shimmerText = (await shimmer.innerText()).trim()
  assert.match(shimmerText, /Responding|Working|Thinking/, 'Outer status shimmer is visible')
  const shimmerStyle = await shimmer.evaluate(element => {
    const style = getComputedStyle(element)
    return { animationName: style.animationName, backgroundClip: style.webkitBackgroundClip || style.backgroundClip }
  })
  assert.ok(shimmerStyle.animationName !== 'none' || shimmerStyle.backgroundClip === 'text',
    'Shimmer uses a moving gradient: ' + JSON.stringify(shimmerStyle))
  await reply(page, markers.v1).waitFor({ timeout: 60_000 })
  metrics.firstReplyMs = Math.round(performance.now() - planStarted)
  await stopButton(page).waitFor({ state: 'detached' })
  assert.equal(await page.locator('.msg-user .bubble').filter({ hasText: prompts.plan }).count(), 1)
  assert.equal(await reply(page, markers.v1).locator('pre').count() >= 1, true, 'Code block renders')
  await snapshot(page, '02-first-reply-dark.png')
  recordCase(3, '在项目 Q4 Launch 中创建任务，真实 Claude 运行时流式回复成功', {
    firstShimmerMs: metrics.firstShimmerMs, firstReplyMs: metrics.firstReplyMs, shimmerText,
  })
  recordCase(4, '权限选择 Full access 生效，新任务自动带上 Full access', { permission: await permission.innerText() })
  recordCase(5, '回复等待阶段最外层 Responding 具有 shimmer 效果', { shimmerStyle })

  // ---- Case 4: regenerate + version pager ----
  const firstReply = reply(page, markers.v1)
  await firstReply.hover()
  const retryStarted = performance.now()
  await firstReply.getByRole('button', { name: 'Retry response', exact: true }).click()
  const secondReply = reply(page, markers.v2)
  await secondReply.waitFor({ timeout: 60_000 })
  metrics.regenerateMs = Math.round(performance.now() - retryStarted)
  const pager = secondReply.locator('.msg-version-pager')
  await pager.waitFor()
  assert.equal((await pager.locator('.msg-version-count').textContent())?.trim(), '2 / 2')
  await pager.getByRole('button', { name: 'Previous version', exact: true }).click()
  await reply(page, markers.v1).waitFor()
  assert.equal((await reply(page, markers.v1).locator('.msg-version-count').textContent())?.trim(), '1 / 2')
  assert.equal(await reply(page, markers.v2).count(), 0)
  await reply(page, markers.v1).getByRole('button', { name: 'Next version', exact: true }).click()
  await reply(page, markers.v2).waitFor()
  assert.equal((await reply(page, markers.v2).locator('.msg-version-count').textContent())?.trim(), '2 / 2')
  recordCase(6, 'Regenerate 后底部版本翻页可查看上一条/下一条回复', { regenerateMs: metrics.regenerateMs })
  await snapshot(page, '02b-version-pager.png')

  // ---- Case 5: queue a follow-up while a reply is running ----
  const queue = page.getByRole('region', { name: 'Queued messages' })
  await input.click()
  await input.fill(prompts.budget)
  await input.press('Enter')
  await waitHeld(prompts.budget)
  await stopButton(page).waitFor()
  await input.fill(prompts.timeline)
  await input.press('Enter')
  await queue.getByText(prompts.timeline, { exact: true }).waitFor()
  const queuedAt = performance.now()
  releaseHold(prompts.budget, markers.budget)
  await reply(page, markers.budget).waitFor({ timeout: 60_000 })
  await reply(page, markers.timeline).waitFor({ timeout: 60_000 })
  await queue.waitFor({ state: 'detached' })
  await stopButton(page).waitFor({ state: 'detached' })
  metrics.queuedTurnMs = Math.round(performance.now() - queuedAt)
  recordCase(7, '运行中继续发送会进入排队区，并在当前回复结束后自动执行', { queuedTurnMs: metrics.queuedTurnMs })

  // ---- Case 6: stop an in-flight reply, then continue the conversation ----
  await input.fill(prompts.stopped)
  await input.press('Enter')
  await waitHeld(prompts.stopped)
  await stopButton(page).waitFor()
  const stopStarted = performance.now()
  await stopButton(page).click()
  await stopButton(page).waitFor({ state: 'detached' })
  metrics.stopMs = Math.round(performance.now() - stopStarted)
  await input.fill(prompts.afterStop)
  await input.press('Enter')
  await reply(page, markers.afterStop).waitFor({ timeout: 60_000 })
  await stopButton(page).waitFor({ state: 'detached' })
  recordCase(8, '点击停止可中断正在生成的回复，之后还能继续对话', { stopMs: metrics.stopMs })

  // ---- Case 7: side chat with a quoted reply ----
  const latestReply = reply(page, markers.afterStop)
  await latestReply.hover()
  const sideStarted = performance.now()
  await latestReply.getByRole('button', { name: 'Ask in side chat', exact: true }).click()
  const side = page.getByRole('complementary', { name: 'Side chat', exact: true })
  const sideInput = side.getByRole('textbox', { name: 'Ask a quick question', exact: true })
  await sideInput.waitFor()
  await sideInput.fill(prompts.side)
  await sideInput.press('Enter')
  await side.getByText(markers.side, { exact: true }).waitFor({ timeout: 60_000 })
  metrics.sideChatMs = Math.round(performance.now() - sideStarted)
  await snapshot(page, '03-side-chat.png')
  await page.getByRole('button', { name: 'Hide preview panel', exact: true }).click()
  await side.waitFor({ state: 'detached' })
  recordCase(9, '从回复打开 Side chat 提问并收到独立回复，关闭后主对话不受影响', { sideChatMs: metrics.sideChatMs })

  // ---- Case 8: file mention + workbench preview ----
  await input.click()
  await input.fill(prompts.file + ' @re')
  const mentions = page.getByRole('listbox', { name: 'Workspace file mentions' })
  await mentions.getByRole('option', { name: 'report.md', exact: true }).waitFor()
  await mentions.getByRole('option', { name: 'report.md', exact: true }).click()
  await send.click()
  await reply(page, markers.file).waitFor({ timeout: 60_000 })
  await stopButton(page).waitFor({ state: 'detached' })
  const previewStarted = performance.now()
  const fileReference = page.locator('.msg-user .bubble').getByRole('button', { name: 'report.md', exact: true }).last()
  await fileReference.click()
  const reportTab = page.getByRole('tab', { name: 'report.md', exact: true, selected: true })
  await reportTab.waitFor()
  await page.locator('.workbench-markdown h1').filter({ hasText: 'Q4 Launch Report' }).waitFor()
  await page.locator('.workbench-markdown table').waitFor()
  metrics.previewOpenMs = Math.round(performance.now() - previewStarted)
  await snapshot(page, '04-workbench-preview.png')
  // The assistant's markdown file link opens the same workbench tab.
  assert.equal(await reply(page, markers.file).locator('.md-file-link').count(), 1)
  recordCase(10, '@ 文件提及、发送后文件引用和工作台 Markdown 预览均正常', { previewOpenMs: metrics.previewOpenMs })

  // ---- Case 9: slash /model picker ----
  await input.click()
  await input.fill('/model')
  const commandList = page.getByRole('listbox', { name: 'Agent skills and commands', exact: true })
  await commandList.getByRole('option', { name: 'model', exact: true }).click()
  const modelMenu = page.locator('.mp')
  await modelMenu.waitFor()
  await modelMenu.getByText('Claude Sonnet 4.5').first().waitFor()
  await page.keyboard.press('Escape')
  await modelMenu.waitFor({ state: 'hidden' })
  await input.fill('')
  recordCase(11, '斜杠命令 /model 打开模型选择器并显示当前配置的 Claude 模型')

  // ---- Case 11: rename, pin and search ----
  const titlebar = page.locator('.main-titlebar:visible .main-title-rename')
  await titlebar.click()
  const titleInput = page.locator('.main-title-input')
  await titleInput.waitFor()
  await titleInput.fill('Q4 Launch Review')
  await titleInput.press('Enter')
  await page.locator('.main-titlebar:visible .main-title').filter({ hasText: 'Q4 Launch Review' }).waitFor()
  const row = sidebar(page).locator('.recent-task').filter({ hasText: 'Q4 Launch Review' }).first()
  await row.hover()
  await row.locator('.nav-more').click()
  await page.getByRole('menuitem', { name: 'Pin chat', exact: true }).click()
  await row.waitFor()
  await row.hover()
  await row.locator('.nav-more').click()
  await page.getByRole('menuitem', { name: 'Unpin chat', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  const searchStarted = performance.now()
  await page.locator('.task-search-trigger').click()
  const finder = page.locator('.task-finder')
  const search = finder.getByRole('combobox')
  await search.fill('Q4 Launch Review')
  const option = finder.getByRole('option').filter({ hasText: 'Q4 Launch Review' }).first()
  await option.waitFor()
  await option.click()
  await finder.waitFor({ state: 'detached' })
  await page.locator('.main-titlebar:visible .main-title').filter({ hasText: 'Q4 Launch Review' }).waitFor()
  metrics.searchJumpMs = Math.round(performance.now() - searchStarted)
  recordCase(12, '任务重命名、置顶/取消置顶、搜索并跳转到目标任务均正常', { searchJumpMs: metrics.searchJumpMs })

  // ---- Case 12: create and delete a scratch task ----
  await sidebar(page).locator('.new-task-button').click()
  await page.locator('.task-welcome').waitFor()
  const scratchInput = mainInput(page)
  await scratchInput.click()
  await scratchInput.fill(prompts.scratch)
  await sendButton(page).click()
  await reply(page, markers.scratch).waitFor({ timeout: 60_000 })
  await stopButton(page).waitFor({ state: 'detached' })
  await page.locator('.main-titlebar:visible .main-title-rename').click()
  await page.locator('.main-title-input').waitFor()
  await page.locator('.main-title-input').fill('Scratch Delete Me')
  await page.locator('.main-title-input').press('Enter')
  const scratchRow = sidebar(page).locator('.recent-task').filter({ hasText: 'Scratch Delete Me' }).first()
  await scratchRow.waitFor()
  await scratchRow.hover()
  await scratchRow.locator('.nav-more').click()
  await page.getByRole('menuitem', { name: 'Delete chat', exact: true }).click()
  const confirm = page.getByRole('alertdialog')
  await confirm.getByRole('button', { name: 'Delete chat', exact: true }).click()
  await confirm.waitFor({ state: 'detached' })
  await sidebar(page).locator('.recent-task').filter({ hasText: 'Scratch Delete Me' }).waitFor({ state: 'detached' })
  recordCase(13, '新建临时任务并删除，确认后任务从侧栏移除')

  // ---- Case 13: restart and restore the active task, preview, theme and version pager ----
  const targetRow = sidebar(page).locator('.recent-task').filter({ hasText: 'Q4 Launch Review' }).first()
  await targetRow.locator('.nav-item').click()
  await reply(page, markers.v2).waitFor()
  await page.locator('.workbench-panel').waitFor()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  const storedWorkbench = await page.locator('.workbench-panel').isVisible()
  await snapshot(page, '05-before-restart.png')
  await closeSmokeApp(app)
  app = undefined
  const restartStarted = performance.now()
  const relaunched = await launch('restart')
  page = relaunched.page
  await installPageObservers(page)
  await page.locator('.composer-area .composer-command-input [role="textbox"]').waitFor({ timeout: 30_000 })
  await page.locator('.msg-assistant.status-done').filter({ hasText: markers.v2 }).waitFor({ timeout: 30_000 })
  metrics.restartRestoreMs = Math.round(performance.now() - restartStarted)
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark', 'Theme survives restart')
  const restoredReply = reply(page, markers.v2)
  assert.equal((await restoredReply.locator('.msg-version-count').textContent())?.trim(), '2 / 2')
  await restoredReply.locator('.msg-version-pager').getByRole('button', { name: 'Previous version', exact: true }).click()
  await reply(page, markers.v1).waitFor()
  await reply(page, markers.v1).getByRole('button', { name: 'Next version', exact: true }).click()
  await reply(page, markers.v2).waitFor()
  await sidebar(page).locator('.recent-task').filter({ hasText: 'Q4 Launch Review' }).waitFor()
  if (storedWorkbench) {
    await page.locator('.workbench-panel').waitFor({ state: 'visible' })
    await page.locator('.workbench-markdown h1').filter({ hasText: 'Q4 Launch Report' }).waitFor()
  }
  await snapshot(page, '06-after-restart.png')
  recordCase(14, '关闭并重启应用后自动恢复当前任务、回复版本翻页、深色主题与文件预览', {
    restartRestoreMs: metrics.restartRestoreMs,
  })

  // ---- Performance + UX checks ----
  const longTasks = await page.evaluate(() => window.__longTasks ?? [])
  const heap = await page.evaluate(() => performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1024 / 1024) : null)
  metrics.longTasks = longTasks
  metrics.maxLongTaskMs = longTasks.length ? Math.max(...longTasks) : 0
  metrics.jsHeapMb = heap
  assert.ok(metrics.welcomeReadyMs < 20_000, `Welcome took too long: ${metrics.welcomeReadyMs}ms`)
  assert.ok(metrics.firstShimmerMs < 8_000, `Responding shimmer took too long: ${metrics.firstShimmerMs}ms`)
  assert.ok(metrics.firstReplyMs < 45_000, `First reply took too long: ${metrics.firstReplyMs}ms`)
  assert.ok(metrics.previewOpenMs < 4_000, `Preview took too long: ${metrics.previewOpenMs}ms`)
  assert.ok(metrics.searchJumpMs < 4_000, `Search jump took too long: ${metrics.searchJumpMs}ms`)
  assert.ok(metrics.restartRestoreMs < 25_000, `Restart restore took too long: ${metrics.restartRestoreMs}ms`)
  assert.equal(pageErrors.length, 0, pageErrors.join('\n'))
  recordCase(15, '性能与稳定性：交互响应在预算内，无渲染异常', { metrics })
  assert.equal(consoleErrors.length, 0, 'Console errors:\n' + consoleErrors.join('\n'))

  console.log(JSON.stringify({
    passed: true,
    executablePath,
    claudeBin,
    claudeVersion: execFileSync(claudeBin, ['--version'], { encoding: 'utf8' }).trim(),
    cases,
    metrics,
    requests: requestLog.length,
    consoleErrors,
  }, null, 2))
} catch (error) {
  console.error('ACCEPTANCE FAILURE:', error)
  console.error('requests:', requestLog)
  console.error('holds:', [...holds.keys()])
  try {
    if (observedPage && !observedPage.isClosed()) {
      await snapshot(observedPage, 'failure.png')
      console.error('assistant:', await observedPage.locator('.msg-assistant').allInnerTexts())
      console.error('user:', await observedPage.locator('.msg-user .bubble').allInnerTexts())
      console.error('queue:', await observedPage.getByRole('region', { name: 'Queued messages' }).allInnerTexts())
    }
  } catch (diagnosticError) { console.error('diagnostics failed:', diagnosticError) }
  throw error
} finally {
  server.closeAllConnections()
  server.close()
  try { await closeSmokeApp(app) } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}