// Exercise the actual Web consent and task forms on a disposable local instance.
// Only the OS browser launcher and the OS dispatch of the custom URL are substituted.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { DESKTOP_HANDOFF_PATH, desktopHandoffTasksSchema } from '@linksense/shared'

const require = createRequire(import.meta.url)
const { _electron } = require('playwright')
const credentials = z.object({ email: z.email(), password: z.string().min(1) }).parse(
  JSON.parse(await readFile(process.env.LINKSENSE_ACCEPTANCE_CREDENTIAL_FILE, 'utf8')),
)
const instance = new URL(process.env.LINKSENSE_ACCEPTANCE_ORIGIN)
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(instance.hostname))
const root = resolve(import.meta.dirname, '..')
const dir = await mkdtemp(join(tmpdir(), 'linksense-web-handoff-'))
const marker = 'Verify-' + randomUUID().slice(0, 8)
const env = { ...process.env, LINKSENSE_DATA_DIR: dir }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
delete env.LINKSENSE_ACCEPTANCE_CREDENTIAL_FILE
let app
let page
let phase = 'start'

async function authorize(authorizationUrl) {
  assert.equal(new URL(authorizationUrl).origin, instance.origin)
  const popup = app.waitForEvent('window')
  await app.evaluate(({ BrowserWindow, session }, url) => {
    const profile = session.fromPartition('handoff-acceptance')
    profile.setPermissionCheckHandler(() => false)
    profile.setPermissionRequestHandler((_sender, _permission, respond) => respond(false))
    const browser = new BrowserWindow({
      width: 1260, height: 880, show: false,
      webPreferences: {
        session: profile, contextIsolation: true, sandbox: true, nodeIntegration: false,
        backgroundThrottling: false,
      },
    })
    globalThis.verificationWindow = browser
    browser.webContents.on('will-navigate', (event, target) => {
      if (target.startsWith('linksense-desktop://')) event.preventDefault()
    })
    browser.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    void browser.loadURL(url)
  }, authorizationUrl)
  const web = await popup
  await web.locator('input[name=email]').waitFor()
  assert.equal(new URL(web.url()).origin, instance.origin)
  await web.locator('input[name=email]').fill(credentials.email)
  await web.locator('input[name=password]').fill(credentials.password)
  await web.locator('form button[type=submit]').first().click()
  await web.locator('dl dd').first().waitFor()
  assert.equal(new URL(web.url()).pathname, '/desktop/authorize')
  await web.locator('button[aria-busy]').last().click()
  const callback = await web.locator('a[href^="linksense-desktop://auth/callback"]').getAttribute('href')
  assert.ok(callback && new URL(callback).searchParams.has('code'))
  await app.evaluate(({ app }, url) => {
    app.emit('open-url', { preventDefault() {} }, url)
  }, callback)
  return web
}

