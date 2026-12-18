// Exercise the chat header and project previews in an isolated, restored local task.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron } from 'playwright'
import { closeSmokeApp } from './close-smoke-app.mjs'

const root = resolve(import.meta.dirname, '..')
const directory = await mkdtemp(join(tmpdir(), 'linksense-browser-ui-'))
const env = { ...process.env, LINKSENSE_DATA_DIR: directory, CODEX_HOME: join(directory, 'codex'),
  CLAUDE_CONFIG_DIR: join(directory, 'claude') }
for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'LINKSENSE_AGENT_TRANSPORT', 'LINKSENSE_CORE_BIN']) delete env[key]
const installed = process.argv[2]
let app
try {
  app = await _electron.launch({
    executablePath: installed || createRequire(import.meta.url)('electron'), args: installed ? [] : [root], env,
  })
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory)
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.name))
  page.setDefaultTimeout(15000)
  await page.locator('.task-welcome').waitFor()
  const task = await page.evaluate(async () => {
    localStorage.setItem('linksense.language', 'en-US')
    const task = await window.linksense.request('task.create', { title: 'Browser Use regression' })
    const { cwd } = await window.linksense.request('task.context', { task_id: task.id })
    return { ...task, cwd }
  })
  await writeFile(join(task.cwd, 'report.md'), '# File preview intact')
  const db = new DatabaseSync(join(directory, 'linksense.db'))
  try {
    db.prepare('INSERT INTO messages(id,task_id,role,agent,parts,status,created_at) VALUES(?,?,?,?,?,?,?)')
      .run('fixture', task.id, 'assistant', 'codex', JSON.stringify([{ type: 'text', text: '[View report](report.md)' }]), 'done', new Date().toISOString())
  } finally { db.close() }

  for (const width of [1200, 850]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 720), width)
    await page.reload()
    await page.locator('.recent-task button[data-location=local]').filter({ hasText: task.title }).click()
    const report = page.getByRole('link', { name: 'View report' })
    await report.waitFor()
    assert.equal(await page.getByRole('button', { name: /open (task )?browser/i }).count(), 0, 'No browser launcher in chat')
    assert.equal(await page.locator('.preview-toggle, .browser-panel').count(), 0)
    await report.click()
    await page.locator('.workbench-markdown h1').filter({ hasText: 'File preview intact' }).waitFor()
    assert.equal(await page.locator('.preview-toggle').count(), 1)
    assert.equal(await page.getByRole('button', { name: /new browser tab/i }).count(), 0)
    await page.getByRole('button', { name: 'Close report.md', exact: true }).click()
    await page.locator('.workbench-panel').waitFor({ state: 'detached' })
    assert.equal(await page.locator('.preview-toggle').count(), 0)
    console.log('File-only workbench and chat header passed at', width)
  }
  assert.deepEqual(await page.evaluate(() => Object.keys(window.linksense).filter(key => /^(on)?browser/i.test(key))), [])
  assert.deepEqual(errors, [])
} finally {
  try { await closeSmokeApp(app) } finally { await rm(directory, { recursive: true, force: true, maxRetries: 5 }) }
}
