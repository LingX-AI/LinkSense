// Opt-in Electron component test: node --test test/cloud-composer-removal.test.mjs
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { _electron } from 'playwright'
import { build } from 'vite'
import tailwindcss from '@tailwindcss/vite'

async function composer(t) {
  const directory = await mkdtemp(join(tmpdir(), 'linksense-composer-'))
  const entry = join(directory, 'main.cjs')
  let app
  t.after(async () => {
    try { await app?.close() } finally { await rm(directory, { force: true, recursive: true }) }
  })
  await build({
    configFile: false, logLevel: 'error',
    plugins: [tailwindcss()],
    resolve: { alias: { '@': join(import.meta.dirname, '../src/renderer/src') } },
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      outDir: directory,
      cssCodeSplit: false,
      rollupOptions: { output: { assetFileNames: 'check.[ext]' } },
      lib: { entry: join(import.meta.dirname, 'cloud-composer-removal.tsx'),
        formats: ['iife'], name: 'Removal', fileName: () => 'check.js' },
    },
  })
  await writeFile(join(directory, 'check.html'), '<body><link rel="stylesheet" href="./check.css"><script src="./check.js"></script></body>')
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
  return page
}

test('saving or editing a prompt never submits the cloud draft or removes its attachment', async t => {
  const page = await composer(t)
  await page.locator('.composer-add-trigger').click()
  await page.locator('[data-cloud-add="prompts"]').click()
  const dialog = page.locator('.prompt-library-dialog')
  await dialog.locator('.prompt-library-empty button').click()
  await dialog.locator('.prompt-library-input').fill('Review')
  await dialog.locator('.prompt-library-textarea').fill('Check this change')
  await dialog.locator('button[type=submit]').click()
  await dialog.locator('.prompt-library-content').waitFor()
  assert.equal(await page.locator('#sends').textContent(), '0')
  await dialog.locator('.prompt-library-edit').click()
  await dialog.locator('.prompt-library-textarea').fill('Updated prompt')
  await dialog.locator('.prompt-library-input').fill('🧪'.repeat(120))
  assert.ok(await dialog.locator('button[type=submit]').isEnabled())
  await dialog.locator('.prompt-library-input').fill('Review')
  await dialog.locator('.prompt-library-input').press('Enter')
  assert.equal(await dialog.locator('.prompt-library-content').textContent(), 'Updated prompt')
  assert.equal(await page.locator('#sends').textContent(), '0')
  assert.equal(await page.locator('.cloud-composer-attachment-remove').count(), 1)
  assert.equal(await page.locator('.cloud-composer-area .cm-content').textContent(), 'draft')
  const search = dialog.getByRole('searchbox')
  await search.fill('missing')
  await dialog.locator('.prompt-library-empty').waitFor()
  await search.fill('updated')
  await dialog.locator('.prompt-library-edit').click()
  const textarea = dialog.locator('.prompt-library-textarea')
  await textarea.fill('Unsaved edit')
  await page.evaluate(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'linksense:prompt-library') throw new DOMException('test quota', 'QuotaExceededError')
      return original.call(this, key, value)
    }
  })
  await textarea.press('Control+Enter')
  await dialog.getByRole('alert').waitFor()
  assert.equal(await textarea.inputValue(), 'Unsaved edit')
  assert.equal(await page.locator('#sends').textContent(), '0')
  await page.keyboard.press('Escape')
  assert.equal(await dialog.locator('.prompt-library-content').textContent(), 'Updated prompt')
})

test('a pending cloud attachment removal blocks repeated clicks and send until it settles', async t => {
  const page = await composer(t)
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

test('the management titlebar exposes one level-one heading', async t => {
  const page = await composer(t)
  await page.locator('.main-title').waitFor()
  assert.equal(await page.getByRole('heading', { level: 1, name: 'My resources' }).count(), 1)
})
