/* global process, console */
import { build } from 'vite'
import { _electron } from 'playwright'
import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import assert from 'node:assert/strict'

const require = createRequire(import.meta.url)
const directory = await mkdtemp(join(tmpdir(), 'linksense-icons-'))
const root = resolve(import.meta.dirname, '..')
const fixturePath = join(directory, 'fixture', 'desktop-icons.cjs')
await build({
  configFile: false, publicDir: false, logLevel: 'error',
  build: {
    ssr: join(root, 'test/fixtures/desktop-icons-main.ts'),
    outDir: dirname(fixturePath),
    rollupOptions: {
      external: ['electron'],
      output: { format: 'cjs', entryFileNames: 'desktop-icons.cjs' },
    },
  },
  plugins: [{
    name: 'native-icon-fixture', enforce: 'pre',
    resolveId(source, importer) {
      if (importer && source.endsWith('?asset')) {
        return '\0icon:' + resolve(dirname(importer), source.slice(0, -6))
      }
    },
    load(id) {
      if (id.startsWith('\0icon:')) return 'export default ' + JSON.stringify(id.slice(6))
    },
  }],
})
const env = { ...process.env, LINKSENSE_DATA_DIR: directory }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
let application
try {
  application = await _electron.launch({ executablePath: require('electron'), args: [fixturePath], env })
  assert.equal(await application.evaluate(({ app }) => app.getPath('userData')), directory)
  await application.firstWindow()
  const state = await application.evaluate((electron, file) => {
    const fixture = process.getBuiltinModule('module').createRequire(file)(file)
    const { desktop } = fixture
    const pixel = (image, x, y, scaleFactor = 1) => {
      const bitmap = image.toBitmap({ scaleFactor })
      const offset = 4 * (image.getSize().width * scaleFactor * y + x)
      return Array.from(bitmap.subarray(offset, offset + 4))
    }
    const tile = [[0, 0], [88, 512], [186, 512], [380, 380], [666, 666]]
      .map(([x, y]) => pixel(desktop.icon, x, y))
    const mask = [1, 2].map(scale => [[5, 4], [5, 13], [13, 13], [13, 4], [0, 0]]
      .map(([x, y]) => pixel(desktop.trayImage, x * scale, y * scale, scale)[3]))
    return { tile, mask, icon: desktop.icon.getSize(), tray: desktop.trayImage.getSize(), scales: desktop.trayImage.getScaleFactors(),
      template: desktop.trayImage.isTemplateImage(), dockIconSet: fixture.dockIconSet,
      bounds: desktop.getTray().getBounds(), name: electron.app.getName() }
  }, fixturePath)
  assert.deepEqual(state.icon, { width: 1024, height: 1024 })
  if (process.platform === 'darwin') {
    assert.equal(state.dockIconSet, true)
    assert.equal(state.template, true)
    assert.deepEqual(state.tray, { width: 18, height: 18 })
    for (const alpha of state.mask) assert.deepEqual(alpha, [255, 255, 255, 0, 0])
    const [corner, margin, white, blue, cyan] = state.tile
    assert.equal(corner[3], 0)
    assert.equal(margin[3], 0)
    assert.ok(white.every(value => value >= 248))
    // Electron's macOS native bitmap uses BGRA channel order.
    assert.ok(blue[0] > 225 && blue[1] < 130 && blue[2] < 70)
    assert.ok(cyan[0] > 220 && cyan[1] > 170 && cyan[2] < 70)
    assert.deepEqual(state.scales, [1, 2])
    assert.ok(state.bounds.width > 0 && state.bounds.height > 0, 'Real menu bar item must be installed')
  }
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide())
  assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false)
  await application.evaluate((_, file) => { process.getBuiltinModule('module').createRequire(file)(file).desktop.getTray().emit('click') }, fixturePath)
  assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), true)
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].destroy())
  await application.evaluate((_, file) => { process.getBuiltinModule('module').createRequire(file)(file).desktop.getTray().emit('click') }, fixturePath)
  assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1)
  const toggles = await application.evaluate((_, file) => {
    const { desktop } = process.getBuiltinModule('module').createRequire(file)(file)
    desktop.setTrayEnabled(false)
    const hidden = desktop.getTray() === null
    desktop.setTrayEnabled(true)
    const shown = desktop.getTray() !== null
    const handle = desktop.getTray()
    desktop.dispose()
    return { hidden, shown, destroyed: handle.isDestroyed() }
  }, fixturePath)
  assert.deepEqual(toggles, { hidden: true, shown: true, destroyed: true })
  console.log(JSON.stringify({ passed: true, ...state, clickRestoresWindow: true, clickReopensWindow: true, toggles }))
} finally {
  await application?.close()
  await rm(directory, { recursive: true, force: true })
}

// Also launch the actual built v2 entrypoint: verifies bundled asset paths, not
// just the fixture's source imports. Never use the normal LinkSense data folder.
const appDirectory = await mkdtemp(join(tmpdir(), 'linksense-icons-app-'))
const realApp = await _electron.launch({ executablePath: require('electron'), args: [root],
  env: { ...env, LINKSENSE_DATA_DIR: appDirectory, LINKSENSE_CORE_BIN: join(root, 'core/target/release/linksense-core') } })
try {
  assert.equal(await realApp.evaluate(({ app }) => app.getPath('userData')), appDirectory)
  const page = await realApp.firstWindow()
  await page.locator('.task-welcome').waitFor()
  console.log(JSON.stringify({ builtAppStarted: true }))
} finally {
  await realApp.close()
  await rm(appDirectory, { recursive: true, force: true })
}
