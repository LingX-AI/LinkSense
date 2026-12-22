/*
 * Real LinkSense Cloud acceptance against an already initialized instance.
 * Credentials are read from the environment and never written by this script.
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const { _electron } = require('playwright')

const appRoot = resolve(import.meta.dirname, '..')
const installedExecutable = process.env.LINKSENSE_ACCEPTANCE_EXECUTABLE || null
const origin = process.env.LINKSENSE_ACCEPTANCE_ORIGIN?.replace(/\/$/u, '')
const email = process.env.LINKSENSE_ACCEPTANCE_EMAIL
const password = process.env.LINKSENSE_ACCEPTANCE_PASSWORD
if (!origin || !email || !password) {
  throw new Error(
    'Set LINKSENSE_ACCEPTANCE_ORIGIN, LINKSENSE_ACCEPTANCE_EMAIL and LINKSENSE_ACCEPTANCE_PASSWORD',
  )
}

const dataDir =
  process.env.LINKSENSE_DATA_DIR ??
  (await mkdtemp(join(tmpdir(), 'linksense-desktop-cloud-')))
const screenshotDir =
  process.env.LINKSENSE_ACCEPTANCE_SCREENSHOT_DIR ?? join(dataDir, 'screenshots')
await mkdir(screenshotDir, { recursive: true, mode: 0o700 })

const marker = `desktop-cloud-${Date.now()}`
const attachmentMarker = `desktop-attachment-${Date.now()}`
const attachmentName = `desktop-attachment-${Date.now()}.txt`
const attachmentPath = join(dataDir, attachmentName)
await writeFile(
  attachmentPath,
  `LinkSense desktop attachment acceptance.\nAttachment marker: ${attachmentMarker}\n`,
)
const completionPrompt = `Reply with exactly: ${marker}. Do not use tools or modify files.`
const interruptionPrompt =
  'Write at least 2000 words describing every step of a careful release checklist. Do not use tools or modify files.'
const formPrompt =
  'Before answering, use the request_user_form tool to ask me one short question: which environment should we target, staging or production? Do not answer until I submit the form. Do not use any other tools.'

function childEnvironment() {
  const env = {
    ...process.env,
    LINKSENSE_DATA_DIR: dataDir,
  }
  if (!installedExecutable) {
    env.LINKSENSE_CORE_BIN =
      process.env.LINKSENSE_CORE_BIN ?? join(appRoot, 'core/target/release/linksense-core')
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  delete env.LINKSENSE_AGENT_TRANSPORT
  delete env.LINKSENSE_ACCEPTANCE_PASSWORD
  if (installedExecutable) delete env.LINKSENSE_CORE_BIN
  return env
}

async function jsonRequest(path, init = {}) {
  const response = await fetch(`${origin}/api/v1${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
  })
  const text = await response.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = null
  }
  if (!response.ok) {
    throw new Error(body?.error_code ?? `LinkSense request failed (HTTP ${response.status})`)
  }
  return body
}

async function completeBrowserAuthorization(authorizationUrl, application) {
  const authorization = new URL(authorizationUrl)
  const state = authorization.searchParams.get('state')
  const challenge = authorization.searchParams.get('code_challenge')
  assert.ok(state, 'Desktop authorization URL is missing state')
  assert.ok(challenge, 'Desktop authorization URL is missing the PKCE challenge')
  assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(authorization.searchParams.get('redirect_uri'), 'linksense-desktop://auth/callback')

  const login = await jsonRequest('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  })
  const accessToken = login?.data?.access_token
  assert.ok(accessToken, 'LinkSense login did not return an access token')
  const authorized = await jsonRequest('/auth/desktop/authorize', {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({
      redirect_uri: 'linksense-desktop://auth/callback',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }),
  })
  const code = authorized?.data?.code
  assert.ok(code, 'LinkSense desktop authorization did not return a code')

  const callback = new URL('linksense-desktop://auth/callback')
  callback.searchParams.set('state', state)
  callback.searchParams.set('code', code)
  await application.evaluate(({ app }, url) => {
    app.emit('open-url', { preventDefault() {} }, url)
  }, callback.href)
}

async function launch() {
  const application = await _electron.launch({
    executablePath: installedExecutable ?? require('electron'),
    args: installedExecutable ? [] : [appRoot],
    ...(installedExecutable ? {} : { cwd: appRoot }),
    env: childEnvironment(),
  })
  const page = await application.firstWindow()
  page.setDefaultTimeout(30_000)
  await application.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900)
  })
  await page.locator('.task-welcome').waitFor()
  if (await page.evaluate(() => document.documentElement.lang !== 'en-US')) {
    await page.evaluate(() => localStorage.setItem('linksense.language', 'en-US'))
    await page.reload()
    await page.locator('.task-welcome').waitFor()
  }
  return { application, page }
}

async function connectDesktop(application, page) {
  await application.evaluate(({ shell }) => {
    globalThis.__linksenseOpenedUrls = []
    shell.openExternal = async url => {
      globalThis.__linksenseOpenedUrls.push(String(url))
    }
  })
  await page.getByRole('button', { name: 'Open settings', exact: true }).click()
  const serverInput = page.getByRole('textbox', { name: 'LinkSense server URL' })
  await serverInput.fill(origin)
  await page.getByRole('button', { name: 'Check instance', exact: true }).click()
  await page.getByText('Minimum desktop', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()

  let authorizationUrl = null
  const deadline = Date.now() + 10_000
  while (!authorizationUrl && Date.now() < deadline) {
    const urls = await application.evaluate(() => globalThis.__linksenseOpenedUrls ?? [])
    authorizationUrl = urls.find(value => value.startsWith(`${origin}/desktop/authorize?`)) ?? null
    if (!authorizationUrl) await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(authorizationUrl, 'Electron did not request browser authorization')
  await completeBrowserAuthorization(authorizationUrl, application)

  // The first relay login restarts the Core and replaces the renderer. Let the
  // resulting home or connected settings view settle before reading the account.
  const home = page.locator('.task-welcome')
  const signedOutAction = page.getByRole('button', { name: 'Sign out', exact: true })
  await home.or(signedOutAction).first().waitFor()
  if (await home.isVisible()) await page.getByRole('button', { name: 'Open settings', exact: true }).click()
  await page.getByText(email, { exact: true }).first().waitFor()
  await page.getByRole('button', { name: 'Sign out', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Check instance', exact: true }).click()
  await page.getByText('Minimum desktop', { exact: true }).waitFor()
  const available = page
    .locator('.linksense-instance')
    .filter({ hasText: 'Cloud tasks' })
    .getByText('Available', { exact: true })
  await available.waitFor()
  await page.screenshot({ path: join(screenshotDir, '01-connected.png') })
}

async function openCloud(page) {
  const back = page.getByRole('button', { name: 'Back to app', exact: true })
  if (await back.isVisible().catch(() => false)) await back.click()
  if (!await page.getByRole('textbox', { name: 'Message the cloud agent' }).isVisible()) {
    await page.locator('.task-location-picker > button:visible').click()
    await page.getByRole('menuitemradio', { name: /^Cloud/ }).click()
  }
  await page.getByRole('textbox', { name: 'Message the cloud agent' }).waitFor()
}

async function sendAndWait(page, prompt, expected) {
  await page.locator('.new-task-button').first().click()
  const composer = page.getByRole('textbox', { name: 'Message the cloud agent' })
  await composer.fill(prompt)
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  const assistant = page.locator('.cloud-app .msg-assistant.status-done').last()
  await assistant.waitFor({ timeout: 180_000 })
  await assistant.getByText(expected, { exact: true }).waitFor()
  return assistant.innerText()
}

async function cloudConversationIds(page) {
  return page.evaluate(async () => {
    const cloudPage = await window.linksense.linksenseCloudList({ limit: 100 })
    return cloudPage.items.map(item => item.id)
  })
}

async function waitForRunningTurn(page, previousIds) {
  const existing = new Set(previousIds)
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const running = await page.evaluate(async () => {
      const cloudPage = await window.linksense.linksenseCloudList({ limit: 10 })
      for (const item of cloudPage.items) {
        if (item.last_turn_status !== 'running') continue
        const detail = await window.linksense.linksenseCloudGet(item.id)
        const turn = [...detail.turns].reverse().find(candidate => candidate.status === 'running')
        if (turn) return { conversationId: item.id, turnId: turn.id }
      }
      return null
    })
    if (running && !existing.has(running.conversationId)) return running
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error('No running cloud turn became observable')
}

async function waitForTurnStatus(page, { conversationId, turnId }, expected) {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const status = await page.evaluate(
      async ({ conversationId, turnId }) => {
        const detail = await window.linksense.linksenseCloudGet(conversationId)
        return detail.turns.find(turn => turn.id === turnId)?.status ?? null
      },
      { conversationId, turnId },
    )
    if (status === expected) return
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(`Cloud turn did not reach ${expected}`)
}

let current = await launch()
const result = {
  dataDir,
  marker,
  checks: {},
  errors: [],
}
try {
  await connectDesktop(current.application, current.page)
  await openCloud(current.page)
  const firstReply = await sendAndWait(current.page, completionPrompt, marker)
  result.checks.firstReply = firstReply
  result.checks.firstConversation = await current.page.evaluate(async () => {
    const page = await window.linksense.linksenseCloudList({ limit: 30 })
    return page.items.find(item => item.execution_status === 'completed') ?? page.items[0] ?? null
  })
  assert.ok(result.checks.firstConversation, 'Cloud task list did not contain the completed task')
  result.checks.firstDetail = await current.page.evaluate(
    id => window.linksense.linksenseCloudGet(id),
    result.checks.firstConversation.id,
  )
  assert.ok(
    result.checks.firstDetail.messages.some(message =>
      String(message.content_text ?? '').includes(marker),
    ),
    'Cloud detail did not persist the completed response',
  )
  await current.page.screenshot({ path: join(screenshotDir, '02-completed-task.png') })

  await current.page.locator('.new-task-button').first().click()
  const fileInput = current.page.locator('.cloud-file-input')
  await fileInput.setInputFiles(attachmentPath)
  await current.page
    .locator('.cloud-composer-attachment')
    .filter({ hasText: attachmentName })
    .waitFor()
  const attachmentComposer = current.page.getByRole('textbox', {
    name: 'Message the cloud agent',
  })
  await attachmentComposer.fill(
    `Read the attached text file and reply with exactly the marker after "Attachment marker:". Do not modify any files.`,
  )
  await current.page.getByRole('button', { name: 'Send message', exact: true }).click()
  const attachmentAssistant = current.page
    .locator('.cloud-app .msg-assistant.status-done')
    .last()
  await attachmentAssistant.waitFor({ timeout: 180_000 })
  await current.page.waitForFunction(
    markerValue => document.body.innerText.includes(markerValue),
    attachmentMarker,
    { timeout: 180_000 },
  )
  const attachmentDetail = await current.page.evaluate(async () => {
    const page = await window.linksense.linksenseCloudList({ limit: 10 })
    const conversation = page.items[0]
    return conversation
      ? window.linksense.linksenseCloudGet(conversation.id)
      : null
  })
  const persistedAttachment = attachmentDetail?.files.find(
    file => file.kind === 'attachment' && file.filename === attachmentName,
  )
  assert.ok(persistedAttachment, 'Cloud attachment was not persisted')
  await current.page
    .locator('.cloud-file-chip')
    .filter({ hasText: attachmentName })
    .click()
  const attachmentPanel = current.page.locator('.cloud-file-panel')
  await attachmentPanel.waitFor({ timeout: 60_000 })
  await current.page.waitForFunction(
    markerValue => {
      const panel = document.querySelector('.cloud-file-panel')
      return panel?.textContent?.includes(markerValue) ?? false
    },
    attachmentMarker,
    { timeout: 60_000 },
  )
  await current.page.screenshot({ path: join(screenshotDir, '02b-attachment-preview.png') })
  await attachmentPanel.getByRole('button', { name: 'Close file preview' }).click()
  result.checks.attachmentConversationId = attachmentDetail?.conversation.id ?? null
  result.checks.attachmentFile = persistedAttachment

  const artifactMarker = `desktop-artifact-${Date.now()}`
  const artifactName = `desktop-artifact-${Date.now()}.md`
  await current.page.locator('.new-task-button').first().click()
  const artifactComposer = current.page.getByRole('textbox', {
    name: 'Message the cloud agent',
  })
  await artifactComposer.fill(
    [
      `Create a Markdown file at artifacts/${artifactName}.`,
      `Its complete content must be "# LinkSense Desktop Artifact\\n\\n${artifactMarker}\\n".`,
      `Then call the register_artifact tool with workspace_relative_path "artifacts/${artifactName}", display_name "${artifactName}", and mime_type "text/markdown".`,
      `After registration succeeds, reply with exactly ${artifactMarker}. Do not modify any other files.`,
    ].join(' '),
  )
  await current.page.getByRole('button', { name: 'Send message', exact: true }).click()
  const artifactAssistant = current.page
    .locator('.cloud-app .msg-assistant.status-done')
    .last()
  await artifactAssistant.waitFor({ timeout: 240_000 })
  const artifactDetail = await current.page.evaluate(async () => {
    const page = await window.linksense.linksenseCloudList({ limit: 10 })
    const conversation = page.items[0]
    return conversation
      ? window.linksense.linksenseCloudGet(conversation.id)
      : null
  })
  const persistedArtifact = artifactDetail?.files.find(
    file => file.kind === 'artifact' && file.filename === artifactName,
  )
  assert.ok(persistedArtifact, 'Cloud artifact was not registered')
  await current.page
    .locator('.cloud-app .artifact-chip')
    .filter({ hasText: artifactName })
    .click()
  const artifactPanel = current.page.locator('.cloud-file-panel')
  await artifactPanel.waitFor({ timeout: 60_000 })
  assert.ok(await artifactComposer.evaluate(textarea => {
    const composer = textarea.closest('.cloud-composer-area').getBoundingClientRect()
    const workspace = textarea.closest('.cloud-workspace').getBoundingClientRect()
    return Math.abs(composer.bottom - workspace.bottom) < 1
  }), 'The cloud composer must stay at the bottom of the split workspace')
  await current.page.waitForFunction(
    markerValue => {
      const panel = document.querySelector('.cloud-file-panel')
      return panel?.textContent?.includes(markerValue) ?? false
    },
    artifactMarker,
    { timeout: 60_000 },
  )
  await current.page.screenshot({ path: join(screenshotDir, '02c-artifact-preview.png') })
  await artifactPanel.getByRole('button', { name: 'Close file preview' }).click()
  result.checks.artifactConversationId = artifactDetail?.conversation.id ?? null
  result.checks.artifactFile = persistedArtifact

  await current.application.close()
  current = await launch()
  const restored = await current.page.evaluate(() => window.linksense.linksenseStatus())
  assert.equal(restored.signedIn, true, 'Desktop session was not restored after relaunch')
  await openCloud(current.page)
  const restoredDetail = await current.page.evaluate(
    id => window.linksense.linksenseCloudGet(id),
    result.checks.firstConversation.id,
  )
  assert.ok(
    restoredDetail.messages.some(message =>
      String(message.content_text ?? '').includes(marker),
    ),
    'Cloud history was not restored after relaunch',
  )
  result.checks.restarted = true
  await current.page.screenshot({ path: join(screenshotDir, '03-restarted.png') })

  const interruptionBaseline = await cloudConversationIds(current.page)
  await current.page.locator('.new-task-button').first().click()
  const composer = current.page.getByRole('textbox', { name: 'Message the cloud agent' })
  await composer.fill(interruptionPrompt)
  await current.page.getByRole('button', { name: 'Send message', exact: true }).click()
  const running = await waitForRunningTurn(current.page, interruptionBaseline)
  await current.page.waitForTimeout(1_500)
  const stop = current.page.getByRole('button', { name: 'Stop cloud task', exact: true })
  await stop.waitFor()
  await stop.click()
  await current.page.waitForFunction(
    () => !document.querySelector('.cloud-app .cloud-stop'),
    undefined,
    { timeout: 60_000 },
  )
  await waitForTurnStatus(current.page, running, 'interrupted')

  const interrupted = await current.page.evaluate(
    async ({ conversationId, turnId }) => {
      const detail = await window.linksense.linksenseCloudGet(conversationId)
      return {
        detail,
        turn: detail.turns.find(turn => turn.id === turnId) ?? null,
      }
    },
    running,
  )
  assert.ok(
    interrupted.turn?.status === 'interrupted',
    `Cloud detail did not interrupt the expected turn (${interrupted.turn?.status ?? 'missing'})`,
  )
  result.checks.interruptedConversationId = running.conversationId
  result.checks.interruptedTurn = interrupted.turn
  await current.page.screenshot({ path: join(screenshotDir, '04-interrupted.png') })

  const formBaseline = await cloudConversationIds(current.page)
  await current.page.locator('.new-task-button').first().click()
  const formComposer = current.page.getByRole('textbox', { name: 'Message the cloud agent' })
  await formComposer.fill(formPrompt)
  await current.page.getByRole('button', { name: 'Send message', exact: true }).click()
  const formConversation = await waitForRunningTurn(current.page, formBaseline)
  const formCard = current.page
    .locator('.cloud-attention-card')
    .filter({ hasText: 'Input required' })
    .last()
  await formCard.waitFor({ timeout: 180_000 })
  const environmentSelect = formCard.locator('select').first()
  const environmentRadio = formCard.getByRole('radio', { name: /staging/iu })
  if (await environmentRadio.count()) {
    await environmentRadio.first().check()
  } else if (await environmentSelect.count()) {
    const optionLabel = (await environmentSelect.locator('option').allTextContents()).find(
      label => /staging/iu.test(label),
    )
    assert.ok(optionLabel, 'Cloud form did not offer a staging option')
    await environmentSelect.selectOption({ label: optionLabel })
  } else {
    const answer = formCard.locator('textarea, input[type="text"]').first()
    await answer.fill('staging')
  }
  await formCard.getByRole('button', { name: 'Submit', exact: true }).click()
  await formCard.waitFor({ state: 'detached', timeout: 60_000 })
  await current.page
    .locator('.cloud-app .msg-assistant.status-done')
    .last()
    .waitFor({ timeout: 180_000 })
  const formDetail = await current.page.evaluate(
    id => window.linksense.linksenseCloudGet(id),
    formConversation.conversationId,
  )
  const resolvedRequest = formDetail.userInputRequests.find(
    request => request.id === formDetail.userInputRequests.at(-1)?.id,
  )
  assert.equal(resolvedRequest?.status, 'answered')
  assert.ok(resolvedRequest.resolved_at, 'Cloud form response was not persisted')
  assert.equal(
    formDetail.turns.find(turn => turn.id === formConversation.turnId)?.status,
    'completed',
  )
  result.checks.formConversationId = formConversation.conversationId
  result.checks.formRequest = resolvedRequest
  await current.page.screenshot({ path: join(screenshotDir, '05-form-resolved.png') })

  const login = await jsonRequest('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  })
  const authorization = { authorization: `Bearer ${login.data.access_token}` }
  const planConversation = (
    await jsonRequest('/conversations', {
      method: 'POST',
      headers: authorization,
      body: JSON.stringify({ collaboration_mode: 'plan' }),
    })
  ).data
  await jsonRequest(`/conversations/${planConversation.id}/turns`, {
    method: 'POST',
    headers: authorization,
    body: JSON.stringify({
      input_text:
        'Create a concise implementation plan for adding a release checklist document to a small project. Do not implement it. Return exactly one complete plan for approval.',
      priority_capability_ids: [],
      knowledge_base_ids: [],
      collaboration_mode: 'plan',
      idempotency_key: `plan-${crypto.randomUUID()}`,
    }),
  })
  let planReview = null
  const reviewDeadline = Date.now() + 180_000
  while (!planReview && Date.now() < reviewDeadline) {
    const detail = (
      await jsonRequest(`/conversations/${planConversation.id}`, {
        headers: authorization,
      })
    ).data
    planReview = detail.plan_reviews.find(review => review.status === 'pending') ?? null
    if (!planReview) await new Promise(resolve => setTimeout(resolve, 500))
  }
  assert.ok(planReview, 'Cloud plan review did not become pending')

  await current.page.reload()
  await current.page.getByRole('textbox', { name: 'How can I help you today?', exact: true }).waitFor()
  await openCloud(current.page)
  await current.page.locator('.recent-tasks [data-location=cloud]').first().click()
  const planCard = current.page.locator('.cloud-plan-review')
  await planCard.waitFor({ timeout: 60_000 })
  await planCard.getByRole('button', { name: 'Skip', exact: true }).click()
  await planCard.waitFor({ state: 'detached', timeout: 60_000 })

  let resolvedPlan = null
  const resolveDeadline = Date.now() + 30_000
  while (!resolvedPlan && Date.now() < resolveDeadline) {
    const detail = (
      await jsonRequest(`/conversations/${planConversation.id}`, {
        headers: authorization,
      })
    ).data
    const review = detail.plan_reviews.find(candidate => candidate.id === planReview.id)
    if (review?.status === 'resolved') resolvedPlan = review
    else await new Promise(resolve => setTimeout(resolve, 250))
  }
  assert.equal(resolvedPlan?.decision, 'skip')
  result.checks.planConversationId = planConversation.id
  result.checks.planReview = resolvedPlan
  await current.page.screenshot({ path: join(screenshotDir, '06-plan-resolved.png') })
} catch (error) {
  result.errors.push(error instanceof Error ? error.stack ?? error.message : String(error))
  if (current?.page) {
    await current.page
      .screenshot({ path: join(screenshotDir, 'failure.png') })
      .catch(() => undefined)
  }
  process.exitCode = 1
} finally {
  await writeFile(join(dataDir, 'cloud-acceptance-result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify({ passed: !result.errors.length, checks: Object.keys(result.checks) }))
  await current?.application.close().catch(() => undefined)
}
