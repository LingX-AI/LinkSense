// Opt-in Electron check after building @linksense/shared. No account or network required.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { _electron } from 'playwright'
import { build } from 'vite'
import tailwindcss from '@tailwindcss/vite'

async function startPreview(t) {
  const directory = await mkdtemp(join(tmpdir(), 'linksense-harness-'))
  const entry = join(directory, 'main.cjs')
  let app
  t.after(async () => {
    try { await app?.close() } finally { await rm(directory, { recursive: true, force: true }) }
  })
  await build({
    configFile: false, logLevel: 'error', root: import.meta.dirname, base: './',
    plugins: [tailwindcss()],
    resolve: { alias: { '@': join(import.meta.dirname, '../src/renderer/src') } },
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
    buttons.every(button => !button.hasAttribute('title') && !button.hasAttribute('data-tooltip') && !button.hasAttribute('data-tooltip-ignore'))),
  'Task suggestion buttons do not carry tooltip attributes')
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
  await page.locator('.msg-assistant .msg-output-count .sr-only').filter({ hasText: 'Output tokens this reply · 42' }).waitFor()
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
  const panel = page.locator('.workspace-shell > .preview-pane')
  const diff = panel.getByRole('tabpanel', { name: 'File changes', exact: true })
  await diff.getByText('No diff preview is available for this edit.', { exact: true }).waitFor()
  assert.equal(await page.getByRole('dialog', { name: 'File changes', exact: true }).count(), 0)
  assert.equal(await diff.locator('.change-counts').count(), 0)
  assert.equal(await diff.getByRole('button', { name: 'Open current file' }).count(), 0)
  const compactPreview = page.getByRole('button', { name: 'Cloud file preview', exact: true })
  await diff.focus()
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  await compactPreview.and(page.locator(':focus')).waitFor()
  assert.equal(await dock.locator('.project-directory').count(), 0)
  await dock.getByRole('button', { name: 'review.md', exact: true }).click()
  const fileTab = panel.getByRole('tab', { name: 'review.md', exact: true })
  await panel.getByText('Reviewed desktop design', { exact: true }).waitFor()
  await panel.getByRole('tab', { name: 'File changes', exact: true }).click()
  await diff.getByText('No diff preview is available for this edit.').waitFor()
  await panel.getByRole('button', { name: 'Close File changes', exact: true }).click()
  await fileTab.and(page.locator(':focus')).waitFor()
  await panel.getByRole('button', { name: 'Close review.md', exact: true }).click()
  await panel.waitFor({ state: 'hidden' })
  const window = await app.browserWindow(page)
  await window.evaluate(win => win.setSize(730, 650))
  await dock.waitFor({ state: 'detached' })
  await page.locator('.session-review-toggle').click()
  await page.locator('.session-review').getByText('review.md', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.session-review').waitFor({ state: 'hidden' })
  assert.ok(await page.locator('.session-review-toggle').evaluate(node => document.activeElement === node))
  const changes = page.locator('.message-change-review')
  await changes.locator('.change-summary').click()
  await diff.getByText('No diff preview is available for this edit.').waitFor()
  assert.equal(await diff.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true)
  await diff.focus()
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  const changeRow = changes.getByRole('button', { name: /layout\.ts/ })
  await changeRow.click()
  await diff.getByText('No diff preview is available for this edit.').waitFor()
  await panel.getByRole('button', { name: 'Close File changes', exact: true }).click()
  await panel.waitFor({ state: 'hidden' })
  await changeRow.and(page.locator(':focus')).waitFor()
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
    await input.press('ControlOrMeta+a')
    await page.keyboard.insertText('Guide this turn')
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
  await page.locator('.composer-add-trigger').click()
  await page.locator('[data-cloud-add="resources"]').click()
  await page.waitForFunction(() => window.calls.includes('skills'))
  assert.equal(await page.locator('.cloud-resource-types').count(), 1)
  assert.equal(await page.locator('.cloud-resource-types button').count(), 2)
  await page.locator('.cloud-resource-types button').filter({ hasText: 'Resource library' }).click()
  await page.waitForFunction(() => window.calls.includes('knowledge'))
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
  assert.deepEqual(await page.evaluate(() => window.calls), ['skills', 'knowledge'])
  await send.click()
  await page.waitForFunction(() => window.calls.includes('send'))
  assert.deepEqual(await page.evaluate(() => window.calls), ['skills', 'knowledge', 'upload', 'send'])
  await open('server=codex&assigned=pi')
  await page.evaluate(() => {
    const id = crypto.randomUUID()
    window.skillId = id
    window.sentInputs = []
    Object.assign(window.linksense, {
      linksenseCapabilities: async () => ({ items: [{
        id, type: 'skill', name: 'Draft helper', slug: 'draft-helper', display_name: 'Draft helper',
        description: 'Helps with drafts', status: 'active', preference_status: 'enabled',
      }] }),
      linksenseCloudSend: async input => {
        window.sentInputs.push(input)
        return { status: 'running', turnId: 'test-skill' }
      },
    })
  })
  await page.locator('.composer-add-trigger').click()
  await page.locator('[data-cloud-add="resources"]').click()
  await page.locator('.cloud-resource-choices button').filter({ hasText: 'Draft helper' }).click()
  await page.keyboard.press('Escape')
  await input.fill('Review this selection')
  await send.click()
  await page.getByRole('alert').filter({ hasText: 'Pi' }).waitFor()
  assert.equal(await page.locator('.cloud-draft-agent, .session-agent').count(), 0)
  await page.locator('.cloud-resource-chips button').filter({ hasText: 'Draft helper' }).waitFor()
  assert.equal(await page.locator('.cloud-resource-chips button.is-unavailable').count(), 0)
  assert.equal(await draftText(), 'Review this selection')
  assert.ok(await send.isEnabled())
  await send.click()
  await page.waitForFunction(() => window.sentInputs.length === 1)
  assert.deepEqual(await page.evaluate(() => window.sentInputs[0].priorityCapabilityIds),
    [await page.evaluate(() => window.skillId)])
  assert.deepEqual(errors, [])
})

