// Opt-in Electron check after building @linksense/shared. No account or network required.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { _electron } from 'playwright'
import { build } from 'vite'

async function startPreview(t) {
  const directory = await mkdtemp(join(tmpdir(), 'linksense-harness-'))
  const entry = join(directory, 'main.cjs')
  let app
  t.after(async () => {
    try { await app?.close() } finally { await rm(directory, { recursive: true, force: true }) }
  })
  await build({
    configFile: false, logLevel: 'error', root: import.meta.dirname, base: './',
    define: { __OPPO_SANS_LICENSE__: 'null' },
    build: {
      outDir: directory, minify: false,
      rollupOptions: { input: join(import.meta.dirname, 'cloud-preview.html') },
    },
  })
  await writeFile(entry, `
    const { app, BrowserWindow } = require('electron')
    app.setPath('userData', __dirname)
    app.whenReady().then(() => new BrowserWindow({
      width: 1120, height: 790, show: false, webPreferences: { backgroundThrottling: false }
    }).loadFile(__dirname + '/cloud-preview.html'))
  `)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [entry], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.waitForLoadState()
  await page.evaluate(() => localStorage.setItem('linksense.language', 'en-US'))
  const open = async query => {
    await page.goto(new URL('cloud-preview.html?' + query, page.url()).href)
    try {
      await page.locator('.cloud-workspace').waitFor()
    } catch (error) {
      if (errors.length) throw new Error(errors.join('\n'), { cause: error })
      throw error
    }
  }
  return { app, page, open, errors }
}

