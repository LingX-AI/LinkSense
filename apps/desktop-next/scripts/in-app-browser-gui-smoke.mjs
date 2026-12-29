// Exercise the desktop window and its native, isolated Chromium view with a local HTTP fixture.
/* global document, localStorage, requestAnimationFrame, window */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { _electron } from 'playwright'
import { localDesktopBrowserScope } from '../src/shared/in-app-browser.ts'
import { closeSmokeApp } from './close-smoke-app.mjs'
import { fixtureCodex } from './fixture-codex.mjs'

const require = createRequire(import.meta.url)
const root = join(import.meta.dirname, '..')
const directory = await realpath(await mkdtemp(join(tmpdir(), 'linksense-in-app-browser-')))
const seen = []
const longTitle = '浏览器标签页'.repeat(14)
const server = createServer((request, response) => {
  seen.push({ path: request.url, cookie: request.headers.cookie ?? '' })
  if (request.url === '/failed') {
    request.socket.destroy()
    return
  }
  if (request.url === '/pending') return
  if (request.url === '/download') {
    response.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Disposition': 'attachment; filename="fixture.txt"' })
    response.end('Desktop browser download fixture')
    return
  }
  const title = request.url === '/second' ? 'Second fixture'
    : request.url === '/popup' ? 'Popup fixture'
      : request.url === '/isolated' ? 'Isolated fixture'
        : request.url === '/long-title' ? longTitle : 'First fixture'
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': 'browsing=fixture; Path=/' })
  response.end(`<!doctype html><title>${title}</title><h1>${title}</h1>
    <a id="next" href="/second">Next</a>
    <a id="popup" href="/popup" target="_blank">New tab</a>
    <a id="download" href="/download">Download</a>
    <a id="blocked" href="linksense-test://fixture" target="_blank">Blocked scheme</a>`)
})

