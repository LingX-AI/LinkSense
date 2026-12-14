// Opt-in Electron component test: node --test test/cloud-composer-removal.test.mjs
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { _electron } from 'playwright'
import { build } from 'vite'

test('a pending cloud attachment removal blocks repeated clicks and send until it settles', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'linksense-composer-'))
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
      lib: { entry: join(import.meta.dirname, 'cloud-composer-removal.tsx'),
        formats: ['iife'], name: 'Removal', fileName: () => 'check.js' },
    },
  })
  await writeFile(join(directory, 'check.html'), '<body><script src="./check.js"></script></body>')
  await writeFile(entry, `
    const { app, BrowserWindow } = require('electron')
    app.setPath('userData', __dirname)
    app.whenReady().then(() => new BrowserWindow({ show: false }).loadFile(__dirname + '/check.html'))
  `)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [entry], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(5000)
  const remove = page.locator('.cloud-composer-attachment-remove')
  const send = page.locator('.cloud-send')
  await remove.click()
  await page.locator('#finish').waitFor()
  await remove.evaluate(button => button.click())
  assert.equal(await page.locator('#attempts').textContent(), '1')
  assert.ok(await remove.isDisabled())
  assert.ok(await send.isDisabled())
  await page.locator('#finish').click()
  await page.locator('#finish').waitFor({ state: 'hidden' })
  await remove.click()
  assert.equal(await page.locator('#attempts').textContent(), '2')
  await page.locator('#finish').click()
  await remove.waitFor({ state: 'detached' })
  assert.ok(await send.isEnabled())
})