try {
  app = await _electron.launch({ executablePath: require('electron'), args: [root], env })
  page = await app.firstWindow()
  await page.locator('.task-welcome').waitFor()
  await page.evaluate(() => localStorage.setItem('linksense.language', 'en-US'))
  await page.reload()
  await app.evaluate(({ shell }) => {
    shell.openExternal = async url => { globalThis.authorizationUrl = url }
  })
  phase = 'browser login'
  await page.locator('.sidebar-settings-trigger').click()
  await page.getByRole('textbox', { name: 'LinkSense server URL' }).fill(instance.origin)
  await page.getByRole('button', { name: 'Check instance' }).click()
  await page.getByText('Minimum desktop', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  const deadline = Date.now() + 10000
  let url
  while (!url && Date.now() < deadline) {
    url = await app.evaluate(() => globalThis.authorizationUrl)
    if (!url) await page.waitForTimeout(100)
  }
  assert.ok(url)
  const web = await authorize(url)
  const home = page.locator('.task-welcome')
  await home.or(page.getByRole('button', { name: 'Sign out', exact: true })).first().waitFor()
  if (await home.isVisible()) await page.locator('.sidebar-settings-trigger').click()
  phase = 'embedded account settings'
  const windowCount = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  const initialWindows = await windowCount()
  const settings = page.locator('.settings-category-list')
  const security = settings.getByRole('button', { name: 'Security', exact: true })
  const mask = settings.getByRole('button', { name: 'Privacy masking', exact: true })
  await security.click()
  await page.locator('[data-editor-target=security][aria-busy=false]').waitFor()
  const editor = app.context().pages().find(p => new URL(p.url()).pathname === '/settings/security')
  assert.ok(editor)
  await editor.locator('input[type=password]').first().waitFor()
  // These headers render in the isolated account view, outside the desktop renderer.
  const checkDensity = async () => {
    const title = editor.locator('.settings-page-header h1')
    assert.equal(await title.evaluate(el => getComputedStyle(el).fontSize), '18px')
    if (process.platform === 'darwin' || process.platform === 'win32') {
      assert.equal(await title.evaluate(el => getComputedStyle(el).fontFamily),
        await page.locator('body').evaluate(el => getComputedStyle(el).fontFamily))
    }
    assert.ok(await editor.locator('.settings-main').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    const sections = await editor.locator('[data-slot="settings-card"]:visible').evaluateAll(groups =>
      groups.flatMap(group => {
        const heading = group.querySelector('[data-slot="settings-section-header"]')
        const card = group.querySelector(':scope > [data-slot="card"]')
        if (!heading || !card || card.contains(heading)) return []
        const [label, controls] = [heading.getBoundingClientRect(), card.getBoundingClientRect()]
        return Math.abs(label.left - controls.left) <= 1 && label.bottom <= controls.top
      }))
    assert.ok(sections.length > 0 && sections.every(Boolean),
      'Give embedded settings labels the same column as their controls')
  }
  await checkDensity()
  assert.equal(await editor.locator('#current-password').evaluate(input => getComputedStyle(input).fontSize), '13px')
  assert.ok(await editor.locator('#current-password').evaluate(input => {
    const label = input.labels[0].getBoundingClientRect()
    const field = input.getBoundingClientRect()
    return field.top >= label.bottom && Math.abs(label.left - field.left) <= 1
  }), 'Keep the password field below its label')
  assert.ok(await editor.locator('#current-password').evaluate(input => {
    if (matchMedia('(forced-colors: active), (prefers-contrast: more)').matches) return true
    const card = getComputedStyle(input.closest('[data-slot="card"]'))
    const field = getComputedStyle(input)
    return card.backgroundColor !== field.backgroundColor && card.borderTopColor === 'rgba(0, 0, 0, 0)'
  }), 'the isolated account editor uses the same unframed groups as desktop settings')
  assert.equal(await windowCount(), initialWindows)
  assert.equal(await editor.locator('.settings-sidebar').count(), 0)
  assert.equal(await editor.evaluate(() => typeof window.linksense), 'undefined')
  // Returning to the currently highlighted page can supersede a leave
  // check that hasn't completed yet. The most recent click must win.
  await editor.locator('#current-password').fill('x')
  await page.evaluate(() => {
    const items = Array.from(document.querySelectorAll('.settings-category-list button'))
    items.find(item => item.title === 'Privacy masking').click()
    items.find(item => item.title === 'Security').click()
  })
  const backToSecurity = editor.getByRole('button', { name: 'Discard Changes' })
  await backToSecurity.click()
  await editor.getByRole('alertdialog').waitFor({ state: 'hidden' })
  assert.equal(await security.getAttribute('aria-current'), 'page')
  await editor.locator('#current-password').fill('')
  await mask.click()
  await security.click()
  await mask.click()
  await editor.waitForURL(url => url.pathname === '/settings/mask')
  await editor.locator('form[aria-labelledby=privacy-masking-title]').waitFor()
  assert.equal(await windowCount(), initialWindows)
  assert.equal(new URL(editor.url()).pathname, '/settings/mask')
  await checkDensity()
  phase = 'unsaved account settings'
  const privacyToggle = editor.getByRole('switch', { name: 'Enable privacy masking', exact: true })
  // The settings pane can be much narrower than the desktop window.
  const [width, height] = await app.evaluate(({ BrowserWindow }) => {
    const host = BrowserWindow.getAllWindows().find(win => win.contentView.children.length)
    const original = host.getContentSize()
    host.setContentSize(900, 700)
    return original
  })
  await editor.waitForFunction(() => window.innerWidth < 768)
  assert.ok(await privacyToggle.evaluate(toggle => {
    const row = toggle.closest('.settings-field-row')
    return row.scrollWidth <= row.clientWidth + 1 &&
      Math.abs(row.getBoundingClientRect().right - toggle.getBoundingClientRect().right) <= 1
  }), 'Keep the privacy switch aligned with the end of the field row')
  const privacyBefore = await privacyToggle.getAttribute('aria-checked')
  await privacyToggle.click()
  await security.click()
  await editor.getByRole('button', { name: 'Stay on Page' }).click()
  assert.equal(await mask.getAttribute('aria-current'), 'page')
  assert.notEqual(await privacyToggle.getAttribute('aria-checked'), privacyBefore)
  await privacyToggle.click()
  const personalization = settings.getByRole('button', { name: 'Personalization', exact: true })
  await personalization.click()
  const instructions = editor.locator('#custom-instructions')
  assert.equal(await instructions.evaluate(el => getComputedStyle(el).fontSize), '13px')
  await app.evaluate(({ BrowserWindow }, [w, h]) => {
    BrowserWindow.getAllWindows().find(win => win.contentView.children.length).setContentSize(w, h)
  }, [width, height])
  await instructions.fill(marker)
  await security.click()
  await editor.getByRole('button', { name: 'Stay on Page' }).click()
  assert.equal(await personalization.getAttribute('aria-current'), 'page')
  assert.equal(await instructions.inputValue(), marker)
  // Playwright's DOM keypress bypasses Electron's before-input-event.
  await instructions.click()
  await app.evaluate(({ BrowserWindow }) => {
    const host = BrowserWindow.getAllWindows().find(win => win.contentView.children.length)
    const child = host.contentView.children[0].webContents
    child.focus()
    for (const type of ['keyDown', 'keyUp']) child.sendInputEvent({
      type, keyCode: 'K', modifiers: [process.platform === 'darwin' ? 'meta' : 'control'],
    })
  })
  await page.locator('.settings-search input:focus').waitFor()
  await page.locator('.sidebar-back-to-app').click()
  await editor.getByRole('button', { name: 'Stay on Page' }).click()
  assert.equal(await instructions.inputValue(), marker)
  assert.equal(await windowCount(), initialWindows)
  const editorClosed = editor.waitForEvent('close')
  phase = 'device consent'
  await page.getByRole('button', { name: 'Device & permissions', exact: true }).click()
  const discard = editor.getByRole('button', { name: 'Discard Changes' })
  await discard.waitFor()
  // Switching to a native page destroys the child during the click.
  await discard.click().catch(error => {
    if (!editor.isClosed()) throw error
  })
  await editorClosed
  assert.equal(await page.locator('#settings-panel-device').isVisible(), true)
  const summary = page.locator('.capability-summary')
  await summary.waitFor()
  const counts = (await summary.locator('span').allTextContents()).slice(0, 2).map(text => Number.parseInt(text, 10))
  assert.ok(counts.length === 2 && counts.every(Number.isInteger))
  const available = counts.filter(count => count > 0)
  const groups = page.locator('.capability-details')
  assert.equal(await groups.count(), available.length, 'Only non-empty lists can be expanded')
  for (const [index, size] of available.entries()) {
    const group = groups.nth(index)
    await group.locator('summary').press('Enter')
    assert.equal(await group.locator('.settings-row:visible').count(), size)
    await group.locator('summary').press('Space')
    assert.equal(await group.evaluate(el => el.open), false)
  }
  await page.getByRole('button', { name: 'Allow Web handoff', exact: true }).click()
  await page.getByRole('button', { name: 'Disable Web handoff', exact: true }).waitFor()
  await page.locator('.sidebar-back-to-app').click()
  const input = page.locator('.composer-area .composer-command-input [role="textbox"]:visible')
  phase = 'cross-location draft'
  await input.fill(marker)
  const move = async location => {
    await page.locator('.task-location-picker > button:visible').click()
    await page.getByRole('menuitemradio', { name: new RegExp('^' + location) }).click()
  }
  await move('Cloud')
  const cloud = page.getByRole('textbox', { name: 'Message the cloud agent' })
  await cloud.waitFor()
  assert.equal(await cloud.innerText(), marker)
  await cloud.fill(marker + ' local')
  await move('Local')
  await input.waitFor()
  assert.equal(await input.innerText(), marker + ' local')
  phase = 'first local turn'
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await page.locator('.msg-assistant.status-done').first().waitFor({ timeout: 90000 })
  await page.locator('.execution-mode-badge').filter({ hasText: 'Available on Web' }).waitFor()
  assert.equal(await page.locator('.task-location-picker:visible').count(), 0)
  phase = 'Web listing'
  await web.goto(new URL('/desktop-tasks', instance).href, { waitUntil: 'domcontentloaded' })
  const row = web.locator('a[href^="/desktop-tasks/"]:visible').filter({ hasText: marker }).last()
  await row.waitFor()
  // The isolated instance may also offer its own Web update dialog.
  await web.keyboard.press('Escape')
  await row.click()
  for (const round of [1, 2]) {
    phase = 'Web follow-up ' + round
    const form = web.locator('form:has(textarea)').last()
    const text = 'Continue ' + round + ' ' + marker
    await form.locator('textarea:not([readonly])').fill(text)
    await form.locator('button[type=submit]').click()
    await web.getByText(text, { exact: true }).first().waitFor()
    await page.locator('.msg-assistant.status-done').nth(round).waitFor({ timeout: 90000 })
    assert.equal(await page.locator('.msg-user').filter({ hasText: text }).count(), 1)
  }
  phase = 'revocation'
  const taskId = new URL(web.url()).pathname.split('/').at(-1)
  assert.ok(z.uuid().safeParse(taskId).success)
  await page.evaluate(() => window.linksense.setDesktopHandoffEnabled(false))
  const [response] = await Promise.all([
    web.waitForResponse(response => new URL(response.url()).pathname === DESKTOP_HANDOFF_PATH + '/tasks' && response.ok()),
    web.goto(new URL('/desktop-tasks', instance).href),
  ])
  const { items } = desktopHandoffTasksSchema.parse((await response.json()).data)
  assert.ok(!items.some(task => task.id === taskId))
  console.log('Web login, local task, two Web follow-ups and device revocation passed')
} catch {
  // Playwright errors can include typed credentials or authorization URLs.
  console.error('Desktop handoff failed during ' + phase)
  process.exitCode = 1
} finally {
  if (page && !page.isClosed()) {
    await page.evaluate(async () => {
      if ((await window.linksense.desktopHandoffStatus()).enabled) await window.linksense.setDesktopHandoffEnabled(false)
    }).catch(() => { process.exitCode = 1 })
  }
  if (app) await app.close()
  await rm(dir, { recursive: true, force: true })
}
