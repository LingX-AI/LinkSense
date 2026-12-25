// Opt-in long-transcript benchmark for the chat renderer.
// Builds a standalone Electron preview from test/chat-benchmark.html and prints JSON metrics.
// Not a CI time gate: compare runs on the same machine before/after a renderer change.
import { createRequire } from 'node:module'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron } from 'playwright'
import { build } from 'vite'
import tailwindcss from '@tailwindcss/vite'

const directory = await mkdtemp(join(tmpdir(), 'linksense-chat-bench-'))
const entry = join(directory, 'main.cjs')
const root = join(import.meta.dirname, '..', 'test')
let app
try {
  process.env.NODE_ENV = 'development'
  await build({
    mode: 'development', define: { __OPPO_SANS_LICENSE__: 'null', 'process.env.NODE_ENV': '"development"' },
    configFile: false, logLevel: 'error', root, base: './',
    resolve: { alias: { '@': join(import.meta.dirname, '..', 'src', 'renderer', 'src') } },
    plugins: [tailwindcss()],
    build: {
      outDir: directory, minify: false,
      rollupOptions: { input: join(root, 'chat-benchmark.html') },
    },
  })
  await writeFile(entry, `
    const { app, BrowserWindow } = require('electron')
    app.setPath('userData', __dirname)
    app.whenReady().then(() => new BrowserWindow({
      width: 1180, height: 820, show: false,
      webPreferences: { backgroundThrottling: false }
    }).loadFile(__dirname + '/chat-benchmark.html'))
  `)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  app = await _electron.launch({
    executablePath: createRequire(import.meta.url)('electron'), args: [entry], env,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.waitForLoadState()
  await page.evaluate(() => localStorage.setItem('linksense.language', 'en-US'))
  await page.reload()
  await page.waitForFunction(() => window.__bench?.ready === true)
  await page.waitForTimeout(300)
  const initial = await page.evaluate(() => window.__bench.take())
  const history = await page.evaluate(() => window.__bench.loadEarlier())
  await page.evaluate(() => window.__bench.stream(false))
  const streaming = await page.evaluate(() => window.__bench.stream(true))
  if (errors.length) throw new Error(errors.join('\n'))
  console.log(JSON.stringify({ initial, history, streaming }, null, 2))
} finally {
  await app?.close().catch(() => undefined)
  await rm(directory, { recursive: true, force: true })
}