test('desktop follows the assigned cloud agent across setup, drafts and running tasks', async t => {
  const { app, page, open, errors } = await startPreview(t)
  const draftAgent = page.locator('.cloud-draft-agent')
  const sessionIdentity = page.locator('.composer-context-label')
  const input = page.getByRole('textbox', { name: 'Message the cloud agent', exact: true })
  const draftText = () => input.evaluate(element =>
    Array.from(element.querySelectorAll('.cm-line'), line => line.textContent).join('\n'))
  const send = page.locator('.cloud-send')
  const sendOptions = page.getByRole('button', { name: 'Send options' })
  const guide = page.getByRole('menuitem', { name: /^Guide the current turn/ })
  await open('server=claude')
  await page.locator('.cloud-draft-agent').filter({ hasText: 'Claude Agent' }).waitFor()
  await page.locator('.task-welcome-heading .task-welcome-logo').waitFor()
  assert.equal(await page.locator('.titlebar [role=radiogroup]').count(), 0)
  await page.getByRole('button', { name: 'Add files', exact: true }).focus()
  await page.locator('.cloud-composer-footer').click()
  assert.ok(await input.evaluate(field => field === document.activeElement), 'Clicking the cloud composer toolbar focuses the input')
  await page.keyboard.type('Unsaved introduction')
  assert.equal(await draftText(), 'Unsaved introduction')
  assert.equal(await page.locator('.project-picker-trigger').count(), 0)
  assert.ok(await page.locator('.task-welcome-actions button').evaluateAll(buttons =>
    buttons.every(button => button.dataset.tooltipIgnore === 'true')),
  'Task suggestion buttons do not open the global button tooltip')
  assert.equal(await page.getByRole('button', { name: 'Coding prompts', exact: true }).count(), 0)
  await page.locator('.task-welcome-actions').getByRole('button', { name: 'Review changes', exact: true }).click()
  assert.match(await draftText(), /^Unsaved introduction\n\nReview the available/)
  await input.and(page.locator(':focus')).waitFor()
  const unsent = await draftText()
  await page.evaluate(() => localStorage.setItem('linksense.workspaceMode', 'code'))
  await page.reload()
  await page.locator('.cloud-draft-agent').waitFor()
  assert.equal(await page.locator('.titlebar [role=radiogroup]').count(), 0)
  assert.equal(await draftText(), unsent)
  await open('server=claude&legacy')
  await input.and(page.locator(':focus')).waitFor()
  assert.equal(await page.locator('.main-titlebar .execution-mode-icon, .main-titlebar .execution-mode-badge').count(), 0,
    'Cloud titlebar does not show execution-mode chrome')
  await sessionIdentity.first().waitFor()
  assert.equal(await page.locator('.session-agent').count(), 0,
    'Existing sessions do not repeat the agent label in the composer')
  const controls = page.getByRole('group', { name: 'Session controls', exact: true })
  await controls.getByText('Cloud fixture project', { exact: true }).waitFor()
  await controls.getByText('Preview', { exact: true }).waitFor()
  assert.equal(await page.locator('.session-footer').count(), 0)
  await page.locator('.msg-assistant').getByTitle('Output tokens this reply · 42', { exact: true }).waitFor()
  const title = page.locator('.main-title')
  assert.ok(await title.evaluate(element => {
    const text = element.querySelector('.main-title-rename').getBoundingClientRect()
    const bounds = element.getBoundingClientRect()
    return text.left >= bounds.left && text.right <= bounds.right + 0.5
  }), 'The full short title remains visible without clipping')
  await title.locator('.main-title-rename').click()
  const nameField = title.locator('.main-title-input')
  await nameField.waitFor()
  assert.equal(await page.getByRole('dialog', { name: 'Rename chat', exact: true }).count(), 0)
  assert.equal(await nameField.inputValue(), 'Desktop architecture review')
  await nameField.fill('A revised cloud task')
  await nameField.press('Enter')
  await title.getByRole('alert').waitFor()
  assert.equal(await nameField.inputValue(), 'A revised cloud task')
  await nameField.press('Enter')
  await nameField.waitFor({ state: 'detached' })
  assert.equal(await title.textContent(), 'A revised cloud task')
  await page.locator('.thread').focus()
  assert.equal(await page.locator('.thread').evaluate(element => getComputedStyle(element).outlineStyle), 'none',
    'Focusing the conversation scroller does not draw a frame around it')
  const contextRing = page.getByRole('button', { name: 'Context 56k / 200k (28%)', exact: true })
  await contextRing.click()
  const context = page.getByRole('dialog', { name: 'Context', exact: true })
  await context.getByText('28% used', { exact: true }).waitFor()
  await context.getByText('Used', { exact: true }).waitFor()
  await context.getByText('Free space', { exact: true }).waitFor()
  assert.equal(await context.locator('.context-usage-row').count(), 2)
  await page.keyboard.press('Escape')
  await context.waitFor({ state: 'hidden' })
  const dock = page.locator('.workspace-shell > .docked-review')
  const review = page.getByRole('button', { name: 'Activity Panel', exact: true })
  assert.equal(await dock.count(), 0)
  await review.click()
  await dock.getByText('review.md', { exact: true }).waitFor()
  await dock.getByRole('button', { name: /layout\.ts/ }).click()
  const diff = page.getByRole('dialog', { name: 'File changes', exact: true })
  await diff.getByText('No diff preview is available for this edit.', { exact: true }).waitFor()
  assert.equal(await diff.locator('.change-counts').count(), 0)
  assert.equal(await diff.getByRole('button', { name: 'Open current file' }).count(), 0)
  await page.keyboard.press('Escape')
  await diff.waitFor({ state: 'detached' })
  assert.equal(await dock.locator('.project-directory').count(), 0)
  const window = await app.browserWindow(page)
  await window.evaluate(win => win.setSize(730, 650))
  await dock.waitFor({ state: 'detached' })
  await page.locator('.session-review-toggle').click()
  await page.locator('.session-review').getByText('review.md', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.session-review').waitFor({ state: 'hidden' })
  assert.ok(await page.locator('.session-review-toggle').evaluate(node => document.activeElement === node))
  await window.evaluate(win => win.setSize(1120, 790))
  await dock.waitFor()
  await review.click()
  await dock.waitFor({ state: 'detached' })
  await open('server=pi&assigned=claude&running&plan')
  await sessionIdentity.first().waitFor()
  assert.equal(await controls.getByText('Cloud fixture project').count(), 0)
  assert.equal(await page.locator('.context-usage-trigger').count(), 0, 'Do not show a context reading from another task or runtime')
  await page.evaluate(() => {
    const api = window.linksense
    const load = api.linksenseCloudGet
    window.interrupts = []
    api.linksenseCloudInterrupt = async (conversation, turn) => { window.interrupts.push({ conversation, turn }) }
    let queue = []
    api.linksenseCloudGet = async id => ({ ...await load(id), queuedMessages: queue })
    api.linksenseCloudQueue = async ({ text }) => {
      queue = [{ id: crypto.randomUUID(), text, status: 'waiting_previous_turn', attachmentCount: 0, canRecall: true }]
    }
    api.linksenseCloudQueueAction = async ({ pendingId, action }) => {
      if (action !== 'recall' || queue[0]?.id !== pendingId) throw new Error('Unknown queue entry')
      const text = queue[0].text
      queue = []
      return { text, priorityCapabilityIds: [], knowledgeBaseIds: [] }
    }
  })
  await input.fill('After Claude finishes')
  assert.equal(await send.getAttribute('aria-label'), 'Queue for the next turn')
  await sendOptions.click()
  assert.ok(await guide.isDisabled())
  await page.keyboard.press('Escape')
  await input.press('Control+Enter')
  assert.equal(await draftText(), 'After Claude finishes')
  await input.press('Enter')
  const queue = page.getByRole('region', { name: 'Queued messages' })
  await queue.getByText('After Claude finishes').waitFor()
  await queue.getByRole('button', { name: 'Return to composer' }).click()
  await queue.waitFor({ state: 'detached' })
  assert.equal(await draftText(), 'After Claude finishes')
  const stop = page.locator('.cloud-stop')
  await review.click()
  const reviewPane = page.locator('.docked-review')
  await reviewPane.getByRole('button', { name: 'Hide preview panel' }).focus()
  await page.keyboard.press('Escape')
  await reviewPane.waitFor({ state: 'detached' })
  assert.deepEqual(await page.evaluate(() => window.interrupts), [])
  await stop.focus()
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => window.interrupts.length === 1)
  assert.deepEqual(await page.evaluate(() => window.interrupts), [{
    conversation: '00000000-0000-4000-8000-000000000102',
    turn: '00000000-0000-4000-8000-000000000201',
  }])
  assert.equal(await draftText(), 'After Claude finishes')
  await open('server=claude&minimal')
  await page.locator('.cloud-draft-agent').waitFor()
  await input.fill('Keep my text')
  await page.getByText('No model available for this Agent', { exact: true }).waitFor()
  assert.equal(await page.locator('.cloud-composer-warning').count(), 1)
  assert.ok(await send.isDisabled())
  await input.press('Enter')
  assert.equal(await draftText(), 'Keep my text')
  await draftAgent.filter({ hasText: 'Claude Agent' }).waitFor()
  await open('server=pi&setup')
  await page.locator('.cloud-gate').waitFor()
  assert.equal(await input.count(), 0)
  await open('server=pi&setup&legacy')
  await sessionIdentity.first().waitFor()
  for (const query of ['server=dsh&assigned=pi&running', 'server=pi&assigned=claude&running']) {
    await open(query)
    await sessionIdentity.first().waitFor()
    await page.evaluate(() => {
      window.calls = []
      window.linksense.linksenseCloudSteer = async input => { window.calls.push(input.text) }
    })
    await input.fill('Guide this turn')
    assert.equal(await send.getAttribute('aria-label'), 'Queue for the next turn')
    await sendOptions.click()
    assert.ok(await guide.isEnabled())
    await page.keyboard.press('Escape')
    await input.press('Control+Enter')
    await page.waitForFunction(() => window.calls.length === 1)
    assert.deepEqual(await page.evaluate(() => window.calls), ['Guide this turn'])
  }
  for (const query of ['server=codex&assigned=pi&running&plan', 'server=pi&assigned=dsh&running']) {
    await open(query)
    await sessionIdentity.first().waitFor()
    await input.fill('Wait for this turn')
    assert.equal(await send.getAttribute('aria-label'), 'Queue for the next turn')
    await sendOptions.click()
    assert.ok(await guide.isDisabled())
    await page.keyboard.press('Escape')
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(780, 660))
  await open('server=pi&assigned=dsh')
  await page.locator('.cloud-draft-agent').filter({ hasText: 'Pi' }).waitFor()
  await page.evaluate(() => {
    window.calls = []
    Object.assign(window.linksense, {
      linksenseCapabilities: async () => { window.calls.push('skills'); return { items: [] } },
      linksenseKnowledge: async () => { window.calls.push('knowledge'); return { items: [], nextCursor: null } },
      pathForFile: file => file.name,
      linksenseCloudFileMetadata: async path => ({ path, name: path, size: 4, mimeType: 'text/plain' }),
      linksenseCloudUploadAttachment: async () => { window.calls.push('upload'); return { id: 'file' } },
      linksenseCloudSend: async () => { window.calls.push('send'); return { status: 'running', turnId: 'test' } },
    })
  })
  await page.locator('.cloud-resource-trigger').click()
  await page.waitForFunction(() => window.calls.includes('knowledge'))
  assert.equal(await page.locator('.cloud-resource-types').count(), 0)
  await page.keyboard.press('Escape')
  await input.fill('Review this')
  await page.locator('.cloud-file-input').setInputFiles({
    name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('test'),
  })
  await page.getByText('notes.txt', { exact: true }).waitFor()
  assert.equal(await draftText(), 'Review this')
  assert.equal(await page.locator('.cloud-composer-attachment').count(), 1)
  assert.equal(await page.locator('.titlebar [role=radiogroup]').count(), 0)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await send.click()
  assert.equal(await page.locator('.cloud-draft-agent, .session-agent').count(), 0)
  await page.getByRole('alert').filter({ hasText: 'DeepSeek Harness' }).waitFor()
  assert.equal(await draftText(), 'Review this')
  assert.deepEqual(await page.evaluate(() => window.calls), ['knowledge'])
  await send.click()
  await page.waitForFunction(() => window.calls.includes('send'))
  assert.deepEqual(await page.evaluate(() => window.calls), ['knowledge', 'upload', 'send'])
  await open('server=codex&assigned=pi')
  await page.evaluate(() => {
    window.linksense.linksenseCapabilities = async () => ({ items: [{
      id: crypto.randomUUID(), type: 'skill', name: 'Draft helper', status: 'active', preference_status: 'enabled',
    }] })
  })
  await page.locator('.cloud-resource-trigger').click()
  await page.locator('.cloud-resource-choices button').filter({ hasText: 'Draft helper' }).click()
  await page.keyboard.press('Escape')
  await input.fill('Review this selection')
  await send.click()
  assert.equal(await page.locator('.cloud-draft-agent, .session-agent').count(), 0)
  const unsupported = page.locator('.cloud-resource-chips button.is-unavailable')
  await unsupported.waitFor()
  assert.ok(await send.isDisabled())
  await unsupported.click()
  assert.equal(await draftText(), 'Review this selection')
  assert.ok(await send.isEnabled())
  assert.deepEqual(errors, [])
})

