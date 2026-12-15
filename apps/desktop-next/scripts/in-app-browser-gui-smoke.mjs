// Exercise the desktop window and its native, isolated Chromium view with a local HTTP fixture.
/* global document, localStorage, window */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron } from 'playwright'
import { fixtureCodex } from './fixture-codex.mjs'

const require = createRequire(import.meta.url)
const root = join(import.meta.dirname, '..')
const directory = await realpath(await mkdtemp(join(tmpdir(), 'linksense-in-app-browser-')))
const seen = []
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
  const title = request.url === '/second' ? 'Second fixture' : request.url === '/popup' ? 'Popup fixture' : 'First fixture'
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
  for (const provider of ['CLAUDE', 'PI', 'DSH']) env['LINKSENSE_' + provider + '_BIN'] = join(directory, 'missing')
  app = await _electron.launch({ executablePath: require('electron'), args: [root], env })
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory)
  const page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const composer = page.locator('.composer-area textarea')
  await composer.waitFor()
  const task = await page.evaluate(async () => {
    localStorage.setItem('linksense.language', 'en-US')
    return window.linksense.request('task.create', { title: 'Browser smoke fixture', project_id: null })
  })
  const database = new DatabaseSync(join(directory, 'linksense.db'))
  database.prepare('INSERT INTO messages(id,task_id,role,agent,parts,status,created_at) VALUES(?,?,?,?,?,?,?)').run(
    'browser-fixture', task.id, 'assistant', 'codex',
    JSON.stringify([{ type: 'text', text: `[Open fixture webpage](${origin}/first)` }]), 'done', new Date().toISOString(),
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
  await composer.fill('Keep the original composer draft')
  await page.getByRole('link', { name: 'Open fixture webpage', exact: true }).click()
  const browser = page.getByRole('dialog', { name: 'In-app Browser', exact: true })
  const address = browser.getByRole('textbox', { name: 'Address', exact: true })
  const expectTab = async name => browser.getByRole('tab', { name, exact: true, selected: true }).waitFor()
  const visibleContents = () => app.evaluate(({ BrowserWindow }) => {
    const parent = BrowserWindow.getAllWindows()[0]
    const contents = parent.contentView.children.find(view => view.webContents && view.webContents !== parent.webContents)
    return contents ? { id: contents.webContents.id, bounds: contents.getBounds() } : null
  })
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
  const parent = await app.browserWindow(page)
  await parent.evaluate(win => win.setSize(760, 560))
  await page.waitForFunction(() => window.innerWidth === 760)
  const surface = browser.getByRole('tabpanel')
  const box = await surface.boundingBox()
  for (let attempt = 0; attempt < 20; attempt++) {
    const view = await visibleContents()
    if (view?.bounds.width === 760 && view.bounds.y === Math.round(box.y)) break
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  const resized = await visibleContents()
  assert.deepEqual(resized.bounds, { x: 0, y: Math.round(box.y), width: 760, height: Math.round(box.height) })
  await app.evaluate(({ webContents }, { id, modifier }) => {
    const contents = webContents.fromId(id)
    contents.focus()
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'L', modifiers: [modifier] })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'L', modifiers: [modifier] })
  }, { id: resized.id, modifier: process.platform === 'darwin' ? 'meta' : 'control' })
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
  await browser.getByRole('button', { name: 'Back to app', exact: true }).click()
  await browser.waitFor({ state: 'detached' })
  assert.equal(await visibleContents(), null)
  assert.equal(await composer.inputValue(), 'Keep the original composer draft')
  await app.evaluate(({ BrowserWindow, Menu }) => {
    Menu.getApplicationMenu().getMenuItemById('in-app-browser').click(undefined, BrowserWindow.getAllWindows()[0], {})
  })
  await expectTab('Popup fixture')
  assert.equal(await browser.getByRole('tab').count(), 2)
  await browser.getByRole('button', { name: 'Close Popup fixture', exact: true }).click()
  await expectTab('Second fixture')
  await browser.getByRole('button', { name: 'Close Second fixture', exact: true }).click()
  await browser.waitFor({ state: 'detached' })
  assert.equal(await app.evaluate(({ webContents }) => webContents.getAllWebContents().length), 1)
  assert.deepEqual(errors, [])
  console.log('Passed chat link, isolated session, history, reload, new tabs, download, URL validation, resize and return to draft')
} finally {
  server.closeAllConnections()
  server.close()
  try { await app?.close() } finally { await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }) }
}
