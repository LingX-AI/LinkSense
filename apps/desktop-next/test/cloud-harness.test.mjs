// Opt-in Electron check after building @linksense/shared. No account or network required.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { _electron } from 'playwright'
import { build } from 'vite'

test('desktop follows the assigned cloud agent across setup, drafts and running tasks', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'linksense-harness-'))
  const entry = join(directory, 'main.cjs')
  let app
  t.after(async () => {
    try { await app?.close() } finally { await rm(directory, { recursive: true, force: true }) }
  })
  await build({
    configFile: false, logLevel: 'error', root: import.meta.dirname, base: './',
    define: { __OPPO_SANS_LICENSE__: 'null' },
    build: {
      outDir: directory, minify: false,
      rollupOptions: { input: join(import.meta.dirname, 'cloud-preview.html') },
    },
  })
  await writeFile(entry, `
    const { app, BrowserWindow } = require('electron')
    app.setPath('userData', __dirname)
    app.whenReady().then(() => new BrowserWindow({
      width: 1120, height: 790, show: false, webPreferences: { backgroundThrottling: false }
    }).loadFile(__dirname + '/cloud-preview.html'))
  `)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [entry], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.waitForLoadState()
  await page.evaluate(() => localStorage.setItem('linksense.language', 'en-US'))
  const open = async query => {
    await page.goto(new URL('cloud-preview.html?' + query, page.url()).href)
    await page.locator('.cloud-workspace').waitFor()
  }
  const name = page.locator('.session-agent')
  const input = page.locator('.cloud-composer-input')
  const send = page.locator('.cloud-send')
  const code = page.getByRole('radio', { name: 'Code', exact: true })
  const work = page.getByRole('radio', { name: 'Work', exact: true })
  await open('server=claude')
  await page.locator('.cloud-draft-agent').filter({ hasText: 'Claude Agent' }).waitFor()
  await input.fill('Unsaved introduction')
  await work.focus()
  await page.keyboard.press('ArrowRight')
  assert.ok(await code.isChecked())
  await page.locator('.code-welcome').getByRole('heading', { name: 'Cloud workspace' }).waitFor()
  assert.equal(await page.locator('.project-picker-trigger').count(), 0)
  await page.getByRole('button', { name: 'Review changes', exact: true }).click()
  assert.match(await input.inputValue(), /^Unsaved introduction\n\nReview the available/)
  assert.ok(await input.evaluate(node => document.activeElement === node))
  const unsent = await input.inputValue()
  await page.reload()
  await page.locator('.cloud-draft-agent').waitFor()
  assert.ok(await code.isChecked())
  assert.equal(await input.inputValue(), unsent)
  await open('server=claude&legacy')
  await name.filter({ hasText: 'Codex' }).waitFor()
  const dock = page.locator('.workspace-shell > .code-inspector')
  await dock.getByText('review.md', { exact: true }).waitFor()
  assert.equal(await dock.locator('.project-directory').count(), 0)
  const window = await app.browserWindow(page)
  await window.evaluate(win => win.setSize(730, 650))
  await dock.waitFor({ state: 'detached' })
  await page.locator('.session-review-toggle').click()
  await page.locator('.session-review').getByText('review.md', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.session-review').waitFor({ state: 'hidden' })
  assert.ok(await page.locator('.session-review-toggle').evaluate(node => document.activeElement === node))
  await window.evaluate(win => win.setSize(1120, 790))
  await dock.waitFor()
  await work.check()
  await dock.waitFor({ state: 'detached' })
  assert.equal(await page.locator('.session-review-toggle').getAttribute('aria-label'), 'Task files')
  await open('server=pi&assigned=claude&running')
  await name.filter({ hasText: 'Claude Agent' }).waitFor()
  await input.fill('Wait for Claude')
  assert.ok(await send.isDisabled())
  await open('server=claude&minimal')
  await page.locator('.cloud-draft-agent').waitFor()
  await input.fill('Keep my text')
  await page.getByText('No model available for this Agent', { exact: true }).waitFor()
  assert.equal(await page.locator('.cloud-composer-warning').count(), 1)
  assert.ok(await send.isDisabled())
  await input.press('Enter')
  assert.equal(await input.inputValue(), 'Keep my text')
  assert.equal(await name.count(), 0)
  await open('server=pi&setup')
  await page.locator('.cloud-gate').waitFor()
  assert.equal(await input.count(), 0)
  await open('server=pi&setup&legacy')
  await name.filter({ hasText: 'Codex' }).waitFor()
  await open('server=dsh&assigned=pi&running')
  await name.filter({ hasText: 'Pi' }).waitFor()
  await input.fill('Guide this turn')
  assert.ok(await send.isEnabled())
  for (const query of ['server=codex&assigned=pi&running&plan', 'server=pi&assigned=dsh&running']) {
    await open(query)
    await name.waitFor()
    await input.fill('Wait for this turn')
    assert.ok(await send.isDisabled())
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(780, 660))
  await open('server=pi&assigned=dsh')
  await page.locator('.cloud-draft-agent').filter({ hasText: 'Pi' }).waitFor()
  await page.evaluate(() => {
    window.calls = []
    Object.assign(window.linksense, {
      linksenseCapabilities: async () => { window.calls.push('skills'); return { items: [] } },
      linksenseKnowledge: async () => { window.calls.push('knowledge'); return { items: [], nextCursor: null } },
      pathForFile: file => file.name,
      linksenseCloudFileMetadata: async path => ({ path, name: path, size: 4, mimeType: 'text/plain' }),
      linksenseCloudUploadAttachment: async () => { window.calls.push('upload'); return { id: 'file' } },
      linksenseCloudSend: async () => { window.calls.push('send'); return { status: 'running', turnId: 'test' } },
    })
  })
  await page.locator('.cloud-resource-trigger').click()
  await page.waitForFunction(() => window.calls.includes('knowledge'))
  assert.equal(await page.locator('.cloud-resource-types').count(), 0)
  await page.keyboard.press('Escape')
  await input.fill('Review this')
  await page.locator('.cloud-file-input').setInputFiles({
    name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('test'),
  })
  await page.getByText('notes.txt', { exact: true }).waitFor()
  await code.check()
  assert.equal(await input.inputValue(), 'Review this')
  assert.equal(await page.locator('.cloud-composer-attachment').count(), 1)
  assert.equal(await page.locator('.workspace-switch').count(), 1)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await work.check()
  await send.click()
  await name.filter({ hasText: 'DeepSeek Harness' }).waitFor()
  await page.getByRole('alert').filter({ hasText: 'DeepSeek Harness' }).waitFor()
  assert.equal(await input.inputValue(), 'Review this')
  assert.deepEqual(await page.evaluate(() => window.calls), ['knowledge'])
  await send.click()
  await page.waitForFunction(() => window.calls.includes('send'))
  assert.deepEqual(await page.evaluate(() => window.calls), ['knowledge', 'upload', 'send'])
  await open('server=codex&assigned=pi')
  await page.evaluate(() => {
    window.linksense.linksenseCapabilities = async () => ({ items: [{
      id: crypto.randomUUID(), type: 'skill', name: 'Draft helper', status: 'active', preference_status: 'enabled',
    }] })
  })
  await page.locator('.cloud-resource-trigger').click()
  await page.locator('.cloud-resource-choices button').filter({ hasText: 'Draft helper' }).click()
  await page.keyboard.press('Escape')
  await input.fill('Review this selection')
  await send.click()
  await name.filter({ hasText: 'Pi' }).waitFor()
  const unsupported = page.locator('.cloud-resource-chips button.is-unavailable')
  await unsupported.waitFor()
  assert.ok(await send.isDisabled())
  await unsupported.click()
  assert.equal(await input.inputValue(), 'Review this selection')
  assert.ok(await send.isEnabled())
  assert.deepEqual(errors, [])
})
