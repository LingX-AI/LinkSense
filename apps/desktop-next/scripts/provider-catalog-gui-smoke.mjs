// Run against the Electron build and a disposable OpenAI-compatible catalog.
// No model invocation, credentials or external service is required.
/* global window, document, localStorage */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtureCodex } from './fixture-codex.mjs'
import { _electron } from 'playwright'

const root = join(import.meta.dirname, '..')
const require = createRequire(import.meta.url)
const executablePath = process.argv[2] || require('electron')
const directory = await mkdtemp(join(tmpdir(), 'linksense-catalog-'))
const env = { ...process.env, LINKSENSE_DATA_DIR: directory, XDG_CONFIG_HOME: directory,
  HOME: directory, USERPROFILE: directory, CODEX_HOME: join(directory, 'codex'), CLAUDE_CONFIG_DIR: join(directory, 'claude'),
  LINKSENSE_CODEX_BIN: fixtureCodex }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
delete env.LINKSENSE_CORE_BIN

const requests = []
let settleSlow
const lateReply = new Promise(resolve => { settleSlow = resolve })
const catalog = [
  { id: 'vision', display_name: 'Vista', context_length: 128000, architecture: { input_modalities: ['text', 'image'] }, top_provider: { max_completion_tokens: 8192 } },
  { id: 'text', name: 'Writer', supports_image_input: false, max_model_len: 32768 },
  { id: 'private', name: 'Research' },
  ...Array.from({ length: 997 }, (_, index) => ({ id: 'group/model-' + index })),
]
let gateway = 'ready'
const server = createServer((request, response) => {
  requests.push([request.method, request.url])
  if (request.url === '/api/hello') {
    return response.end(JSON.stringify({ name: gateway === 'offline' ? 'other' : 'magpie' }))
  }
  if (request.url === '/blocked/models') return response.writeHead(401, { 'content-type': 'application/json' })
    .end(JSON.stringify({ error: { message: 'Workspace access is disabled' } }))
  if (request.url === '/manual/models') return response.writeHead(404).end()
  const send = data => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data }))
  if (request.url === '/v1/models' && request.headers.authorization === 'Bearer magpie-linksense')
    return send([{ id: gateway === 'missing' ? 'other' : 'account/chat', name: 'Local model', reasoning_levels: ['low', 'high'] }])
  if (request.url === '/slow/models') return setTimeout(() => {
    send([{ id: 'late' }])
    settleSlow()
  }, 1600)
  send(catalog)
})
let app
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  await mkdir(join(directory, 'magpie'))
  await writeFile(join(directory, 'magpie/settings.json'), JSON.stringify({ port: server.address().port }))
  app = await _electron.launch({ executablePath, args: process.argv[2] ? [] : [root], env })
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory)
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.name))
  page.setDefaultTimeout(15000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(889, 664))
  await page.locator('.task-welcome').waitFor()
  await page.evaluate(() => localStorage.setItem('linksense.language', 'zh-CN'))
  await page.reload()
  const draft = page.locator('.composer-area .composer-command-input [role="textbox"]')
  await draft.fill('Keep this unsent draft')
  const trigger = page.locator('.pill-model')
  await page.locator('.composer-hint').filter({ hasText: '请添加或选择模型提供商' }).waitFor()
  assert.ok(await page.locator('.composer-area .send').isDisabled())
  const openSettings = async () => {
    await page.locator('.sidebar-settings-trigger').click()
    await page.locator('.settings-category-list button').nth(1).click()
    await page.locator('.model-provider-add .provider-custom').waitFor()
  }
  await openSettings()
  const add = page.locator('.model-provider-add .provider-custom')
  await add.click()
  const name = page.locator('input[name=providerName]')
  assert.ok(await name.evaluate(el => el === document.activeElement))
  const url = page.locator('input[name=providerUrl]')
  const key = page.locator('#provider-key')
  const reveal = page.locator('button[aria-controls="provider-key"]')
  assert.equal(await key.getAttribute('type'), 'password')
  assert.equal(await reveal.count(), 1, 'API key visibility control')
  assert.equal(await reveal.getAttribute('aria-label'), '显示 API Key')
  await key.fill('preview-only')
  await key.evaluate(input => input.setSelectionRange(3, 8))
  await reveal.click()
  assert.equal(await key.getAttribute('type'), 'text')
  assert.equal(await reveal.getAttribute('aria-label'), '隐藏 API Key')
  assert.equal(await reveal.getAttribute('aria-pressed'), 'true')
  assert.ok(await key.evaluate(input => document.activeElement === input))
  assert.deepEqual(await key.evaluate(async input => {
    await new Promise(requestAnimationFrame)
    return [input.selectionStart, input.selectionEnd]
  }), [3, 8])
  await key.press('Tab')
  await page.keyboard.press('Space')
  assert.equal(await key.getAttribute('type'), 'password')
  assert.equal(await key.inputValue(), 'preview-only')
  await reveal.press('Enter')
  assert.equal(await key.getAttribute('type'), 'text')
  await name.focus()
  assert.equal(await key.getAttribute('type'), 'password')
  await key.clear()
  const submit = page.locator('.model-provider-form button[type=submit]')
  const manual = page.locator('#provider-model')
  const setUrl = async path => {
    await url.fill(origin + path)
    await key.focus()
  }
  await name.fill('Data Lab')
  await setUrl('/blocked')
  await page.locator('.provider-discovery .settings-inline-error').filter({ hasText: 'Workspace access is disabled' }).waitFor()
  assert.equal(await manual.count(), 0)
  const slowRequest = once(server, 'request', { signal: AbortSignal.timeout(5000) })
  await setUrl('/slow')
  await slowRequest
  assert.equal(requests.at(-1)?.[1], '/slow/models')
  await setUrl('/v1')
  const rows = page.locator('.catalog-entry')
  const row = label => rows.filter({ hasText: label })
  await row('Vista').waitFor()
  assert.ok(await row('Vista').evaluate(el =>
    el.getBoundingClientRect().bottom <= document.querySelector('.model-provider-form .settings-form-actions').getBoundingClientRect().top
  ), 'first model is visible above the actions on discovery')
  assert.ok(await page.locator('#settings-model-probe-help').evaluate(el => {
    const { left, width, bottom } = el.getBoundingClientRect()
    return bottom <= innerHeight && document.elementFromPoint(left + width / 2, bottom - 1) === el
  }), 'the test cost notice remains visible beside the model actions')
  assert.equal(await rows.count(), 20)
  assert.equal(await manual.count(), 0)
  await row('Vista').locator('.catalog-select').click()
  await row('Vista').locator('.catalog-details-toggle').click()
  assert.equal(await row('Vista').locator('.catalog-fields input, .catalog-fields select').count(), 0)
  await row('Writer').locator('.catalog-select').click()
  await row('Writer').locator('.catalog-default').click()
  await row('Writer').locator('.catalog-details-toggle').click()
  assert.equal(await row('Writer').locator('select').count(), 0)
  const output = row('Writer').locator('[name=maxOutputTokens]')
  await output.fill('-5')
  assert.ok(await submit.isDisabled())
  await output.fill('4096')
  const search = page.locator('.catalog-search input')
  await search.fill('private')
  assert.equal(await rows.count(), 1)
  await row('Research').locator('.catalog-select').click()
  await row('Research').locator('.catalog-details-toggle').click()
  const fields = row('Research').locator('.catalog-fields')
  const fieldPosition = () => fields.evaluate(el => el.getBoundingClientRect().top)
  const beforeEdit = await fieldPosition()
  assert.ok(await fields.evaluate(el =>
    el.getBoundingClientRect().bottom <= document.querySelector('.model-provider-form .settings-form-actions').getBoundingClientRect().top
  ), 'expanded metadata stays clear of the sticky footer after filtering')
  await row('Research').locator('[name=contextWindow]').fill('52000')
  await row('Research').locator('.catalog-field [role="combobox"]').click()
  await page.getByRole('option', { name: '支持', exact: true }).click()
  assert.equal(await fieldPosition(), beforeEdit, 'editing metadata keeps the current row in place')
  await search.fill('')
  await row('Research').scrollIntoViewIfNeeded()
  await lateReply
  assert.equal(await row('late').count(), 0)
  assert.equal(await rows.count(), 20)
  assert.equal(await page.locator('.catalog-select[aria-checked="true"]').count(), 3)
  assert.ok(await page.locator('.model-provider-form').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  assert.equal(requests.filter(([, path]) => path.endsWith('/models')).length, 3)
  await submit.click()
  await add.waitFor()
  const saved = await page.evaluate(() => window.linksense.modelProviders())
  const provider = saved.providers[0]
  assert.equal(provider.defaultModel, 'text')
  assert.deepEqual(provider.models, [
    { id: 'vision', name: 'Vista', contextWindow: 128000, supportsImageInput: true, maxOutputTokens: 8192 },
    { id: 'text', name: 'Writer', supportsImageInput: false, contextWindow: 32768, maxOutputTokens: 4096 },
    { id: 'private', name: 'Research', contextWindow: 52000, supportsImageInput: true },
  ])
  await page.locator('.sidebar-back-to-app').click()
  await trigger.filter({ hasText: 'Writer' }).waitFor()
  assert.equal(await draft.innerText(), 'Keep this unsent draft')
  await draft.evaluate(input => {
    const clipboardData = new DataTransfer()
    const pixels = document.createElement('canvas')
    pixels.width = pixels.height = 1
    const image = Uint8Array.from(atob(pixels.toDataURL().split(',')[1]), character => character.charCodeAt(0))
    clipboardData.items.add(new File([image], 'example.png', { type: 'image/png' }))
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  const imageWarning = page.locator('.image-input-warning')
  await imageWarning.waitFor()
  assert.ok(await page.locator('.composer-area .send').isDisabled())
  await trigger.click()
  const choices = page.locator('.mp-model-list button')
  await choices.first().waitFor()
  assert.equal(await choices.count(), 3)
  assert.equal(await choices.filter({ hasText: 'Agent 自带模型' }).count(), 0)
  assert.match(await choices.filter({ hasText: 'Writer' }).textContent(), /32\.8K|3\.3万/)
  await choices.filter({ hasText: 'Vista' }).click()
  await trigger.filter({ hasText: 'Vista' }).waitFor()
  await imageWarning.waitFor({ state: 'hidden' })
  await page.locator('.composer-area .send:enabled').waitFor()
  assert.equal(await page.locator('.attachments img').count(), 1)
  assert.equal(await draft.innerText(), 'Keep this unsent draft')
  await openSettings()
  await page.locator('.settings-provider-entry .settings-action').first().click()
  await row('Research').waitFor()
  assert.equal(await key.getAttribute('type'), 'password')
  await reveal.click()
  assert.equal(await key.getAttribute('type'), 'text')
  assert.equal(await key.inputValue(), '')
  await page.locator('.provider-discovery[aria-busy=false] .catalog-search').waitFor()
  assert.equal(await page.locator('.catalog-select[aria-checked="true"]').count(), 3)
  await page.locator('.model-provider-form .settings-quiet').click()
  await add.click()
  assert.equal(await key.getAttribute('type'), 'password')
  await setUrl('/manual')
  await manual.fill('custom-one, custom-two')
  await manual.press('Enter')
  await submit.click()
  await add.waitFor()
  const manualProvider = await page.evaluate(async () => (await window.linksense.modelProviders()).providers[1])
  assert.deepEqual(manualProvider.models.map(model => model.id), ['custom-one', 'custom-two'])
  assert.equal(manualProvider.defaultModel, 'custom-one')
  assert.equal(manualProvider.name, new URL(origin).host)
  assert.ok(requests.every(([method, path]) => method === 'GET' && (path === '/api/hello' || path.endsWith('/models'))))
  await page.getByRole('button', { name: 'DeepSeek API', exact: true }).click()
  assert.equal(await url.inputValue(), 'https://api.deepseek.com')
  assert.ok(await key.evaluate(el => el === document.activeElement))
  await page.locator('.model-provider-form .settings-quiet').click()
  await page.getByRole('button', { name: '本机 Magpie', exact: true }).click()
  await row('Local model').locator('.catalog-select').click()
  assert.equal(await key.count(), 0)
  await submit.click()
  await add.waitFor()
  const local = await page.evaluate(async () => (await window.linksense.modelProviders()).providers.find(p => p.source === 'magpie'))
  assert.equal(local.apiKeyConfigured, false)
  gateway = 'missing'
  await page.locator('#settings-model-provider').click()
  await page.getByRole('option', { name: local.name, exact: true }).click()
  const back = page.locator('.sidebar-back-to-app')
  await back.click()
  // A draft explicitly using Vista keeps its source when the global default changes.
  await trigger.filter({ hasText: 'Vista' }).waitFor()
  assert.equal(await draft.innerText(), 'Keep this unsent draft')
  await trigger.click()
  await choices.filter({ hasText: 'Local model' }).click()
  const alert = page.locator('.composer-hint[role=alert]')
  await alert.filter({ hasText: '未提供默认模型' }).waitFor()
  assert.ok(await page.locator('.composer-area .send').isDisabled())
  await alert.getByRole('button', { name: '管理模型', exact: true }).click()
  await page.locator('#settings-panel-models').waitFor()
  gateway = 'offline'
  await back.click()
  await alert.filter({ hasText: '未连接到本机 Magpie' }).waitFor()
  gateway = 'ready'
  await alert.getByRole('button', { name: '重新连接', exact: true }).click()
  await trigger.filter({ hasText: 'Local model' }).waitFor()
  await trigger.click()
  await page.locator('.mp-effort-trigger').hover()
  const effort = page.getByRole('menu', { name: '推理强度', exact: true })
  await effort.getByRole('menuitemradio', { name: /^高/ }).click()
  await trigger.locator('.mp-level').filter({ hasText: '高' }).waitFor({ state: 'attached' })
  await page.keyboard.press('Escape')
  assert.equal(await draft.innerText(), 'Keep this unsent draft')
  assert.equal(await page.locator('.attachments img').count(), 1)
  assert.ok(requests.every(([method]) => method === 'GET'))
  assert.deepEqual(errors, [])
  console.log('Catalog discovery, metadata, selection, prepared draft and manual entry passed')
} finally {
  await app?.close()
  server.closeAllConnections()
  server.close()
  await rm(directory, { recursive: true, force: true })
}
