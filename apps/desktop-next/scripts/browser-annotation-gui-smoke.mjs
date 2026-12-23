// Deterministic Electron regression for the in-app browser annotation flow.
/* global document, localStorage, window */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron } from 'playwright'
import { closeSmokeApp } from './close-smoke-app.mjs'
import { fixtureCodex } from './fixture-codex.mjs'

const require = createRequire(import.meta.url)
const root = join(import.meta.dirname, '..')
const directory = await realpath(await mkdtemp(join(tmpdir(), 'linksense-browser-annotation-')))
const server = createServer((_request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  response.end(`<!doctype html><title>Annotation fixture</title>
    <style>body{font:16px system-ui;padding:24px} #draw{width:260px;height:120px;background:#dbeafe;border-radius:12px}</style>
    <h1 id="heading">Annotation fixture heading</h1>
    <p>Select an element and describe what should change.</p>
    <div id="draw">Draw here</div>`)
})

let app
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const env = { ...process.env, LINKSENSE_DATA_DIR: directory, LINKSENSE_CODEX_BIN: fixtureCodex }
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'LINKSENSE_CORE_BIN', 'LINKSENSE_AGENT_TRANSPORT']) delete env[key]
  for (const provider of ['CLAUDE', 'PI', 'DSH']) env['LINKSENSE_' + provider + '_BIN'] = join(directory, 'missing')
  app = await _electron.launch({ executablePath: require('electron'), args: [root], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const composer = page.locator('.composer-area .composer-command-input [role="textbox"]')
  await composer.waitFor()
  const task = await page.evaluate(async () => {
    localStorage.setItem('linksense.language', 'en-US')
    return window.linksense.request('task.create', { title: 'Annotation smoke fixture', project_id: null })
  })
  assert.ok(task.id)
  const database = new DatabaseSync(join(directory, 'linksense.db'))
  database.prepare('INSERT INTO messages(id,task_id,role,agent,parts,status,created_at) VALUES(?,?,?,?,?,?,?)').run(
    'annotation-fixture', task.id, 'assistant', 'codex',
    JSON.stringify([{ type: 'text', text: `[Open annotation fixture](${origin}/annotate)` }]), 'done', new Date().toISOString(),
  )
  database.close()
  await page.reload()
  await page.locator('.recent-task button[data-location=local]').filter({ hasText: 'Annotation smoke fixture' }).click()
  await composer.waitFor()
  const openBrowser = async () => {
    await app.evaluate(({ BrowserWindow, Menu }) => {
      Menu.getApplicationMenu().getMenuItemById('in-app-browser').click(undefined, BrowserWindow.getAllWindows()[0], {})
    })
    const panel = page.locator('.workbench-panel .browser-panel')
    await panel.waitFor()
    return panel
  }
  const browser = await openBrowser()
  const address = browser.getByRole('textbox', { name: 'Address', exact: true })
  await address.fill(origin + '/annotate')
  await address.press('Enter')
  await browser.getByRole('tab', { name: 'Annotation fixture', exact: true, selected: true }).waitFor()

  const visibleContents = () => app.evaluate(({ BrowserWindow }) => {
    const parent = BrowserWindow.getAllWindows()[0]
    const contents = parent.contentView.children.find(view => view.webContents && view.webContents !== parent.webContents)
    return contents ? contents.webContents.id : null
  })
  const contentsId = await visibleContents()
  assert.ok(contentsId)
  const browserScript = (source, ...args) => app.evaluate(({ webContents }, { id, source, args }) =>
    webContents.fromId(id).executeJavaScript(source, ...args), { id: contentsId, source, args })
  const clickWeb = async selector => {
    await app.evaluate(async ({ webContents }, { id, selector }) => {
      const contents = webContents.fromId(id)
      const position = await contents.executeJavaScript(`(() => {
        const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
        return { x: Math.floor(box.x + box.width / 2), y: Math.floor(box.y + box.height / 2) }
      })()`)
      contents.focus()
      contents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...position })
      contents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...position })
    }, { id: contentsId, selector })
  }

  const toggle = browser.getByRole('button', { name: 'Select an element or annotate', exact: true })
  await toggle.click()
  await browser.getByRole('button', { name: 'Exit selection mode', exact: true }).waitFor()
  await page.waitForTimeout(250)
  assert.equal(await browserScript("document.querySelector('#linksense-browser-annotation-root')?.dataset.mode"), 'on')
  assert.equal(await browserScript("document.querySelector('.lsa-button[data-tool=\"select\"]')?.getAttribute('aria-label')"), 'Select element')
  assert.equal(await browserScript("document.querySelector('.lsa-button[data-tool=\"select\"]')?.hasAttribute('data-tooltip')"), false)
  assert.equal(await browserScript("getComputedStyle(document.querySelector('.lsa-button[data-tool=\"select\"]'), '::after').content"), 'none')
  assert.ok(await browserScript(`(() => {
    const button = document.querySelector('.lsa-button[data-tool="select"]')
    const centerY = ({ top, height }) => top + height / 2
    return Math.abs(centerY(button.getBoundingClientRect()) - centerY(button.querySelector('path').getBoundingClientRect())) < 0.5
  })()`), 'The select icon should be vertically centered in the annotation button')
  await clickWeb('#heading')
  const chip = page.locator('.browser-annotation-chip')
  await chip.waitFor({ state: 'attached' })
  let noteFocused = false
  for (let attempt = 0; attempt < 20 && !noteFocused; attempt++) {
    noteFocused = await browserScript('document.activeElement === document.querySelector(".lsa-note input")')
    if (!noteFocused) await page.waitForTimeout(50)
  }
  assert.equal(noteFocused, true)
  await page.locator('.browser-annotation-mini').waitFor({ state: 'attached' })
  assert.match(await page.locator('.browser-annotation-label').first().textContent(), /Annotation fixture heading/)

  await browserScript(`(() => {
    const input = document.querySelector('.lsa-note input')
    if (!input) throw new Error('annotation note input is missing')
    input.value = 'Align this heading'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await page.waitForFunction(() => document.querySelector('.browser-annotation-label')?.textContent?.includes('Align this heading'))
  assert.equal(await browserScript("document.querySelectorAll('.lsa-pin').length"), 1)
  assert.equal(await browserScript("document.querySelector('.lsa-note')?.hidden"), false)
  assert.equal(await browserScript("document.querySelector('.lsa-note input')?.placeholder"), 'Describe the change')
  const capture = process.env.LINKSENSE_ANNOTATION_SCREENSHOT
  if (capture) {
    await page.screenshot({ path: capture, animations: 'disabled' })
    const content = await app.evaluate(async ({ webContents }, id) =>
      (await webContents.fromId(id).capturePage()).toPNG().toString('base64'), contentsId)
    await writeFile(capture.replace(/\.png$/u, '-content.png'), Buffer.from(content, 'base64'))
  }

  await browserScript("document.querySelector('.lsa-button[data-action=\"send\"]').click()")
  await browser.waitFor({ state: 'detached' })
  await page.waitForFunction(() => document.activeElement?.matches('.composer-area .composer-command-input [role="textbox"]'))
  assert.equal(await chip.count(), 1)
  await chip.click()
  const card = page.locator('.browser-annotation-card')
  await card.waitFor()
  assert.equal(await card.locator('textarea').inputValue(), 'Align this heading')
  assert.match(await card.locator('code').first().textContent(), /^<h1/)
  assert.match(await card.locator('.browser-annotation-preview').getAttribute('src'), /^data:image\//)
  if (capture) await page.screenshot({ path: capture.replace(/\.png$/u, '-composer.png'), animations: 'disabled' })
  await page.locator('.browser-annotation-remove').click()
  await chip.waitFor({ state: 'detached' })

  const reopened = await openBrowser()
  await reopened.getByRole('tab', { name: 'Annotation fixture', exact: true, selected: true }).waitFor()
  assert.equal(await browserScript("document.querySelectorAll('.lsa-pin').length"), 0)
  await browserScript("document.querySelector('.lsa-button[data-label=\"shapes\"]').click()")
  assert.deepEqual(
    await browserScript("[...document.querySelectorAll('.lsa-popover-item')].map(item => item.textContent)"),
    ['Line', 'Arrow', 'Rectangle', 'Ellipse'],
  )
  await browserScript("[...document.querySelectorAll('.lsa-popover-item')].find(item => item.textContent === 'Rectangle').click()")
  assert.equal(await browserScript("document.querySelector('[data-tool=\"shapes\"]').getAttribute('aria-pressed')"), 'true')
  await browserScript("document.querySelector('.lsa-button[data-label=\"inkColor\"]').click()")
  assert.equal(await browserScript("document.querySelectorAll('.lsa-popover-item').length"), 6)
  await browserScript("document.querySelector('.lsa-popover-item[data-selected=\"true\"]').click()")
  await browserScript("document.querySelector('.lsa-button[data-label=\"lineWidth\"]').click()")
  assert.equal(await browserScript("document.querySelectorAll('.lsa-popover-item').length"), 4)
  await browserScript("document.querySelector('.lsa-popover-item[data-selected=\"true\"]').click()")
  await browserScript("document.querySelector('.lsa-button[data-tool=\"pen\"]').click()")
  await page.waitForTimeout(150)
  await app.evaluate(({ webContents }, id) => {
    const contents = webContents.fromId(id)
    const box = contents.executeJavaScript(`(() => {
      const rect = document.querySelector('#draw').getBoundingClientRect()
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
    })()`)
    return box.then(rect => {
      contents.focus()
      contents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, x: rect.x + 24, y: rect.y + 24 })
      contents.sendInputEvent({ type: 'mouseMove', button: 'left', x: rect.x + 120, y: rect.y + 72 })
      contents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: rect.x + 120, y: rect.y + 72 })
    })
  }, contentsId)
  await chip.waitFor({ state: 'attached' })
  assert.match(await page.locator('.browser-annotation-label').first().textContent(), /Drawing/)
  await browserScript("document.querySelector('.lsa-button[data-action=\"add\"]').click()")
  await reopened.waitFor({ state: 'detached' })
  await chip.click()
  assert.match(await page.locator('.browser-annotation-preview').getAttribute('src'), /^data:image\//)
  await page.locator('.browser-annotation-remove').click()
  await chip.waitFor({ state: 'detached' })
  const textBrowser = await openBrowser()
  await textBrowser.getByRole('tab', { name: 'Annotation fixture', exact: true, selected: true }).waitFor()
  await browserScript("document.querySelector('.lsa-button[data-tool=\"text\"]').click()")
  await page.waitForTimeout(150)
  const textPoint = await app.evaluate(async ({ webContents }, id) => {
    const contents = webContents.fromId(id)
    const point = await contents.executeJavaScript(`(() => {
      const rect = document.querySelector('#draw').getBoundingClientRect()
      return { x: Math.floor(rect.x + 48), y: Math.floor(rect.y + 48) }
    })()`)
    contents.focus()
    contents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point })
    contents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point })
    return point
  }, contentsId)
  assert.equal(await browserScript("!!document.querySelector('.lsa-text-input')"), true)
  const textPlacement = await browserScript(`(() => {
    const input = document.querySelector('.lsa-text-input')
    const rect = input.getBoundingClientRect()
    return { left: rect.left, top: rect.top, active: document.activeElement === input }
  })()`)
  assert.ok(Math.abs(textPlacement.left - textPoint.x) <= 1, 'Text input should open at the click position')
  assert.ok(Math.abs(textPlacement.top - textPoint.y) <= 1, 'Text input should open at the click position')
  assert.equal(textPlacement.active, true)
  await browserScript(`(() => {
    const input = document.querySelector('.lsa-text-input')
    input.value = 'Make this blue'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })()`)
  await chip.waitFor({ state: 'attached' })
  assert.match(await page.locator('.browser-annotation-label').first().textContent(), /Make this blue/)
  await browserScript("document.querySelector('.lsa-button[data-action=\"add\"]').click()")
  await textBrowser.waitFor({ state: 'detached' })
  await page.locator('.browser-annotation-remove').click()
  await chip.waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
  console.log('Passed element selection, inline note, screenshot card, send-to-chat, removal, shapes, color/width and freehand/text drawing')
} finally {
  server.closeAllConnections()
  server.close()
  try { await closeSmokeApp(app) } finally { await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }) }
}