test('cloud slash commands list cloud resources and attach skills and knowledge on any harness', async t => {
  const { page, open, errors } = await startPreview(t)
  await open('server=pi')
  await page.evaluate(() => {
    const skillId = '00000000-0000-4000-8000-000000000701'
    const knowledgeId = '00000000-0000-4000-8000-000000000702'
    window.slashCalls = { sent: [] }
    Object.assign(window.linksense, {
      linksenseCapabilities: async () => ({ items: [{
        id: skillId, type: 'skill', name: 'report-helper', slug: 'report-helper',
        display_name: 'Report helper', description: 'Build and review reports',
        status: 'active', preference_status: 'enabled', logo_url: null,
        is_builtin: false, can_delete: false, created_at: null, updated_at: null,
      }] }),
      linksenseKnowledgeSearchAvailable: async () => true,
      linksenseKnowledge: async () => ({
        items: [{
          id: knowledgeId, name: 'Policies', description: null, source_type: 'local',
          lifecycle_status: 'active', availability_status: 'enabled',
          owner: { id: skillId, name: 'Fixture' }, is_owner: true, access_sources: [],
          document_count: 1, ready_document_count: 1, storage_used_bytes: 10,
          storage_quota_bytes: 1000, archived_at: null, updated_at: '2026-12-10T11:58:00.000Z',
          permissions: { view_content: true, archive: false, restore: false, delete: false },
        }],
        nextCursor: null,
      }),
      linksenseCloudSend: async input => {
        window.slashCalls.sent.push(input)
        return { status: 'running', turnId: '00000000-0000-4000-8000-000000000703' }
      },
    })
    window.skillId = skillId
    window.knowledgeId = knowledgeId
  })
  const input = page.getByRole('textbox', { name: 'Message the cloud agent', exact: true })
  const list = page.getByRole('listbox', { name: 'Cloud skills, knowledge bases and commands', exact: true })
  await page.locator('.composer-add-trigger').click()
  await page.locator('[data-cloud-add="resources"]').click()
  await page.locator('.cloud-resource-types button').filter({ hasText: 'Resource library' }).waitFor()
  await page.locator('.cloud-resource-choices button').filter({ hasText: 'Report helper' }).waitFor()
  await page.keyboard.press('Escape')
  await input.fill('/')
  await list.waitFor()
  await list.getByText('Report helper', { exact: true }).waitFor()
  await list.getByText('Policies', { exact: true }).waitFor()
  await page.keyboard.press('Enter')
  await page.locator('.cloud-resource-chips button').filter({ hasText: 'Report helper' }).waitFor()
  assert.equal(await page.locator('.cloud-resource-chips button').count(), 1)
  await input.fill('/')
  await list.getByText('Policies', { exact: true }).click()
  await page.locator('.cloud-resource-chips button').filter({ hasText: 'Policies' }).waitFor()
  assert.equal(await page.locator('.cloud-resource-chips button').count(), 2)
  await input.fill('Summarize the policies')
  await page.locator('.cloud-send').click()
  await page.waitForFunction(() => window.slashCalls.sent.length === 1)
  assert.deepEqual(await page.evaluate(() => {
    const sent = window.slashCalls.sent[0]
    return {
      text: sent.text,
      priorityCapabilityIds: sent.priorityCapabilityIds,
      knowledgeBaseIds: sent.knowledgeBaseIds,
    }
  }), {
    text: 'Summarize the policies',
    priorityCapabilityIds: ['00000000-0000-4000-8000-000000000701'],
    knowledgeBaseIds: ['00000000-0000-4000-8000-000000000702'],
  })
  assert.deepEqual(errors, [])
})

