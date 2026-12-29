// Deterministic real Electron/Core regression. Uses only isolated fixture files/SQLite.
/* global window, document, localStorage, getComputedStyle, matchMedia */
import { createRequire } from 'node:module'
import { workbook } from '../test/spreadsheetFixture.ts'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, mkdir, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtureCodex } from './fixture-codex.mjs'
import { fileURLToPath, URL } from 'node:url'
import process from 'node:process'
import console from 'node:console'
import assert from 'node:assert/strict'
import { closeSmokeApp } from './close-smoke-app.mjs'

const require = createRequire(import.meta.url)
const { _electron } = require(process.env.LINKSENSE_PLAYWRIGHT_MODULE || 'playwright')
const root = fileURLToPath(new URL('../', import.meta.url))
const directory = await mkdtemp(join(tmpdir(), 'linksense-file-gui-'))
const env = { ...process.env, LINKSENSE_DATA_DIR: directory, LINKSENSE_CORE_BIN: process.env.LINKSENSE_CORE_BIN || join(root, 'core/target/release/linksense-core') }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
delete env.LINKSENSE_AGENT_TRANSPORT
env.LINKSENSE_CODEX_BIN = fixtureCodex
let app
try {
  app = await _electron.launch({ executablePath: require('electron'), args: [root], env })
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory)
  const page = await app.firstWindow()
  // Exercise the responsive overlay used on small desktop windows.
  if (process.argv.includes('--narrow')) {
    const window = await app.browserWindow(page)
    await window.evaluate(win => win.setSize(900, 700))
  }
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.locator('.task-welcome').waitFor()
  if (!await page.evaluate(() => matchMedia('(pointer: coarse)').matches)) {
    const layout = await page.locator('.sidebar-scroll').evaluate(sidebar => ({
      height: sidebar.querySelector('.workspace-navigation').getBoundingClientRect().bottom - sidebar.getBoundingClientRect().top,
      rows: Array.from(sidebar.querySelectorAll('.new-task-actions button, .workspace-navigation button'),
        button => button.getBoundingClientRect().height),
    }))
    assert.ok(layout.height <= 154, `Sidebar shortcuts take ${layout.height}px before the task lists`)
    assert.ok(layout.rows.every(height => height <= 28), `Sidebar shortcut heights: ${layout.rows.join(', ')}px`)
    console.log(`Compact sidebar shortcuts verified at ${layout.height}px`)
  }
  assert.equal(await page.locator('.sidebar-titlebar img').count(), 0)
  assert.equal(await page.locator('.sidebar-titlebar .sidebar-toggle:visible').count(), 1)
  assert.equal(await page.locator('.sidebar-titlebar .titlebar-navigation button:visible').count(), 2)
  assert.equal(await page.locator('.main-titlebar:visible .titlebar-navigation').count(), 0)
  const viewSelector = page.locator('.titlebar [role=radiogroup]')
  assert.equal(await viewSelector.count(), 0)
  if (process.platform === 'darwin') {
    // The native 16 pt button frames are outside the renderer's screenshot.
    const position = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getWindowButtonPosition())
    assert.ok(position)
    const center = locator => locator.evaluate(element => {
      const box = element.getBoundingClientRect()
      return box.y + box.height / 2
    })
    const title = page.locator('.main-titlebar:visible .main-title')
    const collapse = page.locator('.sidebar-titlebar .sidebar-toggle')
    const expand = page.locator('.main-titlebar:visible .sidebar-toggle')
    const centerY = position.y + 8
    assert.equal(await center(collapse.locator('svg')), centerY, 'Expanded toggle aligns with the traffic lights')
    assert.equal(await center(title), centerY, 'Expanded title aligns with the traffic lights')
    await collapse.click()
    await page.locator('.sidebar.collapsed').waitFor()
    // The collapsed class alone is not enough: a width utility that wins the
    // cascade keeps the sidebar visible at full width.
    await page.waitForFunction(() => Math.round(document.querySelector('.sidebar')?.getBoundingClientRect().width ?? -1) === 0)
    assert.equal(await page.locator('.sidebar-titlebar .titlebar-navigation').count(), 0)
    assert.equal(await page.locator('.main-titlebar:visible .titlebar-navigation').count(), 1)
    assert.equal(await viewSelector.count(), 0)
    assert.equal(await center(expand.locator('svg')), centerY, 'Collapsed toggle aligns with the traffic lights')
    assert.equal(await center(title), centerY, 'Collapsed title aligns with the traffic lights')
    await expand.click()
    await page.locator('.sidebar:not(.collapsed)').waitFor()
    await page.waitForFunction(() => (document.querySelector('.sidebar')?.getBoundingClientRect().width ?? 0) > 0)
    assert.equal(await page.locator('.main-titlebar:visible .titlebar-navigation').count(), 0)
    assert.equal(await page.locator('.sidebar-titlebar .titlebar-navigation').count(), 1)
  }
  const input = page.locator('.composer-area .composer-command-input [role="textbox"]')
  const family = locator => locator.evaluate(el => getComputedStyle(el).fontFamily)
  const interfaceFont = await family(page.locator('body'))
  if (process.platform === 'darwin') assert.match(interfaceFont, /^system-ui\b/)
  if (process.platform === 'darwin' || process.platform === 'win32') {
    assert.equal(await family(input), interfaceFont)
    assert.equal(await family(page.locator('.task-welcome h1')), interfaceFont)
  }
  await input.fill('Recover this unsent draft')
  await page.evaluate(() => {
    localStorage.setItem('linksense.language', 'en-US')
    localStorage.setItem('linksense.workspaceMode', 'code')
  })
  await page.reload()
  await page.getByRole('textbox', { name: 'How can I help you today?', exact: true }).waitFor()
  assert.equal(await viewSelector.count(), 0)
  assert.equal(await input.innerText(), 'Recover this unsent draft')
  const shortcutKey = process.platform === 'darwin' ? 'Meta' : 'Control'
  const search = page.getByRole('dialog').getByRole('combobox')
  await page.locator('.task-search-trigger').click()
  await search.fill('Not a real project or task')
  await page.locator('.task-finder [role=status]').waitFor()
  await page.keyboard.press('Escape')
  await search.waitFor({ state: 'hidden' })
  await page.locator('.sidebar-titlebar .sidebar-toggle').click()
  await page.keyboard.press(shortcutKey + '+k')
  await search.fill('Resource library')
  await page.locator('.task-finder [role=option]').filter({ hasText: 'Resource library' }).waitFor()
  await page.keyboard.press('Enter')
  await search.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.sidebar.collapsed').count(), 1)
  await page.locator('.main-titlebar:visible .sidebar-toggle').click()
  await page.locator('.workspace-navigation button[aria-current=page]').filter({ hasText: 'Resource library' }).waitFor()
  await page.locator('.new-task-button').click()
  await input.waitFor()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.keyboard.press(shortcutKey + '+/')
  await page.locator('[data-slot="dialog-content"].shortcut-sheet').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await input.innerText(), 'Recover this unsent draft')
  assert.equal(await page.locator('.task-location-picker:visible').count(), 1)
  await input.fill('')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const picker = page.locator('.task-location-picker')
  await picker.locator('button').first().click()
  assert.equal(await page.getByRole('menu').evaluate(menu => getComputedStyle(menu).animationName), 'none')
  await page.keyboard.press('Escape')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  // Navigation should be immediate even when the OS permits motion.
  const assertInstant = async (selector, pseudo = null) => {
    const animation = await page.locator(selector).evaluate((element, part) =>
      getComputedStyle(element, part).animationName, pseudo)
    assert.equal(animation, 'none', selector + (pseudo ?? '') + ' uses ' + animation)
  }
  const navMetrics = rows => {
    const first = rows[0].getBoundingClientRect()
    return [
      first.height,
      rows[1].getBoundingClientRect().top - first.top,
      rows[0].querySelector('.nav-label').getBoundingClientRect().left,
      getComputedStyle(rows[0]).fontSize,
    ]
  }
  const workbenchNav = await page.locator('.workspace-navigation button').evaluateAll(navMetrics)
  const pageTitle = () => page.locator('.settings-page-header:visible h1')
    .evaluate(title => getComputedStyle(title).fontSize)
  const activeNavigation = async item => {
    assert.equal(await item.getAttribute('aria-current'), 'page')
    return item.evaluate(el => {
      const label = getComputedStyle(el.querySelector('.nav-label'))
      const icon = getComputedStyle(el.querySelector('svg, .nav-glyph'))
      return { background: getComputedStyle(el).backgroundColor, monochrome: label.color === icon.color }
    })
  }
  const firstPage = page.locator('.workspace-navigation button').first()
  await firstPage.click()
  await page.waitForTimeout(200)
  const activePage = await activeNavigation(firstPage)
  assert.ok(activePage.monochrome, 'Active menu text and icon must share the same color')
  assert.equal(await page.locator('.settings-page-header h1').count(), 0,
    'Management pages do not duplicate the titlebar title')
  await assertInstant('.capabilities-page')
  await assertInstant('.connection-state')
  await page.locator('.sidebar-settings-trigger').click()
  await page.locator('.settings-category-list button').filter({ hasText: 'General' }).click()
  await page.waitForTimeout(200)
  await assertInstant('#settings-panel-general')
  assert.equal(await pageTitle(), '18px')
  const panel = page.locator('#settings-panel-general')
  const checkSettingsSections = async container => {
    const sections = await container.locator('.settings-section').evaluateAll(items => items.map(section => {
      const heading = section.querySelector('.settings-section-label').getBoundingClientRect()
      const body = section.querySelector('.settings-section-body').getBoundingClientRect()
      return {
        aligned: Math.abs(heading.left - body.left) <= 1 && heading.bottom <= body.top,
        fits: section.scrollWidth <= section.clientWidth + 1,
        hasBadge: Boolean(section.querySelector('.settings-section-icon')),
      }
    }))
    assert.ok(sections.length > 0)
    assert.ok(sections.every(section => section.aligned && section.fits && !section.hasBadge),
      'Keep the setting heading above and aligned with its controls')
  }
  await checkSettingsSections(panel)
  // Group related controls by surface. A divider must not look like an input.
  assert.ok(await panel.evaluate(el => {
    if (matchMedia('(forced-colors: active), (prefers-contrast: more)').matches) return true
    const group = getComputedStyle(el.querySelector('.settings-card'))
    const field = getComputedStyle(el.querySelector('[data-slot="select-trigger"]'))
    const line = getComputedStyle(el.querySelector('.settings-row + .settings-row'), '::before')
    return group.backgroundColor !== field.backgroundColor &&
      group.borderTopColor === 'rgba(0, 0, 0, 0)' && line.backgroundColor !== field.borderTopColor
  }), 'settings groups and form controls have distinct visual roles')
  const activeSettings = page.locator('.settings-category-list button[aria-current=page]')
  assert.deepEqual(await activeNavigation(activeSettings), activePage)
  const otherPage = page.locator('.settings-category-list button').first()
  await otherPage.hover()
  const hovered = await otherPage.evaluate(el => getComputedStyle(el).backgroundColor)
  assert.notEqual(hovered, activePage.background, 'Hover must not obscure the current page')
  await page.emulateMedia({ contrast: 'more' })
  assert.notEqual(await panel.locator('.settings-card').first().evaluate(el =>
    getComputedStyle(el).borderTopColor), 'rgba(0, 0, 0, 0)')
  await page.emulateMedia({ contrast: null })
  const settingsNav = await page.locator('.settings-category-list button').evaluateAll(navMetrics)
  assert.deepEqual(settingsNav, workbenchNav, 'Keep settings aligned with the workbench sidebar')
  assert.equal(settingsNav[3], '13px')
  assert.equal(await family(activeSettings), await family(page.locator('body')))
  assert.equal(await family(panel.locator('[data-slot="select-trigger"]').first()), await family(page.locator('body')))
  assert.equal(await panel.locator('[data-slot="select-trigger"]').first().evaluate(el => getComputedStyle(el).fontSize), '13px')
  if (process.platform === 'darwin' || process.platform === 'win32') {
    const windows = process.platform === 'win32'
    const language = panel.locator('button.settings-language-select')
    const body = page.locator('body')
    const hasOppo = () => page.evaluate(() =>
      [...document.fonts].some(face => face.family.includes('OPPO') && face.status === 'loaded'))
    assert.equal(await hasOppo(), false, 'An English launch should not load the Chinese font')
    await language.click()
    await page.getByRole('option').first().waitFor()
    assert.deepEqual(await page.getByRole('option').allTextContents(), ['System language', '简体中文', 'English'])
    await page.getByRole('option', { name: '简体中文', exact: true }).click()
    await page.waitForFunction(() => document.documentElement.lang === 'zh-CN')
    const chinese = await family(body)
    assert.match(chinese, windows ? /^"LinkSense OPPO Sans"/ : /^system-ui, "PingFang SC"/)
    assert.equal(await family(activeSettings), chinese)
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    assert.equal(await hasOppo(), windows)
    assert.equal(await page.locator('.settings-font-notice').count(), windows ? 1 : 0)
    await language.click()
    await page.getByRole('option', { name: 'English', exact: true }).click()
    await page.waitForFunction(() => document.documentElement.lang === 'en-US')
  }
  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches)
  assert.ok(coarse ? settingsNav[0] >= 44 : settingsNav[0] === 28 && settingsNav[1] === 29)
  assert.ok(await page.locator('#settings-panel-general .settings-row').evaluateAll(rows =>
    rows.every(row => row.scrollWidth <= row.clientWidth + 1)))
  await page.getByRole('button', { name: 'Device & permissions', exact: true }).click()
  await checkSettingsSections(page.locator('#settings-panel-device'))
  await page.locator('.sidebar-back-to-app').click()
  await assertInstant('.task-welcome')
  assert.ok(await page.locator('.task-welcome h1').evaluate(el => parseFloat(getComputedStyle(el).fontSize) <= 22))
  assert.equal(await page.locator('.composer-area .composer-command-input [role="textbox"]').evaluate(el => getComputedStyle(el).fontSize), '14px')
  await assertInstant('.chat-view.is-draft', '::before')
  await input.fill('Keep this draft')
  const projectPicker = page.locator('.composer-location .project-picker-trigger')
  await projectPicker.waitFor()
  assert.equal(await page.locator('.project-picker-trigger').count(), 1)
  assert.equal(await page.locator('.workspace-navigation button').count(), 3)
  await page.locator('.task-welcome-actions').getByRole('button', { name: 'Review changes', exact: true }).click()
  assert.match((await input.locator('.cm-line').allTextContents()).join('\n'), /^Keep this draft\n\nReview/)
  await page.locator('.composer-area .composer-command-input [role="textbox"]:focus').waitFor()
  await input.fill('')
  await page.evaluate(() => localStorage.setItem('linksense.providers.default', 'codex'))
  const request = (method, params) => page.evaluate(([method, params]) => window.linksense.request(method, params), [method, params])
  const projectless = await request('task.create', { title: 'Projectless file regression' })
  const cwd = (await request('task.context', { task_id: projectless.id })).cwd
  const projectRoot = join(directory, 'Project With Spaces')
  await mkdir(projectRoot)
  const project = await request('project.create', { name: 'Fixture project', path: projectRoot })
  const projectTask = await request('task.create', { title: 'Project file regression', project_id: project.id })
  assert.equal((await request('task.context', { task_id: projectTask.id })).cwd, projectRoot)
  const reportName = 'Mac_配置评估报告.md'
  const report = join(cwd, reportName)
  await writeFile(report, '# Rendered report\n\n| Item | Value |\n| --- | --- |\n| Test | OK |\n\n[Code](answer.ts:2)\n\n[HTML](preview.html)')
  await writeFile(join(cwd, 'answer.ts'), 'export const first = 1\nexport const second = 2\n')
  const htmlPath = join(cwd, 'preview.html')
  const htmlSource = '<!doctype html><link rel="stylesheet" href="preview.css"><h1>Rendered HTML</h1><script>document.body.dataset.unsafe="yes"</script>'
  await writeFile(htmlPath, htmlSource)
  await writeFile(join(cwd, 'preview.css'), 'h1 { color: rgb(16, 96, 48); }')
  const sheet = price => workbook('<worksheet><sheetData><row><c r="A1"><v>' + price + '</v></c></row></sheetData></worksheet>')
  await writeFile(join(cwd, 'quotes.xlsx'), await sheet(428))
  await writeFile(join(cwd, 'suppliers.csv'), 'supplier,price\nA,500\nB,428')
  await writeFile(join(directory, 'outside.md'), '# Outside')
  await symlink(join(directory, 'outside.md'), join(cwd, 'escape.md'))
  await writeFile(join(projectRoot, 'REPORT.md'), '# Project report')
  await mkdir(join(projectRoot, 'src'))
  const mainFile = join(projectRoot, 'src', 'main.ts')
  await writeFile(mainFile, '// Project fixture\nexport const value = 7\nexport const ready = true\nexport const label = "Example"\n')
  await mkdir(join(projectRoot, '.git'))
  await writeFile(join(projectRoot, '.git', 'HEAD'), 'ref: refs/heads/feature/example\n')

  // Legacy persisted Codex payload: no artifact or file.output event present.
  const changes = [{ path: report, kind: { type: 'add' }, diff: '+# Rendered report' }]
  const parts = [
    { type: 'tool_call', id: 'legacy-write', kind: 'edit', title: 'fileChange', status: 'completed', raw_output: { type: 'fileChange', status: 'completed', changes } },
    { type: 'event', kind: 'file_change.completed', data: { files: changes } },
    { type: 'text', text: `[下载 Mac 配置评估报告](${encodeURI(report)})\n\n[Quotes](quotes.xlsx)\n\n[Suppliers](suppliers.csv)\n\n[Missing](missing.md)\n\n[Outside](../outside.md)` },
  ]
  const db = new DatabaseSync(join(directory, 'linksense.db'))
  const insert = db.prepare('INSERT INTO messages(id,task_id,role,agent,parts,status,created_at) VALUES(?,?,?,?,?,?,?)')
  insert.run('legacy-report', projectless.id, 'assistant', 'codex', JSON.stringify(parts), 'done', new Date().toISOString())
  const projectParts = [
    { type: 'tool_call', id: 'read-report', kind: 'read', title: 'Read report', status: 'completed' },
    { type: 'text', text: '[Project report](REPORT.md)' },
  ]
  insert.run('project-report', projectTask.id, 'assistant', 'claude', JSON.stringify(projectParts), 'done', new Date().toISOString())
  const projectChanges = [
    { path: mainFile, kind: { type: 'update' }, diff:
      '@@ -1,3 +1,4 @@\n // Project fixture\n-export const value = 3\n+export const value = 7\n+export const ready = true\n export const label = "Example"\n' },
    { path: join(projectRoot, 'src', 'unused.ts'), kind: { type: 'delete' }, diff: 'export const unused = true\n' },
  ]
  const promptId = 'project-edit-prompt'
  const timestamp = new Date().toISOString()
  insert.run(promptId, projectTask.id, 'user', 'codex',
    JSON.stringify([{ type: 'text', text: 'Update the project entry point.' }]), 'done', timestamp)
  db.prepare(`INSERT INTO message_versions (id,task_id,user_message_id,role,agent,parts,status,created_at,archived_at)
    VALUES (?, ?, ?, 'assistant', 'codex', ?, 'done', ?, ?)`).run('previous-project-changes', projectTask.id, promptId,
    JSON.stringify([
      { type: 'text', text: 'Previous project edit.' },
      { type: 'event', kind: 'file.change', data: { schema_version: 1, tool_call_id: 'previous-edit', files: [
        { path: join(projectRoot, 'src', 'previous.ts'), operation: 'add', after: 'export const fromPrevious = true\n' },
      ] } },
    ]), timestamp, timestamp)
  insert.run('project-changes', projectTask.id, 'assistant', 'codex', JSON.stringify([
    { type: 'tool_call', id: 'project-edit', title: 'fileChange', kind: 'edit', status: 'completed',
      raw_output: { type: 'fileChange', status: 'completed', changes: projectChanges } },
    { type: 'text', text: 'Updated the project entry point.' },
    { type: 'event', kind: 'usage.updated', data: { tokenUsage: {
      modelContextWindow: 200_000,
      total: { inputTokens: 103_200, outputTokens: 9_300 },
      last: { totalTokens: 80_000, inputTokens: 73_000, cachedInputTokens: 20_000, outputTokens: 7_000, reasoningOutputTokens: 1_000 },
    } } },
    { type: 'event', kind: 'file.output', data: { schema_version: 1, tool_call_id: 'project-edit', files: [{ path: mainFile }] } },
  ]), 'done', new Date().toISOString())
  db.close()
  await page.reload()
  const host = await app.browserWindow(page)
  const initialSize = await host.evaluate(win => win.getSize())
  await host.evaluate(win => win.setSize(1200, 790))
  const sidebar = page.locator('.sidebar')
  const recentsToggle = sidebar.getByRole('button', { name: 'Recents', exact: true })
  const projectsToggle = sidebar.getByRole('button', { name: 'Projects', exact: true })
  const recentTask = sidebar.locator('.recent-task').filter({ hasText: projectTask.title })
  const projectFolder = sidebar.getByRole('button', { name: 'Fixture project', exact: true })
  await recentTask.waitFor()
  await recentsToggle.waitFor({ timeout: 4000 })
  await projectsToggle.waitFor({ timeout: 4000 })
  await recentsToggle.click()
  assert.equal(await recentsToggle.getAttribute('aria-expanded'), 'false')
  await recentTask.waitFor({ state: 'hidden' })
  assert.equal(await projectFolder.isVisible(), true)
  await projectsToggle.press('Space')
  assert.equal(await projectsToggle.getAttribute('aria-expanded'), 'false')
  await projectFolder.waitFor({ state: 'hidden' })
  assert.equal(await sidebar.getByRole('button', { name: 'Add project', exact: true }).isVisible(), true)
  await page.reload()
  await projectsToggle.waitFor()
  assert.equal(await projectsToggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await recentsToggle.getAttribute('aria-expanded'), 'false')
  await projectsToggle.press('Enter')
  await projectFolder.waitFor()
  assert.equal(await recentTask.isVisible(), false)
  await recentsToggle.press('Enter')
  await recentTask.waitFor()

  const projectNewChat = sidebar.getByRole('button', { name: 'New chat in Fixture project', exact: true })
  const projectSort = sidebar.getByRole('button', { name: 'Sort by', exact: true })
  const sidebarResize = sidebar.getByRole('separator', { name: 'Resize sidebar' })
  await sidebarResize.press('Home')
  assert.equal(await sidebarResize.getAttribute('aria-valuenow'), await sidebarResize.getAttribute('aria-valuemin'))
  const [projectLabel, sortBounds, newChatBounds] = await Promise.all([
    projectFolder.locator('.nav-label').boundingBox(), projectSort.boundingBox(), projectNewChat.boundingBox(),
  ])
  assert.ok(projectLabel && sortBounds && newChatBounds)
  assert.ok(projectLabel.x + projectLabel.width <= sortBounds.x)
  assert.ok(sortBounds.x + sortBounds.width <= newChatBounds.x)
  await sidebarResize.dblclick()

  await projectFolder.press('Enter')
  assert.equal(await projectFolder.getAttribute('aria-expanded'), 'false')
  await projectFolder.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Edit project', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await input.fill('A draft with a folder')
  await projectNewChat.press('Enter')
  await projectPicker.getByText('Fixture project', { exact: true }).waitFor()
  assert.equal(await input.innerText(), 'A draft with a folder')
  assert.equal(await projectFolder.getAttribute('aria-expanded'), 'false')
  const projectDrafts = async () => (await request('task.list', { project_id: project.id }))
    .filter(task => task.message_count === 0)
  const [projectDraft] = await projectDrafts()
  assert.ok(projectDraft)
  assert.deepEqual(await request('task.context', { task_id: projectDraft.id }), {
    task_id: projectDraft.id, project_id: project.id, cwd: projectRoot,
  })
  await projectNewChat.click()
  assert.deepEqual((await projectDrafts()).map(task => task.id), [projectDraft.id])
  await projectFolder.press('Enter')
  assert.equal(await projectFolder.getAttribute('aria-expanded'), 'true')
  const inspector = page.locator('.workspace-shell > .docked-review')
  const reviewButton = page.locator('.session-review-toggle')
  assert.equal(await inspector.count(), 0)
  await reviewButton.click()
  await inspector.getByRole('button', { name: 'Environment', exact: true }).waitFor()
  await inspector.getByRole('button', { name: 'Project files', exact: true }).click()
  await inspector.getByText('feature/example', { exact: true }).waitFor()
  assert.equal(await input.innerText(), 'A draft with a folder')
  await projectPicker.click()
  await page.locator('.project-action').first().click()
  await inspector.waitFor({ state: 'detached' })
  await page.keyboard.press(shortcutKey + '+k')
  await search.fill('Fixture project')
  await page.locator('.task-finder [role=option]').filter({ hasText: 'Fixture project' }).waitFor()
  await page.keyboard.press('Enter')
  await reviewButton.click()
  await inspector.getByRole('button', { name: 'Project files', exact: true }).click()
  await inspector.getByText('feature/example', { exact: true }).waitFor()
  assert.equal(await input.innerText(), 'A draft with a folder')
  await reviewButton.click()
  await inspector.waitFor({ state: 'detached' })
  assert.equal(await input.innerText(), 'A draft with a folder')
  await input.fill('')
  await host.evaluate((win, size) => win.setSize(...size), initialSize)
  console.log('Fixtures ready; verifying projectless auto-preview')
  await page.locator('.recent-task button[data-location=local]').filter({ hasText: projectless.title }).click()
  await page.locator('.composer-area .composer-command-input [role="textbox"]:focus').waitFor()
  await page.locator('.workbench-markdown h1').filter({ hasText: 'Rendered report' }).waitFor()
  await assertInstant('.preview-pane')
  assert.ok(await page.locator('.workbench-markdown').evaluate(el =>
    parseFloat(getComputedStyle(el).paddingInlineStart) <= 20))
  assert.equal(await page.locator('.workbench-markdown table').count(), 1)
  assert.equal(await page.locator('.artifact-chip').count(), 0)
  assert.equal(await page.locator('.message-change-review').count(), 1)
  console.log('Auto-preview passed; verifying manual links and tabs')
  await page.getByRole('button', { name: `Close ${reportName}`, exact: true }).click()
  await page.locator('.workbench-panel').waitFor({ state: 'hidden' })
  const link = page.getByRole('link', { name: '下载 Mac 配置评估报告', exact: true })
  assert.equal(await link.getAttribute('aria-disabled'), 'false')
  await link.click()
  await page.locator('.workbench-markdown h1').waitFor()
  await page.getByRole('link', { name: 'Code', exact: true }).click()
  await page.locator('.project-file-line.is-target[data-line="2"]').waitFor()
  assert.equal(await page.getByRole('tab').count(), 2)
  const openHtml = async () => {
    await page.getByRole('tab', { name: reportName, exact: true }).click()
    await page.getByRole('link', { name: 'HTML', exact: true }).click()
  }
  const injectHtmlFault = (remaining, pause = false) => app.evaluate(({ session }, fault) => {
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ['linksense-project-file://*/*'] },
      ({ resourceType, url }, reply) => {
        if (resourceType !== 'subFrame' || !url.includes('/preview.html') || fault.remaining === 0) return reply({})
        fault.remaining--
        if (fault.pause) globalThis.resumeHtmlPreview = () => reply({})
        else reply({ cancel: true })
      },
    )
  }, { remaining, pause })
  const htmlFrame = page.locator('iframe[aria-label="preview.html"]')
  const htmlHeading = htmlFrame.contentFrame().getByRole('heading', { name: 'Rendered HTML' })
  const htmlBody = htmlFrame.contentFrame().locator('body')
  const retryHtml = page.locator('.workbench-panel').getByRole('button', { name: 'Retry', exact: true })
  await injectHtmlFault(1)
  await openHtml()
  await htmlHeading.waitFor()
  assert.match(await htmlFrame.getAttribute('src'), /\?retry=1$/)
  assert.equal(await htmlBody.getAttribute('data-unsafe'), null)
  assert.equal(await htmlHeading.evaluate(heading => getComputedStyle(heading).color), 'rgb(16, 96, 48)')

  await injectHtmlFault(2)
  await openHtml()
  await page.locator('.workbench-panel').getByRole('alert').filter({ hasText: 'Preview unavailable' }).waitFor()
  const failedToken = new URL(await htmlFrame.getAttribute('src')).hostname
  await retryHtml.click()
  await htmlHeading.waitFor()
  assert.notEqual(new URL(await htmlFrame.getAttribute('src')).hostname, failedToken)

  await injectHtmlFault(1, true)
  await openHtml()
  await retryHtml.waitFor()
  await page.getByRole('tab', { name: 'answer.ts', exact: true }).click()
  await retryHtml.waitFor({ state: 'hidden' })
  await page.getByRole('tab', { name: 'preview.html', exact: true }).click()
  await retryHtml.waitFor()
  await app.evaluate(() => { globalThis.resumeHtmlPreview() })
  await htmlHeading.waitFor()
  await retryHtml.waitFor({ state: 'hidden' })
  await app.evaluate(({ session }) => session.defaultSession.webRequest.onBeforeRequest(null))

  const previousHtmlUrl = await htmlFrame.getAttribute('src')
  await writeFile(htmlPath, '')
  await openHtml()
  await page.waitForFunction(previous => {
    const current = document.querySelector('iframe[aria-label="preview.html"]')?.getAttribute('src')
    return current && current !== previous
  }, previousHtmlUrl)
  const emptyFrame = await (await htmlFrame.elementHandle()).contentFrame()
  await emptyFrame.waitForURL(await htmlFrame.getAttribute('src'))
  assert.equal((await htmlBody.textContent()).trim(), '')
  assert.equal(await retryHtml.count(), 0)
  await writeFile(htmlPath, htmlSource)
  await openHtml()
  await htmlHeading.waitFor()
  console.log('HTML navigation retry, slow recovery, empty file, relative CSS and sandbox verified')
  assert.equal(await page.getByRole('tab').count(), 3)
  if (process.argv.includes('--narrow')) {
    const narrowLayout = await page.locator('.workspace-shell').evaluate(workspace => {
      const chat = workspace.querySelector('.chat-workspace')
      const preview = workspace.querySelector('.workbench-panel')
      return {
        chatVisible: getComputedStyle(chat).visibility === 'visible',
        fillsWorkspace: Math.abs(preview.getBoundingClientRect().width - workspace.getBoundingClientRect().width) < 1,
      }
    })
    assert.deepEqual(narrowLayout, { chatVisible: false, fillsWorkspace: true })
  }
  // The narrow workspace shows the preview in the chat's place. Return to the chat
  // via the preview's close button before interacting with its links.
  await page.getByRole('button', { name: 'Hide preview panel', exact: true }).click()
  await page.locator('.workbench-panel').waitFor({ state: 'hidden' })
  await page.getByRole('link', { name: 'Missing', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: 'File is not available' }).waitFor()
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click()
  const safety = await page.evaluate(async taskId => {
    const results = []
    for (const path of ['../outside.md', 'escape.md', 'missing.md']) {
      results.push(await window.linksense.resolveProjectFile(taskId, { path }))
    }
    try { await window.linksense.inspectProjectFile('/tmp', { path: 'outside.md' }); results.push('unsafe') }
    catch { results.push('rejected') }
    return results
  }, projectless.id)
  assert.deepEqual(safety, [null, null, null, 'rejected'])
  await link.click()
  await page.locator('.workbench-markdown h1').filter({ hasText: 'Rendered report' }).waitFor()
  assert.equal(await page.getByRole('tab').count(), 3, 'Hiding the panel must retain its open tabs')
  await page.getByRole('tab', { name: 'preview.html', exact: true }).click()
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
  await page.locator('.recent-task button[data-location=local]').filter({ hasText: projectTask.title }).click()
  await page.locator('.composer-area .composer-command-input [role="textbox"]:focus').waitFor()
  assert.equal(await page.locator('.main-titlebar .execution-mode-icon').count(), 0)
  assert.equal(await page.locator('.main-titlebar .execution-mode-badge').getByText('Local', { exact: true }).count(), 0)
  await recentsToggle.click()
  await sidebar.locator('.project .nav-task.selected').filter({ hasText: projectTask.title }).waitFor()
  await recentsToggle.click()
  await projectsToggle.click()
  await page.keyboard.press(shortcutKey + '+k')
  await search.fill(projectTask.title)
  await page.locator('.task-finder [role=option]').filter({ hasText: projectTask.title }).waitFor()
  await page.keyboard.press('Enter')
  if (await projectsToggle.getAttribute('aria-expanded') === 'false') await projectsToggle.click()
  await projectFolder.waitFor()
  assert.equal(await page.locator('.message-artifacts .artifact-chip').filter({ hasText: 'main.ts' }).count(), 0,
    'A changed file is not repeated below its change summary')
  await host.evaluate(win => win.setSize(1200, 790))
  const controls = page.getByRole('group', { name: 'Session controls', exact: true })
  await controls.getByText('Fixture project', { exact: true }).waitFor()
  assert.equal(await page.locator('.session-footer').count(), 0)
  const contextRing = page.getByRole('button', { name: 'Context 80k / 200k (40%)', exact: true })
  assert.equal(await controls.getByRole('button', { name: 'Context 80k / 200k (40%)', exact: true }).count(), 1)
  assert.equal(await contextRing.textContent(), '')
  assert.ok(await contextRing.locator('svg').evaluate(ring => ring.clientWidth >= 14),
    'The context ring and percentage must fit together')
  await contextRing.click()
  const contextDetails = page.getByRole('dialog', { name: 'Context', exact: true })
  await contextDetails.getByText('40% used', { exact: true }).waitFor()
  await contextDetails.getByText('Cached input', { exact: true }).waitFor()
  assert.match(await contextDetails.locator('.context-usage-breakdown div').filter({ hasText: 'Free space' }).textContent(), /120k.*60%/)
  await page.screenshot({ path: join(directory, 'context-usage.png') })
  await page.keyboard.press('Escape')
  await contextDetails.waitFor({ state: 'hidden' })
  await contextRing.blur()
  await reviewButton.click()
  const outputs = inspector.getByRole('button', { name: /^Outputs/ })
  await outputs.waitFor()
  await inspector.locator('.session-entry').getByText('main.ts', { exact: true }).waitFor()
  await outputs.click()
  assert.equal(await outputs.getAttribute('aria-expanded'), 'false')
  await inspector.getByRole('button', { name: /^Changes/ }).filter({ has: page.locator('.session-review-summary') }).waitFor()
  await reviewButton.click()
  await reviewButton.click()
  assert.equal(await outputs.getAttribute('aria-expanded'), 'false')
  await outputs.click()
  await page.screenshot({ path: join(directory, 'session-details.png') })
  await reviewButton.click()
  const summary = page.getByRole('button', { name: /2 files changed/ }).filter({ has: page.locator('.change-summary-icon') })
  await input.fill('Keep this comment draft')
  await summary.click()
  const changeDialog = page.locator('.change-workbench')
  await changeDialog.getByRole('button', { name: /main\.ts/ }).click()
  await changeDialog.locator('.change-detail-heading').getByText('src/main.ts', { exact: true }).waitFor()
  await changeDialog.getByText('export const value = 3', { exact: true }).waitFor()
  assert.equal(await changeDialog.locator('tr[data-kind=add]').count(), 2)
  assert.equal(await changeDialog.locator('tr[data-kind=delete]').count(), 1)
  assert.deepEqual(await changeDialog.locator('tr[data-kind=context]').first().locator('.change-line-number').allTextContents(), ['1', '1'])
  assert.equal(await changeDialog.locator('.change-dialog-header .change-count-add').textContent(), '+2')
  assert.equal(await changeDialog.locator('.change-dialog-header .change-count-delete').textContent(), '−2')
  await page.screenshot({ path: join(directory, 'file-changes.png') })
  await changeDialog.getByRole('button', { name: /unused\.ts/ }).click()
  await changeDialog.getByText('export const unused = true', { exact: true }).waitFor()
  assert.equal(await changeDialog.getByRole('button', { name: 'Open current file' }).count(), 0)
  await changeDialog.getByRole('button', { name: 'Close File changes', exact: true }).click()
  await changeDialog.waitFor({ state: 'hidden' })
  assert.equal(await summary.evaluate(element => document.activeElement === element), true)
  const projectReply = page.locator('[data-message-id="project-changes"]')
  await projectReply.getByRole('button', { name: 'Previous version', exact: true }).click()
  await projectReply.locator('.change-summary').click()
  await changeDialog.getByText('export const fromPrevious = true', { exact: true }).waitFor()
  assert.equal(await changeDialog.getByRole('button', { name: /main\.ts/ }).count(), 0)
  assert.equal(await page.getByRole('dialog', { name: 'File changes', exact: true }).count(), 0)
  await changeDialog.getByRole('button', { name: 'Close File changes', exact: true }).click()
  await changeDialog.waitFor({ state: 'hidden' })
  await projectReply.getByRole('button', { name: 'Next version', exact: true }).click()
  await summary.click()
  await changeDialog.getByRole('button', { name: /main\.ts/ }).click()
  const oldLineComment = changeDialog.locator('tr[data-kind=delete]').getByRole('button', { name: /comment on old line/i })
  await oldLineComment.press('Enter')
  const note = changeDialog.locator('.change-comment-editor textarea')
  await note.fill('Keep the old behavior')
  await note.press('Enter')
  await oldLineComment.press('ArrowDown')
  assert.ok(await changeDialog.locator('tr[data-kind=add] button:focus').count())
  await page.keyboard.press('Enter')
  await note.fill('Use the public name')
  await page.screenshot({ path: join(directory, 'diff-inline-comment.png'), animations: 'disabled' })
  await note.press('Escape')
  await note.waitFor({ state: 'detached' })
  await page.keyboard.press('Enter')
  await note.fill('Use the public name')
  await note.press('Enter')
  await changeDialog.getByRole('status').filter({ hasText: '2 comments' }).waitFor()
  await changeDialog.getByRole('button', { name: 'Add to draft', exact: true }).click()
  await changeDialog.waitFor({ state: 'hidden' })
  await page.locator('.composer-area .composer-command-input [role="textbox"]:focus').waitFor()
  const reviewDraft = await input.innerText()
  assert.match(reviewDraft, /^Keep this comment draft\n\n/)
  assert.match(reviewDraft, /src\/main\.ts/)
  assert.match(reviewDraft, /old line.*Keep the old behavior/s)
  assert.match(reviewDraft, /new line.*Use the public name/s)
  await input.fill('')
  await host.evaluate(win => win.setSize(760, 620))
  assert.ok(await controls.evaluate(element => element.scrollWidth <= element.clientWidth + 1))
  assert.ok(await contextRing.locator('svg').evaluate(ring => ring.clientWidth >= 14))
  await page.screenshot({ path: join(directory, 'composer-controls-narrow.png') })
  await reviewButton.click()
  await page.locator('.session-review .session-change-list').getByRole('button', { name: /main\.ts/ }).click()
  await changeDialog.getByRole('button', { name: 'Wrap lines' }).click()
  assert.equal(await changeDialog.locator('.change-diff-scroll').getAttribute('data-wrap'), 'on')
  assert.equal(await changeDialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true)
  await page.screenshot({ path: join(directory, 'file-changes-narrow.png') })
  await changeDialog.getByRole('button', { name: 'Comment on new line 2', exact: true }).click()
  await note.fill('Check this in the next run')
  assert.equal(await changeDialog.locator('.change-comment-editor').evaluate(element =>
    element.scrollWidth <= element.clientWidth + 1), true)
  await note.press('Enter')
  await page.keyboard.press(shortcutKey + '+Enter')
  await changeDialog.waitFor({ state: 'hidden' })
  await page.locator('.composer-area .composer-command-input [role="textbox"]:focus').waitFor()
  assert.match(await input.innerText(), /new line 2.*Check this in the next run/s)
  await input.fill('')
  await reviewButton.click()
  await page.locator('.session-review .session-change-list').getByRole('button', { name: /main\.ts/ }).click()
  await changeDialog.getByRole('button', { name: 'Open current file' }).click()
  await changeDialog.waitFor({ state: 'hidden' })
  await page.locator('.project-file-line').filter({ hasText: 'export const ready' }).waitFor()
  await page.getByRole('button', { name: 'Close main.ts', exact: true }).click()
  await page.getByRole('button', { name: 'Close File changes', exact: true }).click()
  await host.evaluate(win => win.setSize(1200, 790))
  await reviewButton.click()
  await inspector.getByRole('button', { name: 'Project files' }).click()
  await inspector.getByText('src', { exact: true }).click()
  await inspector.getByText('main.ts', { exact: true }).click()
  await page.locator('.project-file-line').filter({ hasText: 'export const value' }).waitFor()
  assert.equal(await inspector.count(), 0)
  await page.getByRole('button', { name: 'Close main.ts', exact: true }).click()
  await inspector.getByText('main.ts', { exact: true }).waitFor()
  await inspector.getByRole('button', { name: 'src', exact: true }).click()
  await inspector.getByText('main.ts', { exact: true }).waitFor({ state: 'hidden' })
  await inspector.getByText('REPORT.md', { exact: true }).waitFor()
  await writeFile(join(projectRoot, 'fresh.md'), '# New')
  await inspector.getByRole('button', { name: 'Refresh folder' }).click()
  await inspector.getByText('fresh.md', { exact: true }).waitFor()
  await inspector.getByRole('button', { name: 'Details', exact: true }).click()
  await inspector.getByRole('button', { name: 'Environment', exact: true }).waitFor()
  await page.locator('.session-review-toggle').click()
  await inspector.waitFor({ state: 'detached' })
  await page.keyboard.press(shortcutKey + '+Shift+d')
  await inspector.waitFor()
  await host.evaluate(win => win.setSize(880, 690))
  await inspector.waitFor({ state: 'detached' })
  await page.locator('.session-review-toggle').click()
  await page.locator('.session-review').getByRole('button', { name: 'Project files' }).click()
  await page.locator('.session-review').getByText('fresh.md', { exact: true }).waitFor()
  await host.evaluate(win => win.setSize(1200, 790))
  await inspector.waitFor()
  await host.evaluate(win => win.setSize(880, 690))
  await inspector.waitFor({ state: 'detached' })
  assert.equal(await page.locator('.session-review').count(), 0)
  await page.locator('.session-review-toggle').click()
  await page.locator('.session-review').getByText('fresh.md', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.session-review').waitFor({ state: 'hidden' })
  await host.evaluate((win, size) => win.setSize(...size), initialSize)
  await page.getByRole('link', { name: 'Project report', exact: true }).click()
  await page.locator('.workbench-markdown h1').filter({ hasText: 'Project report' }).waitFor()
  assert.equal(await page.getByRole('tab').count(), 1)
  await page.locator('.recent-task button[data-location=local]').filter({ hasText: projectless.title }).click()
  await page.getByRole('tab', { name: 'preview.html', exact: true }).waitFor()
  assert.equal(await page.getByRole('tab').count(), 3)
  await page.getByRole('tab', { name: reportName, exact: true }).click()
  assert.equal(errors.length, 0, errors.join('\n'))
  await page.screenshot({ path: join(directory, 'file-preview.png') })
  const hidePreview = page.getByRole('button', { name: 'Hide preview panel', exact: true })
  await hidePreview.click()
  await page.getByRole('link', { name: 'Suppliers', exact: true }).click()
  await page.locator('td[data-cell="B3"]').filter({ hasText: '428' }).waitFor()
  await hidePreview.click()
  const quotes = page.getByRole('link', { name: 'Quotes', exact: true })
  await quotes.click()
  await page.getByRole('tab', { name: 'Budget', exact: true }).click()
  await page.locator('td[data-cell="A1"]').filter({ hasText: '001' }).waitFor()
  await page.getByRole('tab', { name: 'Quotes', exact: true }).click()
  const value = page.locator('td[data-cell="A1"]').filter({ hasText: '428' })
  await value.waitFor()
  assert.equal(await value.evaluate(cell => {
    const selection = window.getSelection()
    selection.selectAllChildren(cell)
    return selection.toString()
  }), '428')
  await page.getByRole('button', { name: 'Request a revision' }).click()
  await page.locator('.preview-revision-dialog textarea').fill('Check the quoted price')
  await page.locator('.preview-revision-dialog button[type=submit]').click()
  await page.locator('.workbench-panel').waitFor({ state: 'hidden' })
  assert.match(await input.innerText(), /Quotes.*A1/)
  assert.match(await input.innerText(), /Check the quoted price/)
  await writeFile(join(cwd, 'quotes.xlsx'), await sheet(500))
  await page.reload()
  await page.locator('.recent-task button[data-location=local]').filter({ hasText: projectless.title }).click()
  await page.locator('.workbench-markdown h1').waitFor()
  await hidePreview.click()
  await quotes.click()
  await page.locator('td[data-cell="A1"]').filter({ hasText: '500' }).waitFor()
  await page.getByRole('button', { name: 'Previous preview' }).click()
  await page.locator('.preview-revision-dialog td[data-cell="A1"]').filter({ hasText: '428' }).waitFor()
  await page.keyboard.press('Escape')
  await hidePreview.click()
  assert.equal(errors.length, 0, errors.join('\n'))
  console.log('CSV, XLSX, sheet selection, revision and retained original verified')

  const titlebarName = page.locator('.main-titlebar:visible .main-title')
  const renameDialog = page.getByRole('dialog', { name: 'Rename chat', exact: true })
  const renameTask = sidebar.locator('.project-tasks-inner .nav-label').filter({ hasText: projectTask.title })
  const recentTooltipTarget = sidebar.locator('.recent-task button[data-location=local]').filter({ hasText: projectTask.title })
  await recentTooltipTarget.click()
  await sidebar.locator('.recent-task button[data-location=local][aria-current="page"]')
    .filter({ hasText: projectTask.title }).waitFor()
  await recentTooltipTarget.hover({ position: { x: 4, y: 12 } })
  await recentsToggle.click()
  await recentTooltipTarget.waitFor({ state: 'hidden' })
  await renameTask.hover()
  assert.equal(await page.getByRole('tooltip').count(), 0, 'Hovering controls does not show tooltips')
  assert.equal(await renameTask.evaluate(element => getComputedStyle(element).cursor), 'text')
  await renameTask.click()
  const sidebarInlineTitle = sidebar.locator('.nav-title-input')
  await sidebarInlineTitle.waitFor()
  assert.equal(await renameDialog.count(), 0, 'Sidebar rename edits in place without a dialog')
  const sidebarRenameState = await sidebarInlineTitle.evaluate(field =>
    [document.activeElement === field, field.value, field.selectionStart, field.selectionEnd])
  assert.equal(sidebarRenameState[0], true)
  assert.equal(sidebarRenameState[1], projectTask.title)
  assert.equal(sidebarRenameState[2], sidebarRenameState[3], 'Clicking the label places a collapsed caret')
  assert.ok(sidebarRenameState[2] >= 0 && sidebarRenameState[2] <= projectTask.title.length)
  await sidebarInlineTitle.selectText()
  assert.deepEqual(await sidebarInlineTitle.evaluate(field => [field.selectionStart, field.selectionEnd]),
    [0, projectTask.title.length], 'Sidebar title text supports selection while editing')
  assert.ok(await sidebarInlineTitle.evaluate(field => {
    const style = getComputedStyle(field)
    const shadowHidden = style.boxShadow === 'none' ||
      style.boxShadow.replace(/rgba\(0, 0, 0, 0\) 0px 0px 0px 0px/g, '').replace(/,/g, '').trim() === ''
    return style.borderTopWidth === '0px' && style.backgroundColor === 'rgba(0, 0, 0, 0)' && shadowHidden
  }), 'Sidebar inline rename keeps the original text appearance without an input box')
  await sidebarInlineTitle.fill('A title to discard')
  await sidebarInlineTitle.press('Escape')
  await sidebarInlineTitle.waitFor({ state: 'detached' })
  assert.equal(await titlebarName.textContent(), projectTask.title)
  await recentsToggle.click()
  await recentTooltipTarget.waitFor()
  await page.mouse.move(1, 1)
  const titlebarRename = page.locator('.main-title-rename')
  await titlebarRename.hover()
  assert.equal(await page.getByRole('tooltip').count(), 0, 'Hovering the titlebar rename control does not show tooltips')
  assert.equal(await titlebarRename.evaluate(element => getComputedStyle(element).cursor), 'text')
  await titlebarRename.click()
  const inlineTitle = page.locator('.main-title-input')
  await inlineTitle.waitFor()
  assert.equal(await renameDialog.count(), 0, 'Titlebar rename edits in place without a dialog')
  assert.deepEqual(await inlineTitle.evaluate(field => [document.activeElement === field, field.value, field.selectionStart, field.selectionEnd]),
    [true, projectTask.title, projectTask.title.length, projectTask.title.length])
  await inlineTitle.selectText()
  assert.deepEqual(await inlineTitle.evaluate(field => [field.selectionStart, field.selectionEnd]),
    [0, projectTask.title.length], 'Titlebar text supports selection while editing')
  assert.ok(await inlineTitle.evaluate(field => {
    const style = getComputedStyle(field)
    const shadowHidden = style.boxShadow === 'none' ||
      style.boxShadow.replace(/rgba\(0, 0, 0, 0\) 0px 0px 0px 0px/g, '').replace(/,/g, '').trim() === ''
    return style.borderTopWidth === '0px' && style.backgroundColor === 'rgba(0, 0, 0, 0)' && shadowHidden
  }), 'Inline title editing keeps the original text appearance without an input box')
  await page.screenshot({ path: join(directory, 'rename-chat.png'), animations: 'disabled' })
  await inlineTitle.fill('A title to discard')
  await inlineTitle.press('Escape')
  await inlineTitle.waitFor({ state: 'detached' })
  assert.equal(await titlebarName.textContent(), projectTask.title)
  await titlebarRename.click()
  await inlineTitle.fill('   Follow-up project review   ')
  await inlineTitle.press('Enter')
  await inlineTitle.waitFor({ state: 'detached' })
  await titlebarName.filter({ hasText: 'Follow-up project review' }).waitFor()
  assert.equal(await titlebarName.textContent(), 'Follow-up project review')
  const renamedTask = sidebar.locator('.recent-task button[data-location=local]').filter({ hasText: 'Follow-up project review' })
  await renamedTask.waitFor()
  await sidebar.locator('.project-tasks-inner .nav-label').filter({ hasText: 'Follow-up project review' }).waitFor()
  await renamedTask.locator('.nav-label').click()
  await sidebarInlineTitle.waitFor()
  assert.equal(await sidebarInlineTitle.inputValue(), 'Follow-up project review')
  await sidebarInlineTitle.fill('Inline sidebar rename')
  await sidebarInlineTitle.press('Enter')
  await sidebarInlineTitle.waitFor({ state: 'detached' })
  await sidebar.locator('.recent-task .nav-label').filter({ hasText: 'Inline sidebar rename' }).waitFor()
  const inlineRenamedTask = sidebar.locator('.recent-task button[data-location=local]').filter({ hasText: 'Inline sidebar rename' })
  await inlineRenamedTask.press('F2')
  await sidebarInlineTitle.waitFor()
  assert.equal(await sidebarInlineTitle.inputValue(), 'Inline sidebar rename')
  await sidebarInlineTitle.press('Escape')
  await sidebarInlineTitle.waitFor({ state: 'detached' })
  const lateAutomaticTitle = await request('task.rename', {
    task_id: projectTask.id, title: 'Late automatic title', expected_title: projectTask.title,
  })
  assert.equal(lateAutomaticTitle.title, 'Inline sidebar rename')
  await page.reload()
  await inlineRenamedTask.waitFor()
  assert.equal((await request('task.list', { project_id: project.id })).find(task => task.id === projectTask.id).title,
    'Inline sidebar rename')
  console.log('Single-click inline sidebar and header rename, selection, F2, cancel, and persisted title verified')
  if (process.argv.includes('--live')) {
    await page.getByRole('button', { name: 'New chat', exact: true }).click()
    await page.locator('.task-welcome').waitFor()
    await page.getByRole('textbox', { name: 'How can I help you today?', exact: true }).fill('Create live-report.md in the current working directory using the file editing tool. Its entire content should be a Markdown heading: # Live file preview verified. Then reply with a Markdown link to the file. Do not run commands or access other files.')
    await page.getByRole('button', { name: 'Send message', exact: true }).click()
    const completion = page.locator('.msg-assistant.status-done').filter({ hasText: 'live-report.md' })
    const first = await Promise.race([
      completion.waitFor({ timeout: 120000 }).then(() => 'done'),
      page.locator('.permission').waitFor({ timeout: 120000 }).then(() => 'permission'),
    ])
    if (first === 'permission') {
      // Authorize only this isolated test's requested write, never a persistent policy change.
      await page.locator('.permission').getByRole('radio', { name: 'Allow once', exact: true }).check()
      await page.locator('.permission').getByRole('button', { name: 'Submit', exact: true }).click()
    }
    await completion.waitFor({ timeout: 120000 })
    await page.locator('.workbench-markdown h1').filter({ hasText: 'Live file preview verified' }).waitFor()
    await page.getByRole('button', { name: 'Close live-report.md', exact: true }).click()
    await page.locator('.artifact-chip').filter({ hasText: 'live-report.md' }).click()
    await page.locator('.workbench-markdown h1').filter({ hasText: 'Live file preview verified' }).waitFor()
    await page.screenshot({ path: join(directory, 'live-preview.png') })
    console.log('Live Codex write → Core file.output → automatic preview → file card reopen passed')
  }
  const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
  console.log(JSON.stringify({ passed: true, directory, viewport, narrow: process.argv.includes('--narrow'), checks: ['sidebar sections collapse independently and restore on reload', 'file-change counts, context and deletions', 'wide chat and narrow review diff entry', 'open current file from diff', 'legacy auto-preview', 'encoded report click', 'Markdown table', 'nested file links', 'syntax and line target', 'HTML sandbox', 'multiple tabs', 'hide and restore preview tabs', 'visible missing-file error', 'traversal and symlink denial', 'task-scoped IPC', 'project context', 'task switching'] }))
} catch (error) {
  console.error(error)
  if (app) {
    const page = await app.firstWindow()
    await page.screenshot({ path: join(directory, 'failure.png') })
  }
  console.error(`Isolated diagnostics: ${directory}`)
  process.exitCode = 1
} finally {
  await closeSmokeApp(app)
}
