// Headless component test: node --test test/messageTools.test.mjs
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright'
import { build } from 'vite'

test('tool disclosures show public commands and literal outputs while hiding private data', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'linksense-message-tools-'))
  let browser
  t.after(async () => {
    try { await browser?.close() } finally { await rm(directory, { force: true, recursive: true }) }
  })
  await build({
    configFile: false, logLevel: 'error',
    resolve: { alias: { '@': join(import.meta.dirname, '../src/renderer/src') } },
    plugins: [react(), tailwindcss()],
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      outDir: directory,
      minify: false,
      lib: { entry: join(import.meta.dirname, 'messageTools.tsx'),
        formats: ['iife'], name: 'MessageTools', fileName: () => 'check.js', cssFileName: 'check' },
    },
  })
  const html = join(directory, 'check.html')
  await writeFile(html, '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="./check.css"><div id="root"></div><script src="./check.js"></script>')
  browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking'] })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error))
  page.setDefaultTimeout(5000)
  await page.goto(pathToFileURL(html).href)

  const steered = page.locator('#steered')
  await steered.locator('.msg-user').first().waitFor()
  assert.equal(await steered.locator('.msg-user').count(), 2)
  assert.deepEqual(await steered.locator('.bubble').allTextContents(), ['Original prompt', 'Follow-up guidance'])
  assert.deepEqual(
    await steered.locator('.bubble').evaluateAll(elements => elements.map(element => element.getAttribute('data-quote-content'))),
    ['body', 'steer-1'],
  )
  await steered.locator('.msg-user').last().hover()
  await steered.locator('.msg-user').last().getByRole('button', { name: 'Copy message' }).waitFor()

  const finished = page.locator('#finished')
  const work = finished.locator('.work-details-toggle')
  await work.waitFor().catch(error => { throw errors[0] ?? error })
  assert.equal(await work.getAttribute('aria-expanded'), 'false')
  assert.doesNotMatch(await finished.innerHTML(), /INTERNAL_COMPACTION_MARKER/)
  await work.click()
  await finished.getByRole('status').getByText('Context automatically compacted').waitFor()
  await finished.locator('.tool-activity-row').click()
  await finished.getByRole('button', { name: /Ran tests/ }).click()
  assert.equal(await finished.locator('.tool-command').textContent(), 'bash -c "pnpm test"')
  const borderColors = await finished.evaluate((element) => {
    const color = (selector) => {
      const node = element.querySelector(selector)
      return node ? getComputedStyle(node).borderLeftColor : null
    }
    return {
      work: color('.work-details-body'),
      activity: color('.tool-activity-details'),
      tool: color('.tool-details'),
    }
  })
  assert.ok(borderColors.work)
  assert.equal(borderColors.activity, borderColors.work)
  assert.equal(borderColors.tool, borderColors.work)
  assert.equal(await finished.locator('.tool-output').textContent(), '{"content":[{"type":"text","text":"literal JSON"}]}')
  assert.doesNotMatch(await finished.innerHTML(), /INTERNAL_COMPACTION_MARKER/)
  assert.equal(await finished.locator('.dev-server-card').count(), 0)
  assert.doesNotMatch(await finished.textContent(), /Start the development server|No browser URL was reported/)

  const live = page.locator('#live')
  await live.locator('.work-details-toggle .shimmer').waitFor()
  await live.locator('.work-details-toggle').click()
  const activity = live.getByRole('button', { name: 'Running 1 command' })
  await activity.waitFor()
  assert.doesNotMatch(await live.innerHTML(), /sample value/)
  await activity.click()
  const command = live.getByRole('button', { name: /Ran shell command/ })
  await command.waitFor()
  assert.equal(await command.locator('.tool-title').textContent(), 'Ran shell command')
  assert.doesNotMatch(await live.innerHTML(), /sample value/)
  await command.click()
  assert.equal(await live.locator('.tool-command').textContent(), 'env DEMO_MARKER=[redacted] custom-tool --flag')
  assert.doesNotMatch(await live.innerHTML(), /sample value/)
})