test('a cloud send visually clears the composer while retaining the draft until admission', async t => {
  const { page, open, errors } = await startPreview(t)
  await open('server=codex&legacy')
  const draft = 'Keep this draft if sending fails'
  const input = page.getByRole('textbox', { name: 'Message the cloud agent', exact: true })
  await page.evaluate(() => {
    window.linksense.linksenseCloudSend = () => new Promise((_resolve, reject) => {
      window.failPendingCloudSend = () => reject(new Error('Fixture send failure'))
    })
  })
  await input.fill(draft)
  await page.locator('.cloud-send').click()
  await page.waitForFunction(() => Boolean(window.failPendingCloudSend))
  await input.locator('.cm-placeholder').waitFor()

  const persisted = await page.evaluate(text => {
    window.dispatchEvent(new Event('pagehide'))
    return Object.keys(localStorage)
      .filter(key => key.startsWith('linksense.draft.'))
      .some(key => JSON.parse(localStorage.getItem(key)).text === text)
  }, draft)
  assert.equal(persisted, true)

  await page.evaluate(() => window.failPendingCloudSend())
  await page.getByText('Fixture send failure', { exact: true }).waitFor()
  await input.locator('.cm-line').filter({ hasText: draft }).waitFor()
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

test('explicit cloud queue retry keeps its request key and uploaded image until the draft changes', async t => {
  const { page, open, errors } = await startPreview(t)
  await open('server=claude&running')
  await page.evaluate(() => {
    window.submissions = []
    window.imageUploads = 0
    Object.assign(window.linksense, {
      pathForFile: () => null,
      linksenseCloudRemoveAttachment: async () => {},
      linksenseCloudUploadPastedImage: async () => {
        window.imageUploads++
        return { id: crypto.randomUUID() }
      },
      linksenseCloudQueue: async input => {
        window.submissions.push(input)
        throw new Error('Network response lost')
      },
    })
  })
  const input = page.getByRole('textbox', { name: 'Message the cloud agent', exact: true })
  const send = page.getByRole('button', { name: 'Queue for the next turn', exact: true })
  await input.fill('Compare this screenshot')
  await page.locator('.cloud-file-input').setInputFiles({
    name: 'screen.png', mimeType: 'image/png', buffer: Buffer.from('test screenshot'),
  })
  await page.locator('.cloud-composer-attachment').waitFor()
  for (const count of [1, 2]) {
    await send.click()
    await page.waitForFunction(count => window.submissions.length === count, count)
    await input.getByText('Compare this screenshot', { exact: true }).waitFor()
    await page.getByRole('alert').getByText(/Network response lost/).waitFor({ timeout: 5000 })
  }
  const keys = () => page.evaluate(() => window.submissions.map(item => item.idempotencyKey))
  const [first, retry] = await keys()
  assert.ok(first)
  assert.equal(retry, first, 'Manual retry of an unchanged draft reuses the original POST key')
  assert.equal(await page.evaluate(() => window.imageUploads), 1)
  await page.locator('.cloud-composer-attachment-remove').click()
  await page.locator('.cloud-file-input').setInputFiles({
    name: 'screen.png', mimeType: 'image/png', buffer: Buffer.from('replacement screenshot'),
  })
  await send.click()
  await page.waitForFunction(() => window.submissions.length === 3)
  assert.notEqual((await keys())[2], first)
  assert.equal(await page.evaluate(() => window.imageUploads), 2)
  assert.deepEqual(errors, [])
})

test('cloud annotation retry reuses staged screenshots and removes replaced or excluded images before sending', async t => {
  const { page, open, errors } = await startPreview(t)
  await open('server=claude&running&annotation-retry')
  await page.evaluate(() => {
    const api = window.linksense
    const load = api.linksenseCloudGet
    const staged = new Map()
    window.annotationsFixture = { requests: [], uploads: [], removed: [], blockDeletion: false, accepted: [] }
    const state = window.annotationsFixture
    window.attachAcceptedScreenshot = () => {
      for (const file of staged.values()) file.status = 'bound'
    }
    api.linksenseCloudGet = async (conversationId, scope) => {
      const detail = await load(conversationId, scope)
      const keys = state.hideAcceptanceOnce ? [] : state.accepted
      state.hideAcceptanceOnce = false
      return { ...detail, files: [...staged.values()], acceptedSubmissionKeys: keys }
    }
    api.linksenseCloudUploadPastedImage = async (conversationId, accountScope, type, bytes) => {
      const id = crypto.randomUUID()
      const file = { id, conversation_id: conversationId, turn_id: null, kind: 'attachment', status: 'staged',
        source: 'user_upload', filename: 'capture.png', mime_type: type, size_bytes: bytes.byteLength,
        downloadable: false, created_at: '2026-12-10T12:00:00.000Z', updated_at: '2026-12-10T12:00:00.000Z' }
      staged.set(id, file)
      state.uploads.push({ accountScope, id })
      return file
    }
    api.linksenseCloudRemoveAttachment = async (conversationId, id, scope) => {
      if (staged.get(id)?.conversation_id !== conversationId) throw new Error('Wrong attachment conversation')
      state.removed.push({ id, scope })
      if (!state.blockDeletion) staged.delete(id)
    }
    api.linksenseCloudQueue = async input => {
      state.requests.push({ input, fileIds: [...staged.values()].filter(file => file.status === 'staged').map(file => file.id) })
      if (state.acceptNext) {
        state.accepted.push(input.idempotencyKey)
        state.hideAcceptanceOnce = true
      }
      throw new Error('Queue response lost')
    }
  })
  const input = page.getByRole('textbox', { name: 'Message the cloud agent', exact: true })
  const send = page.locator('.cloud-send')
  const showScreenshot = (type, value) => page.evaluate(([type, value]) => window.previewBrowserAnnotation({
    type,
    annotation: {
      id: '00000000-0000-4000-8000-000000000601', number: 1, kind: 'element', label: 'Heading', note: '',
      url: 'https://example.org/review', pageTitle: 'Fixture', rect: { x: 0, y: 0, width: 24, height: 20 },
      viewport: { width: 800, height: 600 }, screenshot: { mimeType: 'image/png', data: btoa(value) },
    },
  }), [type, value])
  const read = () => page.evaluate(() => window.annotationsFixture)
  const submit = async count => {
    await send.click()
    await page.waitForFunction(count => window.annotationsFixture.requests.length === count, count)
    await send.and(page.locator(':enabled')).waitFor()
  }
  await input.fill('Check the marked heading')
  await showScreenshot('created', 'first capture')
  await page.locator('.browser-annotation-chip').waitFor()
  await submit(1)
  await submit(2)
  const unchanged = await read()
  assert.equal(unchanged.uploads.length, 1)
  assert.deepEqual(unchanged.requests[1], unchanged.requests[0])
  await showScreenshot('updated', 'replacement capture')
  await page.evaluate(() => { window.annotationsFixture.blockDeletion = true })
  await send.click()
  await page.waitForFunction(() => window.annotationsFixture.removed.length === 1)
  await send.and(page.locator(':enabled')).waitFor()
  assert.equal((await read()).requests.length, 2, 'A deletion receipt alone cannot prove an old screenshot is no longer staged')
  await page.evaluate(() => { window.annotationsFixture.blockDeletion = false })
  await submit(3)
  const replaced = await read()
  assert.notEqual(replaced.requests[2].input.idempotencyKey, unchanged.requests[0].input.idempotencyKey)
  assert.deepEqual(replaced.requests[2].fileIds, [replaced.uploads[1].id])
  assert.deepEqual(replaced.removed.at(-1), { id: unchanged.uploads[0].id, scope: unchanged.uploads[0].accountScope })
  await page.locator('.browser-annotation-chip').click()
  await page.locator('.browser-annotation-include').click()
  assert.equal(await page.locator('.browser-annotation-include input').isChecked(), false)
  await submit(4)
  assert.deepEqual((await read()).requests[3].fileIds, [])
  await page.locator('.browser-annotation-include').click()
  assert.equal(await page.locator('.browser-annotation-include input').isChecked(), true)
  await page.evaluate(() => {
    window.annotationsFixture.acceptNext = true
    window.annotationsFixture.blockDeletion = true
  })
  await send.click()
  await page.waitForFunction(() => window.annotationsFixture.requests.length === 5)
  await page.locator('.browser-annotation-chip').waitFor({ state: 'detached' })
  const accepted = await read()
  assert.equal(accepted.requests[4].fileIds.length, 1)
  assert.ok(!accepted.removed.some(item => item.id === accepted.requests[4].fileIds[0]))
  await input.fill('A separate message without images')
  await send.click()
  await page.getByRole('alert').getByText(/could not confirm which screenshots/).waitFor()
  assert.equal((await read()).requests.length, 5, 'An accepted but still reserved screenshot cannot leak into a new message')
  await page.evaluate(() => {
    window.attachAcceptedScreenshot()
    window.annotationsFixture.acceptNext = false
  })
  await submit(6)
  assert.deepEqual((await read()).requests[5].fileIds, [])
  assert.deepEqual(errors, [])
})

test('cloud confirms a lost send or queue receipt from the server snapshot without resubmitting', async t => {
  const { page, open, errors } = await startPreview(t)
  for (const [query, mutation] of [['legacy', 'linksenseCloudSend'], ['running', 'linksenseCloudQueue']]) {
    await open(`server=claude&${query}`)
    await page.evaluate(mutation => {
      const api = window.linksense
      const load = api.linksenseCloudGet
      window.submissions = []
      window.submissionRead = false
      api[mutation] = async input => {
        window.submissions.push(input)
        throw new Error('Network response lost')
      }
      api.linksenseCloudGet = async (...args) => {
        const snapshot = await load(...args)
        if (!window.submissions.length) return snapshot
        window.submissionRead = true
        return { ...snapshot, acceptedSubmissionKeys: window.submissions.map(item => item.idempotencyKey) }
      }
    }, mutation)
    const input = page.getByRole('textbox', { name: 'Message the cloud agent', exact: true })
    const text = `An accepted ${query} prompt`
    await input.fill(text)
    await page.locator('.cloud-send').click()
    await page.waitForFunction(() => window.submissionRead)
    await input.getByText(text, { exact: true }).waitFor({ state: 'detached' })
    assert.equal(await input.getByText(text, { exact: true }).count(), 0)
    assert.equal(await page.evaluate(() => window.submissions.length), 1)
  }
  assert.deepEqual(errors, [])
})

test('a lost queue receipt retains its scoped operation across reload and never retries as a new turn', async t => {
  const { page, open, errors } = await startPreview(t)
  const input = page.getByRole('textbox', { name: 'Message the cloud agent', exact: true })
  const send = page.locator('.cloud-send')
  const failRequests = () => page.evaluate(() => {
    window.submissions = []
    window.linksense.linksenseCloudQueue = async input => {
      window.submissions.push({ mode: 'queue', ...input })
      throw new Error('Receipt lost')
    }
    window.linksense.linksenseCloudSend = async input => {
      window.submissions.push({ mode: 'send', ...input })
      throw new Error('Receipt lost')
    }
  })
  const attempts = () => page.evaluate(() => window.submissions)
  await open('server=claude&running')
  await failRequests()
  await input.fill('Retry only on this account and task')
  await send.click()
  await page.waitForFunction(() => window.submissions.length === 1)
  await send.and(page.locator(':enabled')).waitFor()
  const [first] = await attempts()

  await open('server=claude&legacy')
  await failRequests()
  assert.equal(await input.getByText(first.text, { exact: true }).count(), 0)
  await input.fill(first.text)
  await send.click()
  await page.waitForFunction(() => window.submissions.length === 1)
  const [anotherTask] = await attempts()
  assert.notEqual(anotherTask.conversationId, first.conversationId)
  assert.notEqual(anotherTask.idempotencyKey, first.idempotencyKey)
  await send.and(page.locator(':enabled')).waitFor()

  await open('server=claude&running&other-account')
  await failRequests()
  assert.equal(await input.getByText(first.text, { exact: true }).count(), 0)
  await input.fill(first.text)
  await send.click()
  await page.waitForFunction(() => window.submissions.length === 1)
  const [anotherAccount] = await attempts()
  assert.notEqual(anotherAccount.accountScope, first.accountScope)
  assert.notEqual(anotherAccount.idempotencyKey, first.idempotencyKey)
  await send.and(page.locator(':enabled')).waitFor()

  await open('server=claude&running&settled')
  await failRequests()
  await input.getByText(first.text, { exact: true }).waitFor()
  assert.deepEqual(await attempts(), [], 'Reload does not send without a click')
  await send.click()
  await page.waitForFunction(() => window.submissions.length === 1)
  assert.deepEqual(await attempts(), [first])
  await send.and(page.locator(':enabled')).waitFor()
  await page.getByRole('alert').getByText(/earlier queue attempt is still unconfirmed/).waitFor()

  await open(`server=claude&running&settled&accepted=${first.idempotencyKey}`)
  await send.and(page.locator(':disabled')).waitFor()
  assert.equal(await input.getByText(first.text, { exact: true }).count(), 0)
  assert.deepEqual(errors, [])
})

test('a verified queue rejection permits the next explicit send with the same key once idle', async t => {
  const { page, open, errors } = await startPreview(t)
  const input = page.getByRole('textbox', { name: 'Message the cloud agent', exact: true })
  const send = page.locator('.cloud-send')
  await open('server=claude&running')
  await page.evaluate(() => {
    window.requests = []
    window.linksense.linksenseCloudQueue = async input => {
      window.requests.push(input)
      throw new Error("Error invoking remote method 'linksense:cloud:queue': Error: PENDING_REQUEST_LIMIT_REACHED: The queue is full")
    }
  })
  await input.fill('Reserve the next idle turn')
  await send.click()
  await page.getByRole('alert').getByText(/queue is full/).waitFor()
  const [first] = await page.evaluate(() => window.requests)
  await open('server=claude&running&settled')
  await page.evaluate(() => {
    window.requests = []
    window.linksense.linksenseCloudQueue = async input => window.requests.push({ method: 'queue', input })
    window.linksense.linksenseCloudSend = async input => {
      window.requests.push({ method: 'send', input })
      return { turnId: crypto.randomUUID(), status: 'starting' }
    }
  })
  await input.getByText(first.text, { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.requests), [])
  await send.click()
  await page.waitForFunction(() => window.requests.length === 1)
  assert.deepEqual(await page.evaluate(() => window.requests), [{ method: 'send', input: first }])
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
  await page.getByRole('button', { name: 'View options', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Export Markdown', exact: true }).click()
  await page.waitForFunction(() => window.markdownExport)
  const [markdown] = await page.evaluate(() => window.markdownExport)
  assert.match(markdown, /Older recovered message/)
  assert.match(markdown, /Generated file: `review\.md`/)
  assert.deepEqual(errors, [])
})

test('pasting a URL isolates subsequent typing and respects existing whitespace', async t => {
  const { page, open } = await startPreview(t)
  await open('server=pi')
  const input = page.getByRole('textbox', { name: 'Message the cloud agent', exact: true })
  const paste = text => input.evaluate((element, text) => {
    const data = new DataTransfer()
    data.setData('text/plain', text)
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, text)
  await input.focus()
  const link = 'https://example.test/docs?q=test'
  await paste(link)
  await page.keyboard.type('next')
  assert.equal(await input.textContent(), link + ' next')
  assert.equal(await input.locator('.composer-highlighted-url').textContent(), link)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type(' text')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('ArrowLeft')
  await paste(link)
  assert.equal(await input.textContent(), link + ' text')
  await page.keyboard.press('ControlOrMeta+a')
  await paste('versionhttps://example.test/')
  assert.equal(await input.textContent(), 'versionhttps://example.test/')
  assert.equal(await input.locator('.composer-highlighted-url').count(), 0)
})
