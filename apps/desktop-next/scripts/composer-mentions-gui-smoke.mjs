// Use a disposable workspace with each agent, without sending a prompt.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron } from 'playwright'
import { fixtureCodex } from './fixture-codex.mjs'

const directory = await realpath(await mkdtemp(join(tmpdir(), 'linksense-mentions-')))
const project = join(directory, 'Project')
const env = {
  ...process.env, LINKSENSE_DATA_DIR: directory, HOME: directory, USERPROFILE: directory,
  CLAUDE_CONFIG_DIR: join(directory, 'claude'), CODEX_HOME: join(directory, 'codex'),
  LINKSENSE_CLAUDE_BIN: process.env.LINKSENSE_CLAUDE_BIN || join(homedir(), '.local', 'bin', 'claude'),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
}
for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'LINKSENSE_AGENT_TRANSPORT', 'LINKSENSE_CORE_BIN']) delete env[key]
env.LINKSENSE_CODEX_BIN = fixtureCodex
const installed = process.argv[2]
let app
try {
  for (const [name, version] of [['pi', '1.10.0'], ['dsh', '0.2.2-rc.5']]) {
    const executable = join(directory, name)
    await writeFile(executable, '#!/bin/sh\n[ "$1" = "--version" ] && echo ' + version + '\n', { mode: 0o700 })
    env['LINKSENSE_' + name.toUpperCase() + '_BIN'] = executable
  }
  await mkdir(join(project, 'misc'), { recursive: true })
  await mkdir(join(project, 'src', '设计 preview'), { recursive: true })
  await writeFile(join(project, 'src', '设计 preview', 'logo.svg'), '')
  await writeFile(join(project, 'src', '测试.txt'), '')
  await writeFile(join(project, 'src', 'test file.md'), '')
  await writeFile(join(project, 'src', 'long-'.repeat(32) + 'example.ts'), '')
  app = await _electron.launch({
    executablePath: installed || createRequire(import.meta.url)('electron'),
    args: installed ? [] : [join(import.meta.dirname, '..')], env,
  })
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory)
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(6000)
  await page.locator('.task-welcome').waitFor()
  await page.evaluate(async path => {
    localStorage.setItem('linksense.language', 'en-US')
    localStorage.setItem('linksense.providers.enabled', JSON.stringify({ claude: true, codex: true, pi: true, dsh: true }))
    localStorage.setItem('linksense.providers.default', 'claude')
    await window.linksense.request('project.create', { name: 'Mention fixture', path })
  }, project)
  await page.reload()
  await page.getByRole('button', { name: 'New chat in Mention fixture', exact: true }).click()
  await page.locator('.composer-location .project-picker-trigger').getByText('Mention fixture').waitFor()
  const composer = page.locator('.composer-command-input')
  const input = composer.getByRole('textbox')
  const list = page.getByRole('listbox', { name: 'Workspace file mentions' })
  const tokens = composer.locator('.composer-mention-token')
  const key = name => page.keyboard.press(name)
  const type = text => page.keyboard.insertText(text)
  const screenshot = async name => {
    if (process.env.LINKSENSE_SCREENSHOT_DIR) await page.screenshot({
      path: join(process.env.LINKSENSE_SCREENSHOT_DIR, name + '.png'), scale: 'css',
    })
  }
  const resize = width => app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 720), width)
  const draft = () => page.evaluate(() => {
    const stored = localStorage.getItem('linksense.draft.' + JSON.stringify(['local', null, null]))
    return stored ? JSON.parse(stored).text : ''
  })
  await resize(1200)
  await input.waitFor()
  assert.ok(await input.evaluate(node => node === document.activeElement), 'typing can start immediately in a new chat')
  await type('Review @')
  await list.getByRole('option').filter({ hasText: 'misc' }).waitFor()
  await key('ArrowDown')
  assert.equal(await list.getByRole('option', { selected: true }).innerText(), 'src')
  await key('ArrowUp')
  await screenshot('mention-list')
  const atRoot = list.getByRole('option', { name: 'src', exact: true })
  assert.equal(await list.getByRole('option').count(), 2, 'bare @ shows the current level only')
  await key('ArrowDown')
  await key('ArrowRight')
  const browse = page.getByRole('button', { name: 'Browse 设计 preview', exact: true })
  await browse.waitFor()
  assert.equal(await input.innerText(), 'Review @src/')
  assert.equal(await tokens.count(), 0, 'browsing a folder does not attach it')
  await screenshot('mention-folder')
  await browse.click()
  const logo = list.getByRole('option', { name: 'logo.svg', exact: true })
  await logo.waitFor()
  assert.equal(await input.innerText(), 'Review @src/设计 preview/')
  assert.equal(await list.getByRole('option').count(), 1)
  await key('ControlOrMeta+z')
  await browse.waitFor()
  assert.equal(await input.innerText(), 'Review @src/', 'one undo reverses the last folder change')
  await key('ControlOrMeta+Shift+z')
  await logo.waitFor()
  await key('ArrowLeft')
  await browse.waitFor()
  await page.getByRole('button', { name: 'Parent folder' }).click()
  await atRoot.waitFor()
  assert.equal(await input.innerText(), 'Review @')
  await type('src/')
  await browse.waitFor()
  await key('ArrowRight')
  await logo.waitFor()
  await key('Enter')
  await tokens.first().waitFor()
  assert.equal(await tokens.first().getAttribute('aria-label'), 'src/设计 preview/logo.svg')
  assert.equal(await tokens.count(), 1)
  await key('ControlOrMeta+a')
  await type('Review @')
  await atRoot.waitFor()
  await key('ArrowRight')
  await page.waitForTimeout(200)
  assert.equal(await list.getByRole('option').count(), 0, 'an empty directory has no options')
  await page.getByText('No matching files', { exact: true }).waitFor()
  assert.equal(await input.innerText(), 'Review @misc/')
  await key('ArrowLeft')
  await atRoot.waitFor()
  await type('qq.com')
  await page.waitForTimeout(300)
  assert.equal(await list.getByRole('option').count(), 0, 'no stale results')
  await page.getByText('No matching files', { exact: true }).waitFor()
  await key('ControlOrMeta+a')
  await type('Review @mi')
  await list.getByRole('option', { selected: true }).filter({ hasText: 'misc' }).waitFor()
  await key('Tab')
  await tokens.first().waitFor()
  assert.deepEqual(await tokens.allTextContents(), ['misc/'])
  await type('@tx')
  const file = list.getByRole('option').filter({ hasText: '测试.txt' })
  await file.waitFor()
  assert.equal(await file.locator('small').textContent(), 'src')
  await key('Enter')
  await tokens.nth(1).waitFor()
  assert.deepEqual(await tokens.allTextContents(), ['misc/', '测试.txt'])
  assert.equal(await tokens.first().locator('svg.lucide-folder').count(), 1)
  assert.equal(await tokens.nth(1).locator('svg.lucide-file').count(), 1)
  assert.equal(await tokens.nth(1).getAttribute('aria-label'), 'src/测试.txt')
  await page.waitForTimeout(300)
  assert.equal(await draft(), 'Review @misc/ @src/测试.txt ')
  await tokens.nth(1).hover()
  await screenshot('mention-tokens')
  await key('ArrowLeft')
  await key('Shift+ArrowLeft')
  await key('Backspace')
  assert.deepEqual(await tokens.allTextContents(), ['misc/'], 'Shift+Left selects the whole file')
  await key('ControlOrMeta+z')
  await tokens.nth(1).waitFor()
  await key('ControlOrMeta+End')
  await key('Backspace')
  assert.equal(await tokens.count(), 2, 'the trailing space is separate')
  await key('Backspace')
  assert.deepEqual(await tokens.allTextContents(), ['misc/'])
  await key('ControlOrMeta+z')
  await tokens.nth(1).waitFor()
  await key('ControlOrMeta+End')
  await key('Backspace')
  if (await tokens.count() === 2) await key('Backspace')
  await type('end')
  await page.waitForTimeout(300)
  assert.equal(await draft(), 'Review @misc/ end')
  await key('Home')
  for (let i = 0; i < 'Review '.length; i++) await key('ArrowRight')
  await key('Delete')
  await page.waitForTimeout(300)
  assert.equal(await draft(), 'Review  end')
  assert.equal(await tokens.count(), 0)
  await key('ControlOrMeta+a')
  await type('@test')
  await list.getByRole('option').filter({ hasText: 'test file.md' }).click()
  await tokens.first().waitFor()
  assert.equal(await tokens.first().textContent(), 'test file.md')
  await key('ControlOrMeta+z')
  assert.equal(await tokens.count(), 0)
  assert.equal(await input.innerText(), '@test')
  await key('ControlOrMeta+Shift+z')
  await tokens.first().waitFor()
  await page.evaluate(() => localStorage.setItem('linksense.theme', 'dark'))
  await page.reload()
  await tokens.first().waitFor()
  assert.equal(await tokens.first().getAttribute('aria-label'), 'src/test file.md')
  assert.equal(await tokens.first().locator('svg').count(), 1)
  await resize(800)
  assert.ok(await input.evaluate(node => node === document.activeElement), 'the restored Claude draft has keyboard focus')
  await key('ControlOrMeta+End')
  await type('more @long-')
  const option = list.getByRole('option').filter({ hasText: 'example.ts' })
  await option.waitFor()
  await screenshot('mention-narrow')
  const popup = await list.boundingBox()
  const editor = await input.boundingBox()
  assert.ok(popup.x >= 0 && popup.x + popup.width <= 800 && popup.y >= 0 && popup.y + popup.height <= editor.y)
  const menu = await page.locator('.composer-mention-panel').boundingBox()
  const send = await page.locator('.composer-area button.send').boundingBox()
  assert.ok(menu.y + menu.height <= send.y, 'the picker must clear the send button')
  await key('Tab')
  await tokens.nth(1).waitFor()
  assert.ok(await composer.evaluate(node => node.scrollWidth <= node.clientWidth))
  assert.ok((await input.boundingBox()).height < 60, 'a long token with trailing space fits on the second line')
  await screenshot('mention-long')
  await key('Shift+Enter')
  await type('联系 test@example.com')
  assert.equal(await list.count(), 0)
  await key('ControlOrMeta+a')
  await type('/sk')
  await page.getByRole('listbox', { name: 'Agent skills and commands' }).waitFor()
  await key('Escape')
  await page.getByRole('listbox', { name: 'Agent skills and commands' }).waitFor({ state: 'hidden' })
  await key('ControlOrMeta+a')
  await type('draft')
  await input.evaluate(node => {
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File(['attachment content'], 'fixture.txt', { type: 'text/plain' }))
    node.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
  })
  await page.waitForTimeout(300)
  assert.equal(await draft(), 'draft', 'dropping an attachment must not also paste its contents')
  await key('ControlOrMeta+a')
  await type('start @src end')
  await key('Home')
  for (let i = 0; i < 'start @sr'.length; i++) await key('ArrowRight')
  await atRoot.waitFor()
  await key('ArrowRight')
  assert.equal(await input.innerText(), 'start @src end', 'Right within the name moves the caret')
  await atRoot.click()
  await tokens.first().waitFor()
  assert.equal(await tokens.first().getAttribute('aria-label'), 'src/', 'clicking the name picks the whole folder')
  await key('ControlOrMeta+a')
  await type('start @mi end')
  await key('Home')
  for (let i = 0; i < 'start @mi'.length; i++) await key('ArrowRight')
  await list.getByRole('option', { selected: true }).filter({ hasText: 'misc' }).waitFor()
  await key('Enter')
  await tokens.first().waitFor()
  await type('here ')
  await page.waitForTimeout(300)
  assert.equal(await draft(), 'start @misc/ here end')
  await key('ControlOrMeta+a')
  await type('hello @test')
  await list.waitFor()
  await key('Escape')
  await list.waitFor({ state: 'hidden' })
  await key('Backspace')
  assert.equal(await input.innerText(), 'hello @tes', 'unpicked matches stay editable')
  await input.fill('@mi')
  await list.waitFor()
  await key('Enter')
  await tokens.first().waitFor()
  for (const name of ['Codex', 'Pi', 'DeepSeek Harness', 'Claude Code']) {
    await page.locator('.task-agent-picker > button').click()
    await page.locator('[data-trigger=task-agent-picker] [role^=menuitem]').filter({ hasText: name }).click()
    await page.locator('.task-agent-picker > button').filter({ hasText: name }).waitFor()
    assert.deepEqual(await tokens.allTextContents(), ['misc/'], name + ' preserves the selected folder')
    await input.focus()
    await key('ControlOrMeta+End')
    await type('@tx')
    await file.waitFor()
    await key('Tab')
    await tokens.nth(1).waitFor()
    assert.deepEqual(await tokens.allTextContents(), ['misc/', '测试.txt'], name)
    await key('Backspace')
    await key('Backspace')
    assert.deepEqual(await tokens.allTextContents(), ['misc/'], name)
  }
  // Simulate the desktop cloud boundary without an account. A cloud query must never reach file:search.
  await app.evaluate(({ ipcMain }) => {
    const now = new Date().toISOString()
    const conversation = {
      id: crypto.randomUUID(), title: 'Cloud reference fixture', project_id: null, ai_harness: 'codex',
      execution_status: 'completed', last_turn_status: 'completed', has_unread_completion: false,
      created_at: now, updated_at: now, last_run_at: now, modelLocked: true,
    }
    const state = {
      user: { id: crypto.randomUUID(), name: 'Tester', role: 'user', email: 'test@example.test' },
      origin: 'https://app.example.test', signedIn: true, instance: { id: 'fixture', displayName: 'Fixture' },
      bootstrap: { desktopCloudTasks: true, aiHarness: 'codex', availableAiHarnesses: ['codex'], selectionRequired: false },
    }
    const base = { conversation_id: conversation.id, turn_id: crypto.randomUUID(), created_at: now, updated_at: now }
    const detail = {
      conversation, turns: [], startingTurn: null, userInputRequests: [], planReviews: [], events: [], lastEventId: null,
      messages: [
        { ...base, id: crypto.randomUUID(), sequence_no: 1, role: 'user',
          content_text: 'Read @reports/result.md and @missing.md\n\nFrom side chat\n- **Check** @reports/result.md and @missing.md' },
        { ...base, id: crypto.randomUUID(), sequence_no: 2, role: 'assistant', content_text: 'Cloud fixture reply' },
      ],
      files: [{ ...base, id: crypto.randomUUID(), kind: 'artifact', source: 'agent_generated', status: 'registered',
        filename: 'result.md', workspacePath: 'reports/result.md', size_bytes: 10, mime_type: 'text/plain', downloadable: false }],
    }
    const responses = {
      'linksense:status': state, 'linksense:bootstrap': state.bootstrap,
      'linksense:cloud:list': { items: [conversation], nextCursor: null }, 'linksense:cloud:get': detail,
      'linksense:cloud:start-events': undefined, 'linksense:cloud:stop-events': undefined,
      'linksense:cloud:mark-read': undefined, 'linksense:cloud:session-stats': null,
      'side-chat:ask': { state: 'done', reply: 'Cloud side reply' },
    }
    for (const [key, value] of Object.entries(responses)) {
      ipcMain.removeHandler(key)
      ipcMain.handle(key, () => value)
    }
    ipcMain.removeHandler('linksense:cloud:inspect-file')
    ipcMain.handle('linksense:cloud:inspect-file', (_event, input) => {
      if (input.conversationId !== conversation.id || input.fileId !== detail.files[0].id) {
        throw new Error('The preview must use the current conversation file')
      }
      return { name: 'result.md', extension: 'md', content: '# Cloud file content', truncated: false }
    })
    ipcMain.removeHandler('file:search')
    ipcMain.handle('file:search', () => {
      throw new Error('Cloud composer accessed local files')
    })
    ipcMain.removeHandler('file:resolve')
    globalThis.fixtureLocalFileLookups = 0
    ipcMain.handle('file:resolve', () => {
      globalThis.fixtureLocalFileLookups++
      throw new Error('Cloud message accessed local files')
    })
  })
  await resize(1200)
  await page.reload()
  const cloudRow = page.locator('.nav-task-row').filter({ hasText: 'Cloud reference fixture' })
  await cloudRow.locator('.nav-item').click()
  const cloudInput = page.getByRole('textbox', { name: 'Message the cloud agent' })
  await page.getByText('Cloud fixture reply', { exact: true }).first().waitFor()
  const cloudBubble = page.locator('.msg-user .bubble')
  const cloudReference = cloudBubble.locator(':scope > .message-mentions').getByRole('button', { name: 'result.md', exact: true })
  await cloudReference.waitFor()
  assert.equal(await cloudReference.textContent(), 'result.md')
  assert.equal(await cloudReference.locator('svg.lucide-file').count(), 1)
  assert.equal(await cloudBubble.locator(':scope > .message-mentions').textContent(), 'Read result.md and @missing.md')
  const returnedReference = cloudBubble.locator('li').getByRole('button', { name: 'result.md', exact: true })
  await returnedReference.waitFor()
  assert.equal(await cloudBubble.locator('li').textContent(), 'Check result.md and @missing.md')
  await returnedReference.click()
  await page.locator('.cloud-file-panel').getByText('Cloud file content', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Cloud file preview', exact: true }).click()
  await cloudReference.click()
  await page.getByRole('tab', { name: 'result.md', exact: true, selected: true }).waitFor()
  await page.locator('.cloud-file-panel').getByText('Cloud file content', { exact: true }).waitFor()
  assert.equal(await cloudBubble.getByRole('button', { name: '@missing.md', exact: true }).count(), 0)
  await page.getByRole('button', { name: 'Cloud file preview', exact: true }).click()
  await cloudInput.fill('@rep')
  await list.getByRole('option').filter({ hasText: 'reports' }).first().waitFor()
  await key('Tab')
  const cloudTokens = cloudInput.locator('.composer-mention-token')
  await cloudTokens.first().waitFor()
  assert.equal(await cloudTokens.first().textContent(), 'reports/')
  await type('@result')
  await list.getByRole('option').filter({ hasText: 'result.md' }).click()
  assert.deepEqual(await cloudTokens.allTextContents(), ['reports/', 'result.md'])
  const reply = page.locator('.msg-assistant').filter({ hasText: 'Cloud fixture reply' }).last()
  await reply.hover()
  await reply.getByRole('button', { name: 'Ask in side chat', exact: true }).click()
  const sideInput = page.locator('.side-chat-composer').getByRole('textbox')
  await sideInput.fill('@')
  await page.getByRole('button', { name: 'Browse reports', exact: true }).click()
  assert.equal(await sideInput.innerText(), '@reports/')
  await list.getByRole('option').filter({ hasText: 'result.md' }).waitFor()
  await key('Enter')
  const sideToken = sideInput.locator('.composer-mention-token')
  await sideToken.waitFor()
  assert.equal(await sideToken.getAttribute('aria-label'), 'reports/result.md')
  await key('Enter')
  const side = page.getByRole('complementary', { name: 'Side chat', exact: true })
  await side.getByText('Cloud side reply', { exact: true }).waitFor()
  const sideReference = side.getByRole('button', { name: 'result.md', exact: true })
  await sideReference.click()
  await page.locator('.cloud-file-panel').getByText('Cloud file content', { exact: true }).waitFor()
  await side.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Cloud file preview', exact: true }).click()
  await sideReference.waitFor()
  await side.getByText('Cloud side reply', { exact: true }).waitFor()
  assert.deepEqual(await cloudTokens.allTextContents(), ['reports/', 'result.md'])
  await page.waitForTimeout(300)
  await page.reload()
  await cloudRow.locator('.nav-item').click()
  await cloudTokens.nth(1).waitFor()
  assert.deepEqual(await cloudTokens.allTextContents(), ['reports/', 'result.md'])
  await cloudReference.waitFor()
  assert.equal(await app.evaluate(() => globalThis.fixtureLocalFileLookups), 0)
  assert.deepEqual(errors, [])
  console.log('Desktop mentions passed: all local agents, cloud and side chat, empty query results, keyboard, click, paths, deletion, undo, reload')
} finally {
  await app?.close()
  await rm(directory, { recursive: true, force: true })
}
