// Deterministic Electron regression for real mouse selection opening the quote popup.
/* global localStorage, window */
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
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
  database.close()

  await page.reload()
  await page.locator('.recent-task button[data-location=local]').filter({ hasText: 'Selection fixture' }).click()
  await page.locator('.msg-assistant .md').filter({ hasText: 'selectable words' }).waitFor()
  await page.locator('.msg-user .bubble').waitFor()

  const dragSelect = async (selector, word) => {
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
} finally {
  if (app) await app.close()
  await rm(directory, { recursive: true, force: true })
}
