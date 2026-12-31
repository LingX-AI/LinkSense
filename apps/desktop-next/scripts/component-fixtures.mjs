// Component fixture screenshots for renderer review and visual regression.
// Builds a standalone Electron preview from test/component-fixture.html, renders
// each registered fixture at several widths/themes, and saves PNGs without ever
// showing or focusing a window.
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron } from 'playwright'
import { build } from 'vite'
import tailwindcss from '@tailwindcss/vite'

function parseArgs(argv) {
  const options = {
    out: join(import.meta.dirname, '..', 'test-results', 'component-fixtures'),
    fixture: null,
    width: null,
    theme: null,
  }
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]
    const value = argv[index + 1]
    if (flag === '--out' && value) { options.out = value; index++ }
    else if (flag === '--fixture' && value) { options.fixture = value; index++ }
    else if (flag === '--width' && value) { options.width = Number(value); index++ }
    else if (flag === '--theme' && value) { options.theme = value; index++ }
    else throw new Error(`Unknown argument: ${flag}`)
  }
  if (options.theme && !['light', 'dark'].includes(options.theme)) throw new Error('--theme must be light or dark')
  if (options.width !== null && (!Number.isFinite(options.width) || options.width <= 0)) throw new Error('--width must be positive')
  return options
}

const options = parseArgs(process.argv.slice(2))
const directory = await mkdtemp(join(tmpdir(), 'linksense-component-fixtures-'))
const entry = join(directory, 'main.cjs')
const root = join(import.meta.dirname, '..', 'test')
let app
try {
  process.env.NODE_ENV = 'development'
  await build({
    mode: 'development',
    define: { __OPPO_SANS_LICENSE__: 'null', 'process.env.NODE_ENV': '"development"' },
    configFile: false,
    logLevel: 'error',
    root,
    base: './',
    plugins: [tailwindcss()],
    resolve: { alias: { '@': join(import.meta.dirname, '..', 'src', 'renderer', 'src') } },
    build: {
      outDir: directory,
      minify: false,
      rollupOptions: { input: join(root, 'component-fixture.html') },
    },
  })
  await writeFile(entry, `
    const { app, BrowserWindow } = require('electron')
    app.commandLine.appendSwitch('force-device-scale-factor', '1')
    app.setPath('userData', __dirname)
    app.whenReady().then(() => new BrowserWindow({
      width: 860, height: 720, show: false,
      webPreferences: { backgroundThrottling: false }
    }).loadFile(__dirname + '/component-fixture.html'))
  `)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  app = await _electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: [entry],
    env,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.waitForLoadState()
  await page.waitForFunction(() => window.__fixture?.ready === true)
  const listed = await page.evaluate(() => window.__fixture.list())
  const fixtures = options.fixture ? listed.filter(item => item.id === options.fixture) : listed
  if (!fixtures.length) throw new Error(`No fixture matched ${options.fixture ?? '(all)'}`)
  await mkdir(options.out, { recursive: true })
  const shots = []
  for (const fixture of fixtures) {
    for (const theme of options.theme ? [options.theme] : ['light', 'dark']) {
      for (const width of options.width ? [options.width] : fixture.widths) {
        await page.evaluate(
          ({ id, width, theme }) => window.__fixture.set({ id, width, theme }),
          { id: fixture.id, width, theme },
        )
        const file = join(options.out, `${fixture.id}--${theme}--${width}.png`)
        await page.locator('[data-fixture-root]').screenshot({ path: file })
        const snapshot = await page.evaluate(() => window.__fixture.snapshot())
        if (!snapshot.text.trim()) throw new Error(`Fixture ${fixture.id} rendered empty`)
        shots.push({ fixture: fixture.id, theme, width, file })
      }
    }
  }
  if (errors.length) throw new Error(errors.join('\n'))
  console.log(JSON.stringify({ out: options.out, shots }, null, 2))
} finally {
  await app?.close().catch(() => undefined)
  await rm(directory, { recursive: true, force: true })
}