let app
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const env = { ...process.env, LINKSENSE_DATA_DIR: directory, LINKSENSE_CODEX_BIN: fixtureCodex }
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'LINKSENSE_CORE_BIN', 'LINKSENSE_AGENT_TRANSPORT']) delete env[key]
  env.LINKSENSE_CLAUDE_BIN = join(directory, 'missing')
  app = await _electron.launch({ executablePath: require('electron'), args: [root], env })
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory)
  const page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const composer = page.locator('.composer-area .composer-command-input [role="textbox"]')
  await composer.waitFor()
  const task = await page.evaluate(async () => {
    localStorage.setItem('linksense.language', 'en-US')
    return window.linksense.request('task.create', { title: 'Browser smoke fixture', project_id: null })
  })
  const scopeId = localDesktopBrowserScope(task.id)
  const { cwd } = await page.evaluate(id => window.linksense.request('task.context', { task_id: id }), task.id)
  await writeFile(join(cwd, 'preview.html'), '<!doctype html><h1>Preview fixture</h1>', { flag: 'wx' })
  const database = new DatabaseSync(join(directory, 'linksense.db'))
  database.prepare('INSERT INTO messages(id,task_id,role,agent,parts,status,created_at) VALUES(?,?,?,?,?,?,?)').run(
    'browser-fixture', task.id, 'assistant', 'codex',
    JSON.stringify([{ type: 'text', text: `[Open fixture webpage](${origin}/first) [View HTML](preview.html)` }]), 'done', new Date().toISOString(),
  )
  database.close()
  await app.evaluate(async ({ Menu, session, shell }, url) => {
    if (!Menu.getApplicationMenu().getMenuItemById('in-app-browser')) throw new Error('Browser menu is missing')
    await session.defaultSession.cookies.set({ url, name: 'app_only', value: 'fixture' })
    globalThis.fixtureExternalLinks = []
    shell.openExternal = async target => { globalThis.fixtureExternalLinks.push(target) }
  }, origin)

  await page.reload()
  await page.locator('.recent-task button[data-location=local]').filter({ hasText: 'Browser smoke fixture' }).click()
  assert.equal(await app.evaluate(({ webContents }) => webContents.getAllWebContents().length), 1)
  const originalDraft = 'Keep the original composer draft'
  await composer.fill(originalDraft)
  await page.getByRole('link', { name: 'Open fixture webpage', exact: true }).click()
  const browser = page.locator('.workbench-panel .browser-panel')
  await browser.waitFor()
  assert.equal(await composer.isVisible(), true, 'Chat stays visible beside the docked browser')
  const address = browser.getByRole('textbox', { name: 'Address', exact: true })
  const expectTab = async name => browser.getByRole('tab', { name, exact: true, selected: true }).waitFor()
  const visibleContents = () => app.evaluate(({ BrowserWindow }) => {
    const parent = BrowserWindow.getAllWindows()[0]
    const contents = parent.contentView.children.find(view =>
      view.webContents && view.webContents !== parent.webContents && view.getVisible())
    return contents ? { id: contents.webContents.id, bounds: contents.getBounds() } : null
  })
  const browserToggle = page.getByRole('button', { name: 'In-app Browser', exact: true })
  const browserState = () => page.evaluate(scopeId => window.linksense.inAppBrowserState(scopeId), scopeId)
  const shortcut = (keyCode, id) => app.evaluate(({ BrowserWindow, webContents }, { id, keyCode, modifier }) => {
    const contents = id ? webContents.fromId(id) : BrowserWindow.getAllWindows()[0].webContents
    contents.focus()
    contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: [modifier] })
    contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers: [modifier] })
  }, { id, keyCode, modifier: process.platform === 'darwin' ? 'meta' : 'control' })
  const surfaceBounds = () => browser.locator('.browser-viewport').evaluate(element => {
    const { left, top, right, bottom } = element.getBoundingClientRect()
    const x = Math.round(left)
    const y = Math.round(top)
    return { x, y, width: Math.round(right) - x, height: Math.round(bottom) - y }
  })
  const expectNativeBounds = async (bounds, message, attempts = 20) => {
    let view = await visibleContents()
    for (let attempt = 0; attempt < attempts && !isDeepStrictEqual(view?.bounds, bounds); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 50))
      view = await visibleContents()
    }
    assert.deepEqual(view?.bounds, bounds, message)
    return view
  }
  const clickWeb = async selector => {
    const view = await visibleContents()
    assert.ok(view)
    await app.evaluate(async ({ webContents }, { id, selector }) => {
      const contents = webContents.fromId(id)
      const position = await contents.executeJavaScript(`(() => {
        const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
        return { x: Math.floor(box.x + box.width / 2), y: Math.floor(box.y + box.height / 2) }
      })()`)
      contents.focus()
      contents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...position })
      contents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...position })
    }, { id: view.id, selector })
  }
  await expectTab('First fixture')
  assert.equal(await address.inputValue(), origin + '/first')

  const splitter = page.getByRole('separator', { name: 'Resize panel', exact: true })
  await splitter.waitFor()
  const paneWidth = () => page.locator('.workspace-shell > .preview-pane').evaluate(element => element.getBoundingClientRect().width)
  const chatWidth = () => page.locator('.workspace-shell > .chat-workspace').evaluate(element => element.getBoundingClientRect().width)
  const beforePanel = await paneWidth()
  const beforeChat = await chatWidth()
  const splitterBox = await splitter.boundingBox()
  assert.ok(splitterBox)
  await page.mouse.move(splitterBox.x + splitterBox.width / 2, splitterBox.y + splitterBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(splitterBox.x + splitterBox.width / 2 - 80, splitterBox.y + splitterBox.height / 2, { steps: 4 })
  await page.mouse.up()
  const expandedPanel = await paneWidth()
  assert.ok(expandedPanel > beforePanel + 50, `Dragging the splitter should widen the workbench (${beforePanel} -> ${expandedPanel})`)
  assert.ok(await chatWidth() < beforeChat - 50, 'Dragging the splitter should narrow the chat column')
  const storedWidth = await page.evaluate(() => Number(localStorage.getItem('linksense.workbench.width')))
  assert.ok(Math.abs(storedWidth - expandedPanel) <= 1, 'The split width should be persisted')
  const expectedBounds = await surfaceBounds()
  const nativeBrowser = await expectNativeBounds(expectedBounds, 'The native browser view should follow the resized workbench')

  await page.getByRole('link', { name: 'View HTML', exact: true }).click()
  await page.frameLocator('iframe[aria-label="preview.html"]').getByRole('heading', { name: 'Preview fixture' }).waitFor()
  await browser.waitFor({ state: 'detached' })
  assert.equal(await visibleContents(), null, 'The native browser should not cover the selected file')
  const background = await browserState()
  assert.equal(background.tabs.length, 1, 'An HTML preview must not reset the browser session')
  await shortcut('T')
  assert.deepEqual((await browserState()).tabs, background.tabs, 'A background browser must not consume new-tab shortcuts')

  await page.locator('.new-task-button').click()
  await page.locator('.task-agent-picker > button').first().waitFor()
  await page.locator('.recent-task button[data-location=local]').filter({ hasText: 'Browser smoke fixture' }).click()
  const browserTab = page.getByRole('tab', { name: 'In-app Browser', exact: true })
  const fileTab = page.getByRole('tab', { name: 'preview.html', exact: true })
  await browserTab.waitFor()
  assert.equal(await fileTab.getAttribute('aria-selected'), 'true', 'Returning to a task must keep its file selected')
  assert.equal(await visibleContents(), null)
  await shortcut('L')
  await browser.locator('input:focus').waitFor()
  await expectTab('First fixture')

  const parent = await app.browserWindow(page)
  const [contentWidth, contentHeight] = await parent.evaluate(win => win.getContentSize())
  const firstPageRequests = seen.filter(request => request.path === '/first').length
  for (const delta of [120, 0]) {
    const width = contentWidth + delta
    await parent.evaluate((win, [width, height]) => win.setContentSize(width, height), [width, contentHeight])
    await page.waitForFunction(width => window.innerWidth === width, width)
    const bounds = await surfaceBounds()
    assert.deepEqual(bounds, { ...expectedBounds, x: expectedBounds.x + delta },
      'Changing the window width should move the fixed-width browser without resizing it')
    const view = await expectNativeBounds(bounds, `The native browser view should follow the viewport at window width ${width}`)
    assert.equal(view.id, nativeBrowser.id, 'Resizing the window should preserve the existing browser page')
    await expectTab('First fixture')
    assert.equal(await address.inputValue(), origin + '/first')
    assert.equal(await composer.innerText(), originalDraft)
  }
  assert.equal(seen.filter(request => request.path === '/first').length, firstPageRequests,
    'Resizing the window should not reload the existing browser page')
  // Main can publish both commands as a single activation without an intervening unmount.
  await page.evaluate(scopeId => Promise.all([
    window.linksense.inAppBrowser({ scopeId, command: { type: 'hide' } }),
    window.linksense.inAppBrowser({ scopeId, command: { type: 'show' } }),
  ]), scopeId)
  const reopened = await expectNativeBounds(expectedBounds, 'A rapid reopen must not leave the panel blank')
  assert.equal(reopened.id, nativeBrowser.id)
  await browser.locator('input:focus').waitFor()
  assert.ok(await address.evaluate(async input => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return document.activeElement === input
  }), 'A pending close must not steal focus from the reopened address bar')
  await fileTab.click()
  await browser.waitFor({ state: 'detached' })
  await browserTab.click()
  await expectTab('First fixture')
  await fileTab.click()
  await page.getByRole('button', { name: 'Close preview.html', exact: true }).click()
  await expectTab('First fixture')
  await browserToggle.click()
  await browser.waitFor({ state: 'detached' })
  await browserToggle.click()
  await expectNativeBounds(expectedBounds, 'Closing the last file should leave the browser active and toggleable')
  await shortcut('T')
  await expectTab('New tab')
  await shortcut('W')
  await expectTab('First fixture')

  const activity = page.getByRole('button', { name: 'Activity Panel', exact: true })
  await activity.click()
  const activityPanel = page.locator('.session-review[aria-label="Activity Panel"]')
  await activityPanel.waitFor()
  const activityWidth = await activityPanel.evaluate(element => element.getBoundingClientRect().width)
  assert.ok(activityWidth >= 400, `Activity Panel should show long values (${activityWidth}px wide)`)
  for (let attempt = 0; attempt < 20 && await visibleContents(); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.equal(await visibleContents(), null, 'Activity Panel must hide the native browser page so it cannot cover the popover')
  assert.ok(await activityPanel.isVisible())
  await page.keyboard.press('Escape')
  await activityPanel.waitFor({ state: 'hidden' })
  const restored = await expectNativeBounds(expectedBounds,
    'The native browser page should return after closing Activity Panel', 40)
  assert.equal(restored.id, nativeBrowser.id,
    'The existing browser page should be reattached without reloading')

  await page.getByRole('button', { name: 'Keyboard shortcuts', exact: true }).click()
  const shortcutsDialog = page.locator('[data-slot="dialog-content"].shortcut-sheet')
  await shortcutsDialog.waitFor()
  for (let attempt = 0; attempt < 20 && await visibleContents(); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.equal(await visibleContents(), null, 'A modal dialog must hide the native browser page')
  await shortcut('T')
  assert.equal((await browserState()).tabs.length, 1, 'A modal must prevent shortcuts from changing the underlying browser')
  await shortcutsDialog.getByRole('button', { name: 'Dismiss', exact: true }).click()
  await shortcutsDialog.waitFor({ state: 'hidden' })
  await expectNativeBounds(expectedBounds,
    'Closing a modal dialog must restore the native browser page')

  await page.locator('.new-task-button').click()
  await browser.waitFor({ state: 'detached' })
  for (let attempt = 0; attempt < 20; attempt++) {
    if (await visibleContents() === null) break
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.equal(await visibleContents(), null, 'A new conversation must not show another conversation browser')
  const agentTrigger = page.locator('.task-agent-picker > button').first()
  await agentTrigger.waitFor()
  await agentTrigger.click()
  const agentMenu = page.locator('[data-trigger="task-agent-picker"]')
  await agentMenu.waitFor()

  await agentMenu.locator('[role^=menuitem]').filter({ hasText: 'Claude' }).click()
  const setupDialog = page.locator('[data-slot="dialog-content"].runtime-setup')
  await setupDialog.waitFor()
  for (let attempt = 0; attempt < 20 && await visibleContents(); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.equal(await visibleContents(), null, 'Runtime setup must hide the native browser page')
  await app.evaluate(({ app }) => {
    app.on('session-created', browsing => {
      browsing.webRequest.onBeforeRequest(
        { urls: ['https://docs.anthropic.com/*'] },
        (_details, callback) => callback({ cancel: true }),
      )
    })
  })
  await setupDialog.getByRole('button', { name: 'Setup guide', exact: true }).click()
  await setupDialog.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.querySelector('.browser-address input')?.value.startsWith(
    'https://docs.anthropic.com/en/docs/claude-code',
  ))
  // Let the intentionally blocked guide finish failing before navigating the same tab.
  await browser.getByRole('alert').filter({ hasText: 'This page couldn’t load.' }).waitFor()
  await address.fill(origin + '/isolated')
  await address.press('Enter')
  await expectTab('Isolated fixture')
  assert.equal(seen.find(request => request.path === '/isolated')?.cookie, '',
    'A new conversation must not receive another conversation cookies')
  const isolatedBrowser = await visibleContents()
  assert.ok(isolatedBrowser)
  assert.equal(await app.evaluate(({ webContents }, { first, second }) =>
    webContents.fromId(first).session === webContents.fromId(second).session,
  { first: nativeBrowser.id, second: isolatedBrowser.id }), false, 'Each conversation must use its own browser partition')
  await page.getByRole('button', { name: 'Close In-app Browser', exact: true }).click()
  await browser.waitFor({ state: 'detached' })
  await page.locator('.recent-task button[data-location=local]').filter({ hasText: 'Browser smoke fixture' }).click()
  await browser.waitFor()
  await expectTab('First fixture')
  const returned = await expectNativeBounds(await surfaceBounds(), 'The restored conversation should use its current layout')
  assert.equal(returned.id, nativeBrowser.id,
    'Returning to a conversation should restore its own browser without reloading')
  await page.waitForFunction(draft => document.querySelector('.composer-area .composer-command-input [role="textbox"]')?.textContent ===
    draft, originalDraft)

  await splitter.focus()
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(previous => {
    const pane = document.querySelector('.workspace-shell > .preview-pane')
    return pane !== null && Math.abs(pane.getBoundingClientRect().width - (previous - 16)) <= 1
  }, expandedPanel)
  const maxBox = await splitter.boundingBox()
  assert.ok(maxBox)
  await page.mouse.move(maxBox.x + maxBox.width / 2, maxBox.y + maxBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(1, maxBox.y + maxBox.height / 2, { steps: 4 })
  await page.mouse.up()
  assert.ok(await chatWidth() >= 319, 'The chat column should keep its minimum width')
  await splitter.dblclick()
  await page.waitForFunction(() => localStorage.getItem('linksense.workbench.width') === null)
  await page.waitForFunction(before => {
    const pane = document.querySelector('.workspace-shell > .preview-pane')
    return pane !== null && Math.abs(pane.getBoundingClientRect().width - before) <= 2
  }, beforePanel)

  assert.equal(await browserToggle.getAttribute('aria-pressed'), 'true')
  await browserToggle.click()
  await browser.waitFor({ state: 'detached' })
  assert.equal(await visibleContents(), null)
  await browserToggle.click()
  await browser.waitFor()
  await expectTab('First fixture')
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1)
  assert.deepEqual(await app.evaluate(() => globalThis.fixtureExternalLinks), [])
  const first = await visibleContents()
  assert.ok(first)
  const isolation = await app.evaluate(async ({ webContents, session }, id) => {
    const contents = webContents.fromId(id)
    const globals = await contents.executeJavaScript('[typeof window.linksense, typeof window.require, typeof window.process]')
    const geolocation = await contents.executeJavaScript("navigator.permissions.query({ name: 'geolocation' }).then(result => result.state)")
    return { globals, geolocation, isolated: contents.session !== session.defaultSession }
  }, first.id)
  assert.deepEqual(isolation, { globals: ['undefined', 'undefined', 'undefined'], geolocation: 'denied', isolated: true })
  assert.equal(seen.find(request => request.path === '/first').cookie, '')

  await clickWeb('#next')
  await expectTab('Second fixture')
  assert.match(seen.find(request => request.path === '/second').cookie, /^browsing=fixture$/)
  await browser.getByRole('button', { name: 'Back', exact: true }).click()
  await expectTab('First fixture')
  await browser.getByRole('button', { name: 'Forward', exact: true }).click()
  await expectTab('Second fixture')
  const requestsBeforeReload = seen.filter(request => request.path === '/second').length
  await browser.getByRole('button', { name: 'Reload', exact: true }).click()
  await expectTab('Second fixture')
  await browser.getByRole('button', { name: 'Reload', exact: true }).waitFor()
  assert.ok(seen.filter(request => request.path === '/second').length > requestsBeforeReload)

  await clickWeb('#popup')
  await expectTab('Popup fixture')
  assert.equal(await browser.getByRole('tab').count(), 2)
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1)
  await clickWeb('#blocked')
  assert.equal(await browser.getByRole('tab').count(), 2)
  assert.deepEqual(await app.evaluate(() => globalThis.fixtureExternalLinks), [])

  const download = join(directory, 'fixture.txt')
  await app.evaluate(({ webContents }, { id, path }) => {
    webContents.fromId(id).session.once('will-download', (_event, item) => {
      item.setSavePath(path)
      item.once('done', (_event, status) => { globalThis.fixtureDownload = status })
    })
  }, { id: (await visibleContents()).id, path: download })
  await clickWeb('#download')
  for (let retry = 0; retry < 60; retry++) {
    if (await app.evaluate(() => globalThis.fixtureDownload === 'completed')) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.equal(await readFile(download, 'utf8'), 'Desktop browser download fixture')

  await browser.getByRole('button', { name: 'Open in system browser', exact: true }).click()
  assert.deepEqual(await app.evaluate(() => globalThis.fixtureExternalLinks), [origin + '/popup'])
  await parent.evaluate(win => win.setSize(760, 560))
  await page.waitForFunction(() => window.innerWidth === 760)
  const resized = await expectNativeBounds(await surfaceBounds(), 'The native browser view should fit the small window')
  await shortcut('L', resized.id)
  await browser.locator('input:focus').waitFor()
  await address.fill('file:///unsupported-fixture')
  await address.press('Enter')
  await browser.getByRole('alert').filter({ hasText: 'Enter a valid web address.' }).waitFor()
  await address.fill(origin + '/failed')
  await address.press('Enter')
  await browser.getByRole('alert').filter({ hasText: 'This page couldn’t load.' }).waitFor()
  assert.equal(await visibleContents(), null)
  await address.fill(origin + '/popup')
  await address.press('Enter')
  await page.waitForFunction(expected => document.querySelector('.browser-address input')?.value === expected, origin + '/popup')
  await browser.getByRole('button', { name: 'Reload', exact: true }).waitFor()
  const capture = process.env.LINKSENSE_BROWSER_SCREENSHOT
  if (capture) {
    await page.screenshot({ path: capture })
    const content = await app.evaluate(async ({ webContents }, id) =>
      (await webContents.fromId(id).capturePage()).toPNG().toString('base64'), (await visibleContents()).id)
    await writeFile(capture.replace(/\.png$/u, '-content.png'), Buffer.from(content, 'base64'))
  }
  await address.fill(origin + '/pending')
  await address.press('Enter')
  await browser.getByRole('button', { name: 'Stop loading', exact: true }).click()
  await browser.getByRole('button', { name: 'Reload', exact: true }).waitFor()
  assert.equal(await address.inputValue(), origin + '/popup')
  await page.getByRole('button', { name: 'Close In-app Browser', exact: true }).click()
  await browser.waitFor({ state: 'detached' })
  assert.equal(await visibleContents(), null)
  assert.equal(await composer.innerText(), originalDraft)
  const showBrowser = () => app.evaluate(({ BrowserWindow, Menu }) => {
    Menu.getApplicationMenu().getMenuItemById('in-app-browser').click(undefined, BrowserWindow.getAllWindows()[0], {})
  })
  await showBrowser()
  await expectTab('Popup fixture')
  assert.equal(await browser.getByRole('tab').count(), 2)
  await browser.getByRole('button', { name: 'Close Popup fixture', exact: true }).click()
  await expectTab('Second fixture')
  await browser.getByRole('button', { name: 'Close Second fixture', exact: true }).click()
  await browser.waitFor({ state: 'detached' })
  assert.equal(await app.evaluate(({ webContents }) => webContents.getAllWebContents().length), 1)

  await page.locator('.sidebar-settings-trigger').click()
  await page.getByRole('navigation', { name: 'Desktop settings' }).waitFor()
  await showBrowser()
  const fullBrowser = page.locator('.browser-fallback')
  const fullAddress = fullBrowser.getByRole('textbox', { name: 'Address', exact: true })
  await fullAddress.fill(origin + '/long-title')
  await fullAddress.press('Enter')
  const fullTab = fullBrowser.getByRole('tab', { name: longTitle, exact: true })
  await fullTab.waitFor()
  const externalLabel = 'Open in system browser'
  await fullBrowser.getByRole('button', { name: externalLabel, exact: true }).hover()
  await fullTab.focus()
  assert.equal(await page.getByRole('tooltip').count(), 0, 'Browser toolbar controls do not show tooltips')
  await page.reload()
  assert.equal(await app.evaluate(({ webContents }) => webContents.getAllWebContents().length), 1,
    'Reloading the main window must still dispose the browser pages')
  assert.deepEqual(errors, [])
  console.log('Passed chat link, isolated session, history, reload, new tabs, download, URL validation, resize and return to draft')
} finally {
  server.closeAllConnections()
  server.close()
  try { await closeSmokeApp(app) } finally { await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }) }
}
