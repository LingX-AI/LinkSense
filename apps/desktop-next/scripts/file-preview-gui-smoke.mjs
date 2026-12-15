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
  assert.equal(await page.locator('.sidebar-titlebar img').count(), 0)
  assert.equal(await page.locator('.sidebar-titlebar button:visible').count(), 1)
  const modeSwitch = page.locator('.titlebar .workspace-switch')
  assert.equal(await modeSwitch.count(), 1)
  assert.equal(await modeSwitch.innerText(), '')
  assert.ok((await modeSwitch.boundingBox()).width <= 76)
  if (process.platform === 'darwin') {
    // The native 16 pt button frames are outside the renderer's screenshot.
    const position = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getWindowButtonPosition())
    assert.ok(position)
    const center = locator => locator.evaluate(element => {
      const box = element.getBoundingClientRect()
      return box.y + box.height / 2
    })
    const title = page.locator('.main-titlebar:visible .main-title')
    const collapse = page.locator('.sidebar-titlebar button')
    const expand = page.locator('.main-titlebar:visible > button')
    const centerY = position.y + 8
    assert.equal(await center(modeSwitch), centerY)
    assert.equal(await center(collapse.locator('svg')), centerY, 'Expanded toggle aligns with the traffic lights')
    assert.equal(await center(title), centerY, 'Expanded title aligns with the traffic lights')
    await collapse.click()
    assert.equal(await center(modeSwitch), centerY)
    assert.equal(await center(expand.locator('svg')), centerY, 'Collapsed toggle aligns with the traffic lights')
    assert.equal(await center(title), centerY, 'Collapsed title aligns with the traffic lights')
    await expand.click()
  }
  const input = page.locator('.composer-area textarea')
  const family = locator => locator.evaluate(el => getComputedStyle(el).fontFamily)
  const interfaceFont = await family(page.locator('body'))
  if (process.platform === 'darwin') assert.match(interfaceFont, /^system-ui\b/)
  if (process.platform === 'darwin' || process.platform === 'win32') {
    assert.equal(await family(input), interfaceFont)
    assert.equal(await family(page.locator('.task-welcome h1')), interfaceFont)
  }
  await input.fill('Recover this unsent draft')
  await page.evaluate(() => localStorage.setItem('linksense.language', 'en-US'))
  await page.reload()
  await page.getByPlaceholder('Do anything').waitFor()
  assert.equal(await input.inputValue(), 'Recover this unsent draft')
  const shortcutKey = process.platform === 'darwin' ? 'Meta' : 'Control'
  const search = page.getByRole('dialog').getByRole('combobox')
  await page.locator('.task-search-trigger').click()
  await search.fill('Not a real project or task')
  await page.locator('.task-finder [role=status]').waitFor()
  await page.keyboard.press('Escape')
  await search.waitFor({ state: 'hidden' })
  await page.locator('.sidebar-titlebar button').click()
  await page.keyboard.press(shortcutKey + '+k')
  await search.fill('Knowledge')
  await page.locator('.task-finder [role=option]').filter({ hasText: 'Knowledge' }).waitFor()
  await page.keyboard.press('Enter')
  await search.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.sidebar.collapsed').count(), 1)
  await page.locator('.main-titlebar:visible > button').click()
  await page.locator('.workspace-navigation button[aria-current=page]').filter({ hasText: 'Knowledge' }).waitFor()
  await page.locator('.new-task-button').click()
  await input.waitFor()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await modeSwitch.evaluate(n => getComputedStyle(n, '::before').transitionDuration), '0s')
  await modeSwitch.getByRole('radio', { name: 'Code', exact: true }).check()
  await page.keyboard.press('ArrowLeft')
  assert.ok(await modeSwitch.getByRole('radio', { name: 'Work', exact: true }).isChecked())
  await page.keyboard.press(shortcutKey + '+/')
  await page.locator('dialog.shortcut-sheet[open]').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await input.inputValue(), 'Recover this unsent draft')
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
  const activePage = await activeNavigation(firstPage)
  assert.ok(activePage.monochrome, 'Active menu text and icon must share the same color')
  assert.equal(await pageTitle(), '18px')
  await assertInstant('.management-page-heading')
  await assertInstant('.connection-state')
  await page.locator('.sidebar-settings-trigger').click()
  await page.locator('.settings-category-list button').filter({ hasText: 'General' }).click()
  await assertInstant('#settings-panel-general')
  assert.equal(await pageTitle(), '18px')
  const panel = page.locator('#settings-panel-general')
  // Group related controls by surface. A divider must not look like an input.
  assert.ok(await panel.evaluate(el => {
    if (matchMedia('(forced-colors: active), (prefers-contrast: more)').matches) return true
    const group = getComputedStyle(el.querySelector('.settings-card'))
    const field = getComputedStyle(el.querySelector('select'))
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
  assert.equal(await family(panel.locator('select').first()), await family(page.locator('body')))
  assert.equal(await panel.locator('select').first().evaluate(el => getComputedStyle(el).fontSize), '13px')
  if (process.platform === 'darwin' || process.platform === 'win32') {
    const windows = process.platform === 'win32'
    const language = panel.locator('select.settings-language-select')
    const body = page.locator('body')
    const hasOppo = () => page.evaluate(() =>
      [...document.fonts].some(face => face.family.includes('OPPO') && face.status === 'loaded'))
    assert.equal(await hasOppo(), false, 'An English launch should not load the Chinese font')
    await language.selectOption('zh-CN')
    await page.waitForFunction(() => document.documentElement.lang === 'zh-CN')
    const chinese = await family(body)
    assert.match(chinese, windows ? /^"LinkSense OPPO Sans"/ : /^system-ui, "PingFang SC"/)
    assert.equal(await family(activeSettings), chinese)
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    assert.equal(await hasOppo(), windows)
    assert.equal(await page.locator('.settings-font-notice').count(), windows ? 1 : 0)
    await language.selectOption('ja-JP')
    await page.waitForFunction(() => document.documentElement.lang === 'ja-JP')
    assert.doesNotMatch(await family(body), /OPPO|PingFang SC/)
    await language.selectOption('en-US')
    await page.waitForFunction(() => document.documentElement.lang === 'en-US')
  }
  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches)
  assert.ok(coarse ? settingsNav[0] >= 44 : settingsNav[0] >= 32 && settingsNav[1] <= 36)
  assert.ok(await page.locator('#settings-panel-general .settings-row').evaluateAll(rows =>
    rows.every(row => row.scrollWidth <= row.clientWidth + 1)))
  await page.locator('.sidebar-back-to-app').click()
  await assertInstant('.task-welcome')
  assert.ok(await page.locator('.task-welcome h1').evaluate(el => parseFloat(getComputedStyle(el).fontSize) <= 22))
  assert.equal(await page.locator('.composer-area textarea').evaluate(el => getComputedStyle(el).fontSize), '14px')
  await assertInstant('.chat-view.is-draft', '::before')
  const code = modeSwitch.locator('input[value=code]')
  const work = modeSwitch.locator('input[value=work]')
  await input.fill('Keep this draft')
  await code.check()
  const projectPicker = page.locator('.code-welcome .project-picker-trigger')
  await projectPicker.waitFor()
  assert.equal(await page.locator('.project-picker-trigger').count(), 1)
  assert.equal(await page.locator('.chat-view').evaluate(el => getComputedStyle(el, '::before').content), 'none')
  assert.equal(await page.locator('.workspace-navigation button').count(), 4)
  await page.getByRole('button', { name: 'Review changes', exact: true }).click()
  assert.match(await input.inputValue(), /^Keep this draft\n\nReview/)
  await work.check()
  await page.locator('.composer-location .project-picker-trigger').waitFor()
  assert.equal(await projectPicker.count(), 0)
  assert.match(await input.inputValue(), /^Keep this draft\n\nReview/)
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
  await writeFile(join(cwd, 'preview.html'), '<!doctype html><h1>Rendered HTML</h1><script>document.body.dataset.unsafe="yes"</script>')
  const sheet = price => workbook('<worksheet><sheetData><row><c r="A1"><v>' + price + '</v></c></row></sheetData></worksheet>')
  await writeFile(join(cwd, 'quotes.xlsx'), await sheet(428))
  await writeFile(join(cwd, 'suppliers.csv'), 'supplier,price\nA,500\nB,428')
  await writeFile(join(directory, 'outside.md'), '# Outside')
  await symlink(join(directory, 'outside.md'), join(cwd, 'escape.md'))
  await writeFile(join(projectRoot, 'REPORT.md'), '# Project report')
  await mkdir(join(projectRoot, 'src'))
  await writeFile(join(projectRoot, 'src', 'main.ts'), 'export const value = 7')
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
  insert.run('project-report', projectTask.id, 'assistant', 'claude', JSON.stringify([{ type: 'text', text: '[Project report](REPORT.md)' }]), 'done', new Date().toISOString())
  db.close()
  await page.reload()
  const host = await app.browserWindow(page)
  const initialSize = await host.evaluate(win => win.getSize())
  await host.evaluate(win => win.setSize(1200, 790))
  await code.check()
  await input.fill('A draft with a folder')
  await projectPicker.click()
  await page.locator('.project-option').filter({ hasText: 'Fixture project' }).click()
  const inspector = page.locator('.workspace-shell > .code-inspector')
  await inspector.getByText('feature/example', { exact: true }).waitFor()
  assert.equal(await input.inputValue(), 'A draft with a folder')
  await projectPicker.click()
  await page.locator('.project-action').first().click()
  await inspector.waitFor({ state: 'detached' })
  await page.keyboard.press(shortcutKey + '+k')
  await search.fill('Fixture project')
  await page.locator('.task-finder [role=option]').filter({ hasText: 'Fixture project' }).waitFor()
  await page.keyboard.press('Enter')
  await inspector.getByText('feature/example', { exact: true }).waitFor()
  assert.equal(await input.inputValue(), 'A draft with a folder')
  await work.check()
  await inspector.waitFor({ state: 'detached' })
  assert.equal(await input.inputValue(), 'A draft with a folder')
  await input.fill('')
  await host.evaluate((win, size) => win.setSize(...size), initialSize)
  console.log('Fixtures ready; verifying projectless auto-preview')
  await page.locator('.recent-task button[data-location=local]').filter({ hasText: projectless.title }).click()
  await page.locator('.workbench-markdown h1').filter({ hasText: 'Rendered report' }).waitFor()
  await assertInstant('.preview-pane')
  assert.ok(await page.locator('.workbench-markdown').evaluate(el =>
    parseFloat(getComputedStyle(el).paddingInlineStart) <= 20))
  assert.equal(await page.locator('.workbench-markdown table').count(), 1)
  assert.equal(await page.locator('.artifact-chip').count(), 1)
  console.log('Auto-preview passed; verifying manual links and tabs')
  await page.getByRole('button', { name: `Close ${reportName}`, exact: true }).click()
  await page.locator('.workbench-panel').waitFor({ state: 'detached' })
  const link = page.getByRole('link', { name: '下载 Mac 配置评估报告', exact: true })
  assert.equal(await link.getAttribute('aria-disabled'), 'false')
  await link.click()
  await page.locator('.workbench-markdown h1').waitFor()
  await page.getByRole('link', { name: 'Code', exact: true }).click()
  await page.locator('.project-file-line.is-target[data-line="2"]').waitFor()
  assert.equal(await page.getByRole('tab').count(), 2)
  await page.getByRole('tab', { name: reportName, exact: true }).click()
  await page.getByRole('link', { name: 'HTML', exact: true }).click()
  await page.frameLocator('iframe[title="preview.html"]').getByRole('heading', { name: 'Rendered HTML' }).waitFor()
  assert.equal(await page.frameLocator('iframe[title="preview.html"]').locator('body').getAttribute('data-unsafe'), null)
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
  await page.locator('.workbench-panel').waitFor({ state: 'detached' })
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
  await page.locator('.recent-task button[data-location=local]').filter({ hasText: projectTask.title }).click()
  await code.check()
  await host.evaluate(win => win.setSize(1200, 790))
  await inspector.getByRole('button', { name: 'Project files' }).click()
  await inspector.getByText('src', { exact: true }).click()
  await inspector.getByText('main.ts', { exact: true }).click()
  await page.locator('.project-file-line').filter({ hasText: 'export const value' }).waitFor()
  assert.equal(await inspector.count(), 0)
  await page.getByRole('button', { name: 'Close main.ts', exact: true }).click()
  await inspector.getByText('main.ts', { exact: true }).waitFor()
  await inspector.getByRole('button', { name: 'Parent folder' }).click()
  await inspector.getByText('REPORT.md', { exact: true }).waitFor()
  await writeFile(join(projectRoot, 'fresh.md'), '# New')
  await inspector.getByRole('button', { name: 'Refresh folder' }).click()
  await inspector.getByText('fresh.md', { exact: true }).waitFor()
  await inspector.getByRole('button', { name: 'Review', exact: true }).click()
  await inspector.locator('.session-review-scroll h3').first().waitFor()
  await page.locator('.session-review-toggle').click()
  await inspector.waitFor({ state: 'detached' })
  await page.keyboard.press('Control+Shift+d')
  await inspector.waitFor()
  await host.evaluate(win => win.setSize(880, 690))
  await inspector.waitFor({ state: 'detached' })
  await page.locator('.session-review-toggle').click()
  await page.locator('.popover.session-review').getByRole('button', { name: 'Project files' }).click()
  await page.locator('.popover.session-review').getByText('fresh.md', { exact: true }).waitFor()
  await host.evaluate(win => win.setSize(1200, 790))
  await inspector.waitFor()
  await host.evaluate(win => win.setSize(880, 690))
  await inspector.waitFor({ state: 'detached' })
  assert.equal(await page.locator('.popover.session-review').count(), 0)
  await page.locator('.session-review-toggle').click()
  await page.locator('.popover.session-review').getByText('fresh.md', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await work.check()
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
  await page.locator('.workbench-panel').waitFor({ state: 'detached' })
  assert.match(await input.inputValue(), /Quotes.*A1/)
  assert.match(await input.inputValue(), /Check the quoted price/)
  await writeFile(join(cwd, 'quotes.xlsx'), await sheet(500))
  await page.reload()
  await page.locator('.recent-task button[data-location=local]').filter({ hasText: projectless.title }).click()
  await page.locator('.workbench-markdown h1').waitFor()
  await hidePreview.click()
  await quotes.click()
  await page.locator('td[data-cell="A1"]').filter({ hasText: '500' }).waitFor()
  await page.getByRole('button', { name: 'Previous preview' }).click()
  await page.locator('dialog td[data-cell="A1"]').filter({ hasText: '428' }).waitFor()
  await page.keyboard.press('Escape')
  await hidePreview.click()
  assert.equal(errors.length, 0, errors.join('\n'))
  console.log('CSV, XLSX, sheet selection, revision and retained original verified')
  if (process.argv.includes('--live')) {
    await page.getByRole('button', { name: 'New chat', exact: true }).click()
    await page.locator('.task-welcome').waitFor()
    await page.getByPlaceholder('Do anything').fill('Create live-report.md in the current working directory using the file editing tool. Its entire content should be a Markdown heading: # Live file preview verified. Then reply with a Markdown link to the file. Do not run commands or access other files.')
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
  console.log(JSON.stringify({ passed: true, directory, viewport, narrow: process.argv.includes('--narrow'), checks: ['legacy auto-preview', 'encoded report click', 'Markdown table', 'nested file links', 'syntax and line target', 'HTML sandbox', 'multiple tabs', 'hide and restore preview tabs', 'visible missing-file error', 'traversal and symlink denial', 'task-scoped IPC', 'project context', 'task switching'] }))
} catch (error) {
  console.error(error)
  if (app) {
    const page = await app.firstWindow()
    await page.screenshot({ path: join(directory, 'failure.png') })
  }
  console.error(`Isolated diagnostics: ${directory}`)
  process.exitCode = 1
} finally {
  if (app) await app.close()
}
