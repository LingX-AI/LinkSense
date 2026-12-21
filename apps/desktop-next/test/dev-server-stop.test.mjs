// Opt-in Electron component test: node --test test/dev-server-stop.test.mjs
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { _electron } from 'playwright'
import { build } from 'vite'

test('failed Dev Server stops unlock the list, detail and transcript controls for retry', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'linksense-dev-stop-'))
  const entry = join(directory, 'main.cjs')
  let app
  t.after(async () => {
    try { await app?.close() } finally { await rm(directory, { force: true, recursive: true }) }
  })
  await build({
    configFile: false, logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      outDir: directory,
      lib: { entry: join(import.meta.dirname, 'dev-server-stop.tsx'),
        formats: ['iife'], name: 'DevStop', fileName: () => 'check.js' },
    },
  })
  await writeFile(join(directory, 'check.html'), `<!doctype html><meta charset="utf-8"><body><script>
      window.onerror = (message, source, line, column) => {
        document.body.dataset.error = [message, source, line, column].join(' ');
      };
    </script><script src="./check.js"></script></body>`)
  await writeFile(entry, `
    const { app, BrowserWindow } = require('electron')
    app.setPath('userData', __dirname)
    app.whenReady().then(() => new BrowserWindow({ show: false }).loadFile(__dirname + '/check.html'))
  `)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [entry], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(4000)
  const pending = page.locator('#pending')
  async function rejectStop(button, count, reopen = async () => {}) {
    await button.click()
    await pending.waitFor({ state: 'attached' })
    await reopen()
    assert.ok(await button.isDisabled())
    await button.evaluate(element => element.click())
    assert.equal(await page.locator('#attempts').textContent(), String(count))
    await page.evaluate(() => window.dispatchEvent(new Event('fixture.stop.failed')))
    await pending.waitFor({ state: 'detached' })
    assert.ok(await button.isEnabled())
  }

  const review = page.locator('.session-review-toggle')
  await page.waitForFunction(() => document.body.dataset.error || document.querySelector('.session-review-toggle'))
  assert.equal(await page.locator('body').getAttribute('data-error'), null)
  await review.click()
  const row = page.locator('.session-dev-server-entry')
  await rejectStop(row.getByRole('button', { name: 'Stop server' }), 1)
  await row.getByRole('button', { name: 'Fixture server · Running' }).click()
  const detail = page.locator('.session-dev-server-detail').getByRole('button', { name: 'Stop server' })
  await rejectStop(detail, 2)
  await rejectStop(detail, 3)
  await page.keyboard.press('Escape')

  const actions = page.getByRole('button', { name: 'Server actions' })
  const menuStop = page.getByRole('menuitem', { name: 'Stop server' })
  await actions.click()
  await rejectStop(menuStop, 4, () => actions.click())
})
