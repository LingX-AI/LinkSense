// Deterministic Electron regression for real mouse selection opening the quote popup.
/* global localStorage, window */
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron } from 'playwright'
import { fixtureCodex } from './fixture-codex.mjs'

const require = createRequire(import.meta.url)
const root = join(import.meta.dirname, '..')
const directory = await realpath(await mkdtemp(join(tmpdir(), 'linksense-message-selection-')))
const env = {
  ...process.env,
  LINKSENSE_DATA_DIR: directory,
  LINKSENSE_CODEX_BIN: fixtureCodex,
}
for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'LINKSENSE_CORE_BIN', 'LINKSENSE_AGENT_TRANSPORT']) delete env[key]
for (const name of ['CLAUDE', 'PI', 'DSH']) env[`LINKSENSE_${name}_BIN`] = join(directory, 'missing')

let app
try {
  app = await _electron.launch({ executablePath: require('electron'), args: [root], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.locator('.composer-area .composer-command-input [role="textbox"]').waitFor()
  const task = await page.evaluate(async () => {
    localStorage.setItem('linksense.language', 'en-US')
    return window.linksense.request('task.create', { title: 'Selection fixture', project_id: null })
  })
  const database = new DatabaseSync(join(directory, 'linksense.db'))
  const insert = database.prepare('INSERT INTO messages(id,task_id,role,agent,parts,status,created_at) VALUES(?,?,?,?,?,?,?)')
  const now = new Date().toISOString()
  insert.run('selection-user', task.id, 'user', 'codex',
    JSON.stringify([{ type: 'text', text: 'User bubble text that should be quotable.' }]), 'done', now)
  insert.run('selection-assistant', task.id, 'assistant', 'codex',
    JSON.stringify([{ type: 'text', text: 'Assistant paragraph with selectable words for quoting.' }]), 'done', now)
  const middle = new Date(Date.parse(now) + 500).toISOString()
  const { cwd } = await page.evaluate(taskId => window.linksense.request('task.context', { task_id: taskId }), task.id)
  await writeFile(join(cwd, 'report-details.ts'), 'export const details = true')
  const broughtReply = 'Keep **literal**\n\n来自侧聊\n这是一个**商品详情页**。\n\n1. **首屏主视觉**\n2. 关键卖点' +
    '\n\n请看 @report-details.ts 、`@report-details.ts` 和 [@report-details.ts](https://example.org/report)'
  insert.run('scroll-filler-user', task.id, 'user', 'codex',
    JSON.stringify([{ type: 'text', text: broughtReply }]), 'done', middle)
  insert.run('scroll-filler-assistant', task.id, 'assistant', 'codex',
    JSON.stringify([{ type: 'text', text: 'Filler response for the scroll regression.' }]), 'done', middle)
  const longProse = '请逐条解释这段引用里的限制条件、依赖关系、验证方式和可能出现的边界情况，并保留所有原始术语，不要省略任何细节。'.repeat(6)
  const longToken = 'QUOTE_TOKEN_' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.repeat(14)
  const later = new Date(Date.parse(now) + 1000).toISOString()
  const longPrompt = [longProse, longToken, 'Short quote text'].map(text => '> ' + text).join('\n\n')
  insert.run('long-quote-user', task.id, 'user', 'codex', JSON.stringify([{ type: 'text', text: longPrompt }]), 'done', later)
  insert.run('01ARZ3NDEKTSV4RRFFQ69G5FAV', task.id, 'assistant', 'codex',
    JSON.stringify([{ type: 'text', text: 'Long side-chat source reply with 中文 and an unbroken token ' + 'Z'.repeat(900) }]), 'done', later)
  database.close()

  await page.reload()
  await page.locator('.recent-task button[data-location=local]').filter({ hasText: 'Selection fixture' }).click()
  await page.locator('.msg-assistant .md').filter({ hasText: 'selectable words' }).waitFor()
  await page.locator('.msg-user .bubble').filter({ hasText: 'User bubble text' }).waitFor()
  const returnedMessage = page.locator('.msg-user').filter({ hasText: '来自侧聊' })
  const transferred = returnedMessage.locator('.bubble')
  await transferred.waitFor()
  assert.deepEqual(await transferred.locator('strong').allTextContents(), ['商品详情页', '首屏主视觉'])
  assert.deepEqual(await transferred.locator('ol li').allTextContents(), ['首屏主视觉', '关键卖点'])
  assert.ok((await transferred.innerText()).includes('Keep **literal**'))
  const returnedFile = transferred.getByRole('button', { name: 'report-details.ts', exact: true })
  await returnedFile.waitFor()
  assert.equal(await transferred.locator('code').textContent(), '@report-details.ts')
  assert.equal(await transferred.getByRole('link', { name: '@report-details.ts' }).count(), 1)
  assert.equal(await transferred.locator('code button, a button').count(), 0)

  const dragSelect = async (selector, word) => {
    await page.locator(selector).first().evaluate(node => node.scrollIntoView({ block: 'center' }))
    const bounds = await page.locator(selector).first().evaluate((node, target) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
      let text = null
      while (walker.nextNode()) {
        if (walker.currentNode.textContent.includes(target)) {
          text = walker.currentNode
          break
        }
      }
      if (!text) throw new Error(`Missing selection fixture text: ${target}`)
      const index = text.textContent.indexOf(target)
      const range = document.createRange()
      range.setStart(text, index)
      range.setEnd(text, index + target.length)
      const rect = range.getClientRects()[0]
      return { startX: rect.left + 1, endX: rect.right - 1, y: rect.top + rect.height / 2 }
    }, word)
    await page.mouse.move(bounds.startX, bounds.y)
    await page.mouse.down()
    await page.mouse.move(bounds.endX, bounds.y, { steps: 8 })
    await page.mouse.up()
    await page.waitForTimeout(120)
  }
  const popupLayout = () => page.evaluate(() => {
    const popup = document.querySelector('.message-selection-popup')
    const thread = document.querySelector('.thread')
    if (!popup || !thread) throw new Error('Selection popup or thread is missing')
    const box = popup.getBoundingClientRect()
    const threadBox = thread.getBoundingClientRect()
    const input = popup.querySelector('input')?.getBoundingClientRect()
    const buttons = [...popup.querySelectorAll('button')].map(element => element.getBoundingClientRect())
    return {
      left: box.left,
      right: box.right,
      threadLeft: threadBox.left,
      threadRight: threadBox.right,
      overflow: popup.scrollWidth - popup.clientWidth,
      inputRight: input?.right,
      inputHeight: input?.height,
      buttonCount: buttons.length,
      maxButtonHeight: buttons.length ? Math.max(...buttons.map(rect => rect.height)) : 0,
      buttonsOverflow: buttons.some(rect => rect.right > box.right + 0.5),
    }
  })
  const assertPopupFits = async (label) => {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const layout = await popupLayout()
    assert.ok(layout.left >= layout.threadLeft - 0.5, `${label}: popup crosses the chat pane's left edge ${JSON.stringify(layout)}`)
    assert.ok(layout.right <= layout.threadRight + 0.5, `${label}: popup crosses the chat pane's right edge ${JSON.stringify(layout)}`)
    assert.ok(layout.overflow <= 0, `${label}: popup content overflows horizontally`)
    if (layout.inputRight != null) {
      assert.ok(layout.inputRight <= layout.right + 0.5, `${label}: input overflows the popup`)
      assert.ok(layout.inputHeight <= 32, `${label}: input is not single-line`)
    }
    assert.equal(layout.buttonsOverflow, false, `${label}: a button overflows the popup`)
    assert.ok(layout.maxButtonHeight <= 30, `${label}: action button is too tall (${layout.maxButtonHeight}px)`)
  }
  const waitForHighlight = (name, expected) => page.waitForFunction(({ name, expected }) => {
    const highlight = 'highlights' in CSS ? CSS.highlights.get(name) : undefined
    const actual = highlight ? [...highlight].map(range => range.toString()).sort() : []
    return JSON.stringify(actual) === JSON.stringify([...expected].sort())
  }, { name, expected })

  await dragSelect('.msg-assistant .md', 'selectable words')
  const selection = await page.evaluate(() => {
    const current = document.getSelection()
    return { text: current?.toString() ?? '', collapsed: current?.isCollapsed ?? true }
  })
  assert.equal(selection.text, 'selectable words', 'Dragging inside a message keeps the selected text')
  assert.equal(selection.collapsed, false)
  const popup = page.locator('.message-selection-popup')
  await popup.waitFor()
  await waitForHighlight('linksense-quote-selection', ['selectable words'])
  await assertPopupFits('selection actions')
  const scrollPosition = await page.locator('.thread').evaluate(thread => {
    const before = thread.scrollTop
    thread.scrollTop += before > 30 ? -30 : 30
    return { before, after: thread.scrollTop }
  })
  assert.notEqual(scrollPosition.after, scrollPosition.before, 'The regression scroll moved the thread')
  await page.waitForTimeout(120)
  assert.equal(await page.evaluate(() => document.getSelection()?.toString() ?? ''), 'selectable words',
    'Scrolling keeps the quoted selection alive')
  await popup.waitFor()
  await waitForHighlight('linksense-quote-selection', ['selectable words'])
  await assertPopupFits('selection actions after scrolling')
  await popup.getByRole('button', { name: 'Quote', exact: true }).click()
  await assertPopupFits('quote form')
  assert.equal(await popup.locator('textarea').count(), 0)
  assert.equal(await popup.locator('button').count(), 0, 'The quote form has no submit button')
  const quoteInput = popup.locator('input')
  assert.equal(await quoteInput.count(), 1)
  assert.equal(await quoteInput.evaluate(element => element === document.activeElement), true)
  await waitForHighlight('linksense-quote-selection', ['selectable words'])
  await quoteInput.fill('Explain this later')
  await quoteInput.press('Enter')
  await page.locator('.quote-draft-row').getByText('selectable words', { exact: true }).waitFor()
  await waitForHighlight('linksense-quote-selection', [])
  await waitForHighlight('linksense-draft-quotes', ['selectable words'])
  assert.equal(await page.locator('.composer-area .composer-command-input [role="textbox"]').evaluate(element => element === document.activeElement), true,
    'Enter returns focus to the composer for the next send')

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 700))
  await page.waitForTimeout(350)
  await dragSelect('.msg-user .bubble', 'quotable')
  assert.equal(await page.evaluate(() => document.getSelection()?.toString() ?? ''), 'quotable')
  await popup.waitFor()
  await popup.getByRole('button', { name: 'Quote', exact: true }).waitFor()
  await assertPopupFits('minimum-width selection actions')
  await popup.getByRole('button', { name: 'Quote', exact: true }).click()
  await assertPopupFits('minimum-width quote form')
  assert.equal(await popup.locator('button').count(), 0)
  await waitForHighlight('linksense-quote-selection', ['quotable'])
  await waitForHighlight('linksense-draft-quotes', ['selectable words'])
  await popup.locator('input').fill('Follow up')
  await popup.locator('input').press('Enter')
  await waitForHighlight('linksense-draft-quotes', ['selectable words', 'quotable'])
  await waitForHighlight('linksense-quote-selection', [])
  assert.equal(await page.locator('.composer-area .composer-command-input [role="textbox"]').evaluate(element => element === document.activeElement), true)
  const rows = page.locator('.quote-draft-row')
  await rows.filter({ hasText: 'selectable words' }).getByRole('button', { name: 'Remove quote' }).click()
  await waitForHighlight('linksense-draft-quotes', ['quotable'])
  await rows.filter({ hasText: 'quotable' }).getByRole('button', { name: 'Remove quote' }).click()
  await waitForHighlight('linksense-draft-quotes', [])

  await dragSelect('.msg-user .bubble .md', '首屏主视觉')
  await popup.getByRole('button', { name: 'Quote', exact: true }).click()
  await quoteInput.press('Enter')
  await waitForHighlight('linksense-draft-quotes', ['首屏主视觉'])
  await rows.filter({ hasText: '首屏主视觉' }).getByRole('button', { name: 'Remove quote' }).click()
  await transferred.hover()
  await returnedMessage.getByRole('button', { name: 'Edit message' }).click()
  const editor = page.getByRole('textbox', { name: 'Edit message' })
  assert.equal(await editor.inputValue(), broughtReply)
  await editor.press('Escape')
  await transferred.waitFor()

  await dragSelect('.msg-user .bubble', 'User')
  await waitForHighlight('linksense-quote-selection', ['User'])
  await popup.waitFor()
  const thread = await page.locator('.thread').boundingBox()
  assert.ok(thread)
  await page.mouse.click(thread.x + 4, thread.y + thread.height - 8)
  await popup.waitFor({ state: 'hidden' })
  await waitForHighlight('linksense-quote-selection', [])
  assert.equal(await page.evaluate(() => document.getSelection()?.isCollapsed ?? true), true)

  const assistantParagraph = page.locator('.msg-assistant .md p').first()
  await assistantParagraph.scrollIntoViewIfNeeded()
  const assistantText = await assistantParagraph.evaluate(node => node.textContent ?? '')
  const wordPoint = await assistantParagraph.evaluate((node, word) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const text = walker.currentNode
      const index = text.textContent.indexOf(word)
      if (index >= 0) {
        const range = document.createRange()
        range.setStart(text, index)
        range.setEnd(text, index + word.length)
        const rect = range.getClientRects()[0]
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      }
    }
    throw new Error(`Missing double-click fixture word: ${word}`)
  }, 'selectable')

  await page.mouse.dblclick(wordPoint.x, wordPoint.y)
  await page.waitForTimeout(150)
  const doubleClick = await page.evaluate(() => ({
    text: document.getSelection()?.toString() ?? '',
    collapsed: document.getSelection()?.isCollapsed ?? true,
  }))
  assert.equal(doubleClick.collapsed, false, 'Double-click selects a word in the message')
  assert.ok(doubleClick.text.length > 0)
  await popup.waitFor()
  await waitForHighlight('linksense-quote-selection', [doubleClick.text])
  await page.keyboard.press('Escape')
  await popup.waitFor({ state: 'hidden' })
  await waitForHighlight('linksense-quote-selection', [])

  await page.mouse.move(wordPoint.x, wordPoint.y)
  for (const clickCount of [1, 2, 3]) {
    await page.mouse.down({ clickCount })
    await page.mouse.up({ clickCount })
    await page.waitForTimeout(80)
  }
  await page.waitForTimeout(100)
  assert.equal(await page.evaluate(() => document.getSelection()?.toString().trim() ?? ''), assistantText,
    'Triple-click selects the whole paragraph')
  await popup.waitFor()
  await waitForHighlight('linksense-quote-selection', [assistantText])
  await popup.getByRole('button', { name: 'Quote', exact: true }).click()
  await popup.locator('input').press('Enter')
  await page.locator('.quote-draft-row').getByText(assistantText, { exact: true }).waitFor()
  await waitForHighlight('linksense-draft-quotes', [assistantText])
  await page.locator('.quote-draft-row').getByRole('button', { name: 'Remove quote' }).click()
  await waitForHighlight('linksense-draft-quotes', [])
  assert.equal(errors.length, 0, errors.join('\n'))
  console.log('Mouse drag, double-click and paragraph selection keep quoted text highlighted and editable')

  const longStack = page.locator('.msg-user-stack').filter({ has: page.locator('.sent-quote') }).last()
  const quoteBounds = async (locator, label) => {
    const { stack, rows } = await locator.evaluate(stack => {
      const box = element => element.getBoundingClientRect().toJSON()
      return {
        stack: { ...box(stack), scrollWidth: stack.scrollWidth, clientWidth: stack.clientWidth },
        rows: [...stack.querySelectorAll('.sent-quote')].map(row => {
          const summary = row.querySelector('summary')
          const preview = row.querySelector('.sent-quote-preview')
          return { ...box(row), icon: box(summary.querySelector('svg')), chevron: box(summary.querySelector('.sent-quote-chevron')),
            preview: { ...box(preview), scrollWidth: preview.scrollWidth, clientWidth: preview.clientWidth } }
        }),
      }
    })
    const longRows = rows.length === 3 ? rows.slice(0, 2) : rows
    assert.ok(rows.length === 1 || rows.length === 3, `${label}: expected quote rows`)
    assert.ok(stack.scrollWidth <= stack.clientWidth + 1, `${label}: collapsed quotes stay within container`)
    assert.ok(rows.every(row => row.left >= stack.left - 0.5 && row.right <= stack.right + 0.5 && row.height <= 28 &&
      row.icon.left >= row.left && row.chevron.width >= 12 && row.chevron.right <= row.right),
    `${label}: collapsed rows stay inside with both icons visible`)
    assert.ok(longRows.every(row => row.preview.scrollWidth > row.preview.clientWidth), `${label}: long quote previews truncate`)
    if (rows.length === 3) assert.ok(rows[2].width < stack.width - 20 && rows[2].width < rows[0].width &&
      rows[2].preview.scrollWidth <= rows[2].preview.clientWidth + 1, `${label}: short quote keeps its natural width`)
  }
  for (const [width, height] of [[1200, 800], [760, 700]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height])
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height])
    await longStack.scrollIntoViewIfNeeded()
    await quoteBounds(longStack, `main chat ${width}px`)
  }
  const firstQuote = longStack.locator('.sent-quote').first()
  await firstQuote.locator('summary').focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(element => element.open, await firstQuote.elementHandle())
  const expanded = await firstQuote.evaluate(details => {
    const quote = details.querySelector('blockquote')
    quote.scrollTop = quote.scrollHeight
    return {
      preview: getComputedStyle(details.querySelector('.sent-quote-preview')).display,
      text: quote.textContent,
      row: details.getBoundingClientRect().toJSON(), box: quote.getBoundingClientRect().toJSON(),
      height: quote.clientHeight, scrollHeight: quote.scrollHeight, scrollTop: quote.scrollTop,
      maxHeight: parseFloat(getComputedStyle(quote).maxHeight),
      horizontalOverflow: quote.scrollWidth - quote.clientWidth,
    }
  })
  assert.equal(expanded.preview, 'none', 'expanded quote hides its preview')
  assert.equal(expanded.text, longProse, 'expanded quote keeps the full content')
  assert.ok(expanded.maxHeight <= 100 && expanded.height <= 100 && expanded.scrollHeight > expanded.height && expanded.scrollTop > 0,
    `expanded long quote scrolls vertically within 100px ${JSON.stringify(expanded)}`)
  assert.equal(expanded.horizontalOverflow, 0, 'expanded quote has no horizontal overflow')
  assert.ok(expanded.box.left >= expanded.row.left - 0.5 && expanded.box.right <= expanded.row.right + 0.5, 'expanded quote stays within its row')
  await page.keyboard.press('Enter')
  await page.waitForFunction(element => !element.open, await firstQuote.elementHandle())
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 800))
  await page.waitForFunction(() => innerWidth === 1200)
  const longAssistant = page.locator('.msg-assistant').filter({ hasText: 'Long side-chat source reply' })
  await longAssistant.scrollIntoViewIfNeeded()
  await longAssistant.hover()
  await longAssistant.getByRole('button', { name: 'Ask in side chat', exact: true }).click()
  const side = page.getByRole('complementary', { name: 'Side chat', exact: true })
  await side.locator('.side-chat-composer .sent-quote').waitFor()
  await quoteBounds(side.locator('.side-chat-composer'), 'side-chat composer')

  // Expire the real side-chat deadline immediately, before any provider is needed.
  await app.evaluate(() => {
    const timeout = AbortSignal.timeout
    AbortSignal.timeout = ms => {
      if (ms !== 300_000) return timeout.call(AbortSignal, ms)
      AbortSignal.timeout = timeout
      return AbortSignal.abort(new DOMException('Deadline reached', 'TimeoutError'))
    }
  })
  const question = side.locator('.side-chat-composer').getByRole('textbox')
  await question.fill('Which file?')
  await question.evaluate(input => {
    const clipboardData = new DataTransfer()
    const pixels = document.createElement('canvas')
    pixels.width = pixels.height = 1
    const image = Uint8Array.from(atob(pixels.toDataURL().split(',')[1]), c => c.charCodeAt(0))
    clipboardData.items.add(new File([image], 'question.png', { type: 'image/png' }))
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  const attached = side.getByRole('button', { name: 'Remove question.png' })
  await attached.waitFor()
  await question.press('Enter')
  await side.getByText('The side chat request timed out.', { exact: true }).waitFor()
  assert.equal(await side.getByRole('alert').count(), 1)
  assert.equal(await question.innerText(), 'Which file?')
  await attached.waitFor()

  // A Stop click in transit must not replace a deadline that fired first.
  await app.evaluate(({ ipcMain }) => {
    let finish
    ipcMain.removeHandler('side-chat:ask')
    ipcMain.handle('side-chat:ask', (event, { requestId }) => new Promise(resolve => {
      finish = resolve
      event.sender.send('side-chat:reply', { requestId, text: 'Partial answer' })
    }))
    ipcMain.removeHandler('side-chat:stop')
    ipcMain.handle('side-chat:stop', () => finish({ state: 'failed', errorCode: 'SIDE_CHAT_TIMEOUT' }))
  })
  await question.press('Enter')
  const partial = side.locator('.side-chat-turn').filter({ hasText: 'Partial answer' })
  await partial.waitFor()
  await attached.waitFor({ state: 'detached' })
  await question.fill('Another question')
  await side.locator('.send.stop').click()
  await side.locator('.side-chat-turn[aria-busy="false"]').filter({ hasText: 'Partial answer' }).waitFor()
  assert.equal(await partial.getByText('The side chat request timed out.', { exact: true }).count(), 1)
  assert.equal(await question.innerText(), 'Another question')
  assert.equal(await attached.count(), 0, 'A timeout must not add the previous attachment to a new draft')

  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('side-chat:ask')
    ipcMain.handle('side-chat:ask', () => ({ state: 'failed', message: 'HARNESS_TURN_FAILED\nUnexpected response from test region.' }))
  })
  await question.press('Enter')
  await side.getByText('Unexpected response from test region.', { exact: true }).waitFor()

  const filename = 'report-' + 'x'.repeat(100) + '.ts'
  await writeFile(join(cwd, filename), 'export const sideChatPreview = true')
  await app.evaluate(({ ipcMain }, name) => {
    ipcMain.removeHandler('side-chat:ask')
    ipcMain.handle('side-chat:ask', () => ({ state: 'done', reply: 'Saved to `' + name + '`' }))
  }, filename)
  await question.fill('Compare @report-details.ts with [the original report](https://example.org/report)')
  await question.press('Enter')
  const link = side.getByRole('button', { name: filename, exact: true })
  const mention = side.getByRole('button', { name: 'report-details.ts', exact: true }).locator('span')
  const reference = side.getByRole('button', { name: 'the original report', exact: true })
  for (const width of [1200, 760]) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 800), width)
    await page.waitForFunction(w => innerWidth === w, width)
    for (const label of [mention, reference]) {
      assert.ok(await label.evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1 &&
        el.scrollHeight <= el.clientHeight + 1), `Side-chat question shows the full label at ${width}px`)
    }
    const box = await link.evaluate(el => ({
      width: el.clientWidth, available: el.closest('p').clientWidth, height: el.clientHeight,
      contentWidth: el.scrollWidth, contentHeight: el.scrollHeight, line: parseFloat(getComputedStyle(el).lineHeight),
    }))
    assert.ok(Math.abs(box.width - box.available) <= 1 && box.height > box.line &&
      box.contentWidth <= box.width + 1 && box.contentHeight <= box.height + 1,
      `Side-chat path wraps within the available line at ${width}px: ${JSON.stringify(box)}`)
  }
  await link.press('Enter')
  await page.locator('.project-file-line').filter({ hasText: 'sideChatPreview' }).waitFor()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 800))
  await returnedFile.click()
  await page.locator('.project-file-line').filter({ hasText: 'export const details' }).waitFor()

  const piTask = await page.evaluate(async () =>
    window.linksense.request('task.create', { title: 'Pi quote fixture', project_id: null }))
  const piDatabase = new DatabaseSync(join(directory, 'linksense.db'))
  const piNow = new Date().toISOString()
  piDatabase.prepare('INSERT INTO messages(id,task_id,role,agent,parts,status,created_at) VALUES(?,?,?,?,?,?,?)')
    .run('pi-quote-user', piTask.id, 'user', 'pi', JSON.stringify([{ type: 'text', text: 'Pi quote prompt' }]), 'done', piNow)
  piDatabase.prepare('INSERT INTO messages(id,task_id,role,agent,parts,status,created_at) VALUES(?,?,?,?,?,?,?)')
    .run('pi-quote-assistant', piTask.id, 'assistant', 'pi',
      JSON.stringify([{ type: 'text', text: 'Pi paragraph with quotable text.' }]), 'done', piNow)
  piDatabase.close()
  await page.reload()
  await page.locator('.recent-task button[data-location=local]').filter({ hasText: 'Pi quote fixture' }).click()
  await page.locator('.msg-assistant .md').filter({ hasText: 'Pi paragraph with quotable text' }).waitFor()
  await dragSelect('.msg-assistant .md', 'quotable text')
  await popup.waitFor()
  const actionButtons = popup.locator('.selection-actions > button')
  assert.equal(await actionButtons.count(), 1, 'Pi selection actions contain only Quote')
  const popupWidth = await popup.evaluate(element => element.getBoundingClientRect().width)
  const buttonWidth = await actionButtons.evaluate(element => element.getBoundingClientRect().width)
  assert.ok(popupWidth <= buttonWidth + 16,
    `Pi Quote toolbar should fit its content (${popupWidth}px for a ${buttonWidth}px button)`)
  assert.equal(errors.length, 0, errors.join('\n'))
} finally {
  if (app) await app.close()
  await rm(directory, { recursive: true, force: true })
}