test('Pi context uses the historical model window in a fixed-model task and keeps estimates legible without a window', async t => {
  const { app, page, open, errors } = await startPreview(t)
  const fixture = 'server=pi&legacy&request-usage'
  await open(fixture)
  await page.getByRole('button', { name: 'Last request · 52k / 200k (26%) · Provider-reported' }).click()
  const context = page.getByRole('dialog', { name: 'Last request', exact: true })
  await context.getByText('Historical model · Provider-reported', { exact: true }).waitFor()
  await context.getByText('Cached input', { exact: true }).waitFor()
  assert.equal(await page.locator('.pill-model').count(), 0)
  await open(fixture + '&missing-context-window')
  const window = await app.browserWindow(page)
  await window.evaluate(win => win.setSize(730, 650))
  await page.getByRole('button', { name: 'Last request · 52k tokens · Estimated' }).click()
  await context.getByText('retired-model · Estimated', { exact: true }).waitFor()
  assert.equal(await context.getByText('Free space').count(), 0)
  assert.doesNotMatch(await context.innerText(), /%/u)
  assert.ok(await context.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    return bounds.left >= 0 && bounds.right <= innerWidth
  }))
  assert.deepEqual(errors, [])
})

test('cloud review waits for a turn’s final changes and exports persisted history', async t => {
  const { page, open, errors } = await startPreview(t)
  const dock = page.locator('.workspace-shell > .docked-review')
  const review = page.getByRole('button', { name: 'Activity Panel', exact: true })
  await open('legacy&review-history')
  const liveReply = page.locator('.msg-assistant').filter({ hasText: 'Live review answer' })
  const inlineDiff = liveReply.locator('.message-change-review')
  await liveReply.waitFor()
  await page.locator('.thread .message-change-review').waitFor()
  assert.equal(await inlineDiff.count(), 0)
  if (await dock.count() === 0) await review.click()
  await dock.getByRole('button', { name: /first-live\.ts/ }).waitFor()
  await page.evaluate(() => window.previewReviewEvent('reply'))
  await liveReply.and(page.locator('.status-done')).waitFor()
  assert.equal(await inlineDiff.count(), 0, 'A completed reply does not expose the active turn’s diff')
  await page.evaluate(() => window.previewReviewEvent('change'))
  await dock.getByRole('button', { name: /later-live\.ts/ }).waitFor()
  assert.equal(await inlineDiff.count(), 0)
  const stop = page.locator('.cloud-stop')
  await stop.waitFor()
  await page.evaluate(() => window.previewReviewEvent('retry'))
  await stop.waitFor({ state: 'hidden' })
  assert.equal(await inlineDiff.count(), 0, 'A retryable error does not end the active turn')
  const statsBefore = await page.evaluate(() => window.previewStatsRequests())
  await page.evaluate(() => window.previewReviewEvent('end'))
  await inlineDiff.waitFor()
  assert.equal(await page.locator('.thread .message-change-review').count(), 2)
  await page.waitForFunction(previous => window.previewStatsRequests() > previous, statsBefore)
  await dock.getByText('50.0% succeeded', { exact: false }).waitFor()
  await dock.getByText('0.4 tok/s', { exact: true }).waitFor()
  await page.evaluate(() => {
    window.markdownExport = null
    window.linksense.linksenseCloudExportHistory = async (id, scope) => {
      const snapshot = await window.linksense.linksenseCloudGet(id)
      const [, , account] = JSON.parse(scope)
      if (account !== '00000000-0000-4000-8000-000000000301') throw new Error('Export lost account scope')
      return { ...snapshot, messages: [
        { ...snapshot.messages[0], id: crypto.randomUUID(), content_text: 'Older recovered message' },
        ...snapshot.messages,
      ] }
    }
    window.linksense.saveMarkdown = async (...value) => { window.markdownExport = value; return true }
  })
  await page.getByRole('button', { name: 'Export Markdown', exact: true }).click()
  await page.waitForFunction(() => window.markdownExport)
  const [markdown] = await page.evaluate(() => window.markdownExport)
  assert.match(markdown, /Older recovered message/)
  assert.match(markdown, /Generated file: `review\.md`/)
  assert.deepEqual(errors, [])
})
