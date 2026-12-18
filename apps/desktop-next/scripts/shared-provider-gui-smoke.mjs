// Run the installed local agent runtimes against an isolated, multi-protocol fixture.
/* global window, localStorage */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron } from 'playwright'
import { closeSmokeApp } from './close-smoke-app.mjs'
import { fixtureCodex } from './fixture-codex.mjs'
import { sseResponse } from '../test/responsesFixture.ts'

const require = createRequire(import.meta.url)
const directory = await mkdtemp(join(tmpdir(), 'linksense-shared-provider-gui-'))
const claude = process.env.LINKSENSE_CLAUDE_BIN || join(homedir(), '.local', 'bin', 'claude')
const pi = process.env.LINKSENSE_PI_BIN || join(homedir(), '.local', 'bin', 'pi')
const dsh = process.env.LINKSENSE_DSH_BIN
assert.ok(existsSync(claude) && existsSync(pi), 'Claude Code and Pi fixture binaries are required')
const agents = ['codex', 'claude', 'pi', ...(dsh && existsSync(dsh) ? ['dsh'] : [])]
const modelId = 'deepseek-flash'
const protocol = process.env.LINKSENSE_FIXTURE_PROTOCOL || 'chat-completions'
const expectedRoute = { responses: 'responses', 'chat-completions': 'chat', 'anthropic-messages': 'messages' }[protocol]
assert.ok(expectedRoute)
const calls = new Map()
const pages = new Set()
const readResults = new Set()
const handoffs = new Set()
const key = 'fixture-gateway-b'
let origin
let currentAgent
let currentFile

function events(rows) {
  return rows.map(([name, value]) => `event: ${name}\ndata: ${JSON.stringify({ type: name, ...value })}\n\n`).join('')
}
function anthropicReply(text, toolName, toolInput) {
  const usage = { input_tokens: 20, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
  return events([
    ['message_start', { message: { id: 'msg_fixture', type: 'message', role: 'assistant', model: modelId,
      content: [], stop_reason: null, stop_sequence: null, usage } }],
    ['content_block_start', { index: 0, content_block: toolName
      ? { type: 'tool_use', id: 'toolu_shared_fixture', name: toolName, input: {} } : { type: 'text', text: '' } }],
    ['content_block_delta', { index: 0, delta: toolName
      ? { type: 'input_json_delta', partial_json: JSON.stringify(toolInput) } : { type: 'text_delta', text } }],
    ['content_block_stop', { index: 0 }],
    ['message_delta', { delta: { stop_reason: toolName ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }],
    ['message_stop', {}],
  ])
}
function chatReply(text, toolName, toolInput) {
  const chunk = (delta, finish_reason = null) => 'data: ' + JSON.stringify({
    id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1, model: modelId,
    choices: [{ index: 0, delta, finish_reason }],
  }) + '\n\n'
  return chunk({ role: 'assistant' }) +
    (toolName ? chunk({ tool_calls: [{ index: 0, id: 'call_fixture', type: 'function',
      function: { name: toolName, arguments: JSON.stringify(toolInput) } }] }) : chunk({ content: text })) +
    chunk({}, toolName ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n'
}
function responsesToolReply(toolName, toolInput, namespace) {
  const item = {
    type: 'function_call', id: 'item-shared-fixture', call_id: 'call_shared_fixture',
    status: 'completed', namespace, name: toolName, arguments: JSON.stringify(toolInput),
  }
  return events([
    ['response.created', { response: { id: 'resp-shared-fixture', status: 'in_progress' } }],
    ['response.output_item.added', { output_index: 0, item }],
    ['response.output_item.done', { output_index: 0, item }],
    ['response.completed', { response: {
      id: 'resp-shared-fixture', status: 'completed', output: [item],
      usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 },
    } }],
  ])
}
const server = createServer(async (request, response) => {
  const url = new URL(request.url, origin)
  if (url.pathname === '/page') {
    pages.add(url.searchParams.get('agent'))
    return response.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Shared model fixture</title><p>Tool result</p>')
  }
  if (url.pathname.endsWith('/models')) {
    return response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      data: [{ id: modelId, name: 'Shared fixture' }],
    }))
  }
  if (url.pathname.endsWith('/count_tokens')) {
    request.resume()
    return response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"input_tokens":20}')
  }
  if (request.method !== 'POST') return response.writeHead(404).end()
  let body = ''
  for await (const chunk of request) body += chunk
  const input = JSON.parse(body)
  const route = url.pathname.endsWith('/responses') ? 'responses'
    : url.pathname.endsWith('/messages') ? 'messages' : url.pathname.endsWith('/chat/completions') ? 'chat' : null
  if (!route) return response.writeHead(404).end()
  const match = body.match(/shared-provider-fixture-(codex|claude|pi|dsh)/u)
  const expected = match?.[1] ?? currentAgent
  // Ignore SDK auxiliary title/context requests, but never count a request to the wrong provider.
  const main = !!match
  const target = origin + '/page?agent=' + expected
  const tools = input.tools?.flatMap(item => item.type === 'namespace'
    ? item.tools.map(tool => ({ ...tool, namespace: item.name })) : [item]).map(item => ({
    namespace: item.namespace,
    name: item.name ?? item.function?.name,
    schema: item.input_schema ?? item.parameters ?? item.function?.parameters,
  })) ?? []
  const browserTool = expected === 'claude' ? undefined
    : tools.find(tool => typeof tool.name === 'string' && tool.name.endsWith('browser_navigate'))
  const readTool = tools.find(tool => /^(?:read|read_file|file_read)$/i.test(tool.name ?? ''))
  const execTool = tools.find(tool => /^(?:exec_command|bash|shell)$/i.test(tool.name ?? ''))
  const tool = browserTool || readTool || execTool
  const toolName = tool?.name
  const readProperty = readTool?.schema?.properties?.file_path ? 'file_path' : 'path'
  const execProperty = execTool?.schema?.properties?.cmd ? 'cmd'
    : execTool?.schema?.properties?.command ? 'command' : 'cmd'
  const toolInput = browserTool ? { url: target }
    : readTool ? { [readProperty]: currentFile }
      : { [execProperty]: 'printf shared-provider-tool-result-' + expected }
  const authorized = request.headers.authorization === 'Bearer ' + key || request.headers['x-api-key'] === key
  const verified = input.model === modelId && authorized && url.pathname.startsWith('/b/')
  if (verified && body.includes('prior-message-' + expected)) handoffs.add(expected)
  const first = main && verified && toolName && !calls.has(expected)
  if (main && body.includes('shared-provider-tool-result-' + expected)) readResults.add(expected)
  if (main) console.log('Fixture route', expected, route, url.pathname, input.model,
    'verified:', verified, 'authorization matched:', authorized,
    'tool:', toolName ?? '(absent)')
  if (main && !toolName) console.log('Advertised tool names:', tools.map(tool => tool.name))
  if (first) calls.set(expected, route)
  const text = !main ? 'OK' : verified && body.includes('resumed-' + expected)
    ? 'shared-resumed-' + expected : 'shared-complete-' + expected
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  if (route === 'responses') response.end(first ? responsesToolReply(toolName, toolInput, tool.namespace) : sseResponse(text))
  else if (route === 'messages') response.end(anthropicReply(text, first && toolName, toolInput))
  else response.end(chatReply(text, first && toolName, toolInput))
})

let application
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
  const home = join(directory, 'personal')
  const files = new Map([
    ['.codex/config.toml', 'model="personal-only"\n'],
    ['.claude/settings.json', JSON.stringify({ env: {
      ANTHROPIC_BASE_URL: origin + '/a/anthropic', ANTHROPIC_AUTH_TOKEN: 'fixture-a',
      ANTHROPIC_API_KEY: 'fixture-a', ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer fixture-a',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'stale-model',
    } })],
    ['.pi/agent/settings.json', JSON.stringify({ defaultModel: 'personal-only' })],
    ['.dsh/settings.json', '{}'],
  ])
  for (const [file, content] of files) {
    await mkdir(join(home, file, '..'), { recursive: true })
    await writeFile(join(home, file), content)
  }
  const env = { ...process.env, LINKSENSE_DATA_DIR: directory, HOME: home, USERPROFILE: home,
    CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
    PI_CODING_AGENT_DIR: join(home, '.pi/agent'), DSH_HOME: join(home, '.dsh'),
    LINKSENSE_CODEX_BIN: fixtureCodex, LINKSENSE_CLAUDE_BIN: claude,
    LINKSENSE_PI_BIN: pi, LINKSENSE_DSH_BIN: dsh || join(directory, 'missing-dsh'),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
  }
  for (const name of Object.keys(env)) {
    if (/^(?:ANTHROPIC_|OPENAI_API_KEY|OPENAI_BASE_URL|DEEPSEEK_API_KEY|CLAUDE_CODE_USE_)/.test(name)) delete env[name]
  }
  for (const name of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'LINKSENSE_CORE_BIN', 'LINKSENSE_AGENT_TRANSPORT']) delete env[name]
  const launch = () => _electron.launch({ executablePath: require('electron'), args: [join(import.meta.dirname, '..')], env })
  application = await launch()
  const page = await application.firstWindow()
  page.setDefaultTimeout(20_000)
  await page.locator('.task-welcome').waitFor()
  await page.evaluate(({ origin, key, modelId, agents, protocol }) => {
    localStorage.setItem('linksense.language', 'en-US')
    localStorage.setItem('linksense.providers.enabled', JSON.stringify(Object.fromEntries(agents.map(agent => [agent, true]))))
    localStorage.setItem('linksense.providers.default', 'codex')
    const models = [{ id: modelId, name: 'Shared fixture' }]
    return window.linksense.saveModelProviders({ activeId: 'b', providers: [
      { id: 'b', name: 'Gateway B', apiKey: key, baseUrl: origin + '/b/v1', protocol,
        defaultModel: 'alternate-fixture', models: [{ id: 'alternate-fixture', name: 'Alternate fixture',
          reasoning: { levels: ['none', 'low', 'high', 'max'] } }, ...models] },
      { id: 'other', name: 'Other provider', baseUrl: origin + '/other/v1', defaultModel: modelId, models },
    ] })
  }, { origin, key, modelId, agents, protocol })
  // Simulate a pre-provider profile in this disposable database only.
  if (protocol === 'chat-completions') {
    const db = new DatabaseSync(join(directory, 'linksense.db'), { readOnly: false })
    const now = new Date().toISOString()
    for (const agent of agents) {
      const id = 'legacy-' + agent
      db.prepare('INSERT INTO tasks (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, id, now, now)
      for (const role of ['user', 'assistant']) {
        db.prepare('INSERT INTO messages (id, task_id, role, agent, parts, status, created_at) VALUES (?,?,?,?,?,?,?)')
          .run(id + role, id, role, agent, JSON.stringify([{ type: 'text', text: 'prior-message-' + agent + '-' + role }]), 'done', now)
      }
      db.prepare('INSERT INTO agent_sessions VALUES (?,?,?)').run(id, ['pi', 'dsh'].includes(agent) ? agent : agent + ':native-v1', 'personal-session')
    }
    db.close()
  }
  await page.reload()
  await page.locator('.task-welcome').waitFor()
  const inventory = await page.evaluate(() => window.linksense.request('agent.list', { rescan: true }))
  for (const agent of agents) assert.ok(inventory.find(item => item.id === agent)?.available, agent + ' unavailable')
  await page.evaluate(() => {
    window.modelTrace = []
    window.linksense.onNotification(notification => {
      if (notification.method === 'agent.config') {
        const { agent, task_id, provider_id, options } = notification.params
        window.modelTrace.push({ agent, task_id, provider_id, model: options.find(option => option.category === 'model')?.current_value })
      } else if (notification.method === 'agent.status') window.modelTrace.push(notification.params)
    })
  })
  for (const agent of agents) {
    currentAgent = agent
    await page.locator('.new-task-button').click()
    await page.locator('.task-welcome').waitFor()
    const task = await page.evaluate(async () => {
      const tasks = await window.linksense.request('task.list', { project_id: null })
      return tasks.find(task => task.message_count === 0)
    })
    assert.ok(task, 'A local draft was created')
    const context = await page.evaluate(taskId => window.linksense.request('task.context', { task_id: taskId }), task.id)
    currentFile = join(context.cwd, 'shared-provider-fixture.txt')
    assert.ok(currentFile.startsWith(directory + '/') || currentFile.startsWith('/private' + directory + '/'))
    await writeFile(currentFile, 'shared-provider-tool-result-' + agent)
    const picker = page.locator('.task-agent-picker > button')
    await picker.waitFor()
    const label = inventory.find(item => item.id === agent).name
    const input = page.locator('.composer-command-input [role="textbox"]')
    await input.fill('shared-provider-fixture-' + agent)
    const trigger = page.locator('.pill-model')
    await trigger.filter({ hasText: 'Alternate fixture' }).waitFor()
    await trigger.click()
    const list = page.locator('.mp-model-list')
    await list.waitFor()
    assert.equal(await list.getByRole('button').count(), 3)
    assert.equal(await list.getByRole('button').filter({ hasText: 'Other provider' }).isDisabled(), false)
    await list.getByRole('button').filter({ hasText: 'Gateway B' }).filter({ hasText: 'Shared fixture' }).click()
    await trigger.filter({ hasText: 'Shared fixture' }).waitFor()
    if (!(await picker.innerText()).includes(label)) {
      await picker.click()
      await page.locator('[data-trigger=task-agent-picker] [role^=menuitem]').filter({ hasText: label }).click()
      await picker.filter({ hasText: label }).waitFor()
      await trigger.filter({ hasText: 'Shared fixture' }).filter({ hasText: 'Gateway B' }).waitFor()
    }
    assert.equal(await input.innerText(), 'shared-provider-fixture-' + agent)
    await page.evaluate(taskId => {
      window.linksense.onPermissionRequest(async ({ task_id, details }) =>
        task_id === taskId && (details?.tool?.server === 'linksense_browser' || details?.tool?.name?.endsWith('browser_navigate') ||
          /^(?:read|read_file|file_read)$/i.test(details?.tool?.name ?? ''))
          ? { option_id: 'allow' } : { option_id: 'deny' })
    }, task.id)
    const send = page.locator('.composer-area .send')
    await send.waitFor()
    try {
      await page.waitForFunction(() => !document.querySelector('.composer-area .send')?.disabled, undefined, { timeout: 45_000 })
    } catch (error) {
      console.log('Model preparation trace:', JSON.stringify(await page.evaluate(() => window.modelTrace)))
      console.log('Selected source:', await page.evaluate(({ task_id, agent }) =>
        window.linksense.request('agent.model_source', { task_id, agent }), { task_id: task.id, agent }))
      console.log('Composer:', await page.locator('.composer-area').innerText())
      console.log('Send control:', await send.evaluate(button => button.outerHTML))
      throw error
    }
    await send.click()
    let history
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline) {
      history = await page.evaluate(id => window.linksense.request('chat.history', { task_id: id }), task.id)
      if (history.at(-1)?.status === 'done' || history.at(-1)?.status === 'error') break
      await delay(250)
    }
    if (history?.at(-1)?.status !== 'done') {
      console.log('Model preparation trace:', JSON.stringify(await page.evaluate(() => window.modelTrace)))
    }
    assert.equal(history?.at(-1)?.status, 'done', JSON.stringify(history))
    assert.match(JSON.stringify(history.at(-1)?.parts), new RegExp('shared-complete-' + agent))
    assert.ok(calls.has(agent), 'Selected gateway, credential, model and tool request for ' + agent)
    assert.equal(calls.get(agent), expectedRoute,
      'Upstream protocol selected through the shared gateway for ' + agent)
    assert.ok(pages.has(agent) || readResults.has(agent), 'Tool executed for ' + agent)
    const source = await page.evaluate(params => window.linksense.request('agent.model_source', params), { task_id: task.id, agent })
    assert.deepEqual(source, { provider_id: 'b', model_id: modelId })
    await assert.rejects(page.evaluate(params => window.linksense.request('agent.select_model_source', params),
      { task_id: task.id, agent, provider_id: 'other', model_id: modelId }), /MODEL_PROVIDER_DRAFT_ONLY/)
    console.log('Shared provider model and tool passed for', agent, protocol)
  }
  if (protocol === 'chat-completions') {
    for (const agent of agents) {
      currentAgent = agent
      const task_id = 'legacy-' + agent
      await page.locator('.sidebar .nav-item').filter({ hasText: task_id }).click()
      await page.locator('.composer-hint').filter({ hasText: 'Choose a model to continue' }).waitFor()
      const history = () => page.evaluate(task_id => window.linksense.request('chat.history', { task_id }), task_id)
      const original = await history()
      assert.equal(original.length, 2)
      await assert.rejects(page.evaluate(params => window.linksense.request('chat.edit', params),
        { task_id, agent, message_id: original[0].id, text: 'blocked edit' }), /MODEL_PROVIDER_SELECTION_REQUIRED/)
      assert.deepEqual(await history(), original)
      await page.locator('.composer-command-input [role="textbox"]').fill('shared-provider-fixture-' + agent)
      assert.ok(await page.locator('.composer-area .send').isDisabled())
      assert.equal(handoffs.has(agent), false)
      await page.locator('.pill-model').click()
      await page.locator('.mp-model-list button').filter({ hasText: 'Gateway B' }).filter({ hasText: 'Shared fixture' }).click()
      await page.locator('.composer-area .send:enabled').click()
      await page.getByText('shared-complete-' + agent, { exact: true }).first().waitFor()
      assert.ok(handoffs.has(agent), 'History handed off to the explicitly selected model')
      assert.deepEqual((await history()).slice(0, 2), original)
      console.log('Legacy history required explicit selection and continued for', agent)
    }
    await page.evaluate(async () => {
      const settings = await window.linksense.modelProviders()
      await window.linksense.saveModelProviders({ ...settings, activeId: 'other' })
    })
    await closeSmokeApp(application)
    application = await launch()
    const reopened = await application.firstWindow()
    reopened.setDefaultTimeout(30_000)
    for (const agent of agents) {
      currentAgent = agent
      const task_id = 'legacy-' + agent
      await reopened.locator('.sidebar .nav-item').filter({ hasText: task_id }).click()
      await reopened.getByText('shared-complete-' + agent, { exact: true }).first().waitFor()
      await reopened.locator('.pill-model').filter({ hasText: 'Shared fixture' }).filter({ hasText: 'Gateway B' }).waitFor()
      await reopened.locator('.composer-command-input [role="textbox"]').fill('shared-provider-fixture-' + agent + ' resumed-' + agent)
      await reopened.locator('.composer-area .send:enabled').click()
      await reopened.getByText('shared-resumed-' + agent, { exact: true }).first().waitFor()
      const history = await reopened.evaluate(task_id => window.linksense.request('chat.history', { task_id }), task_id)
      assert.equal(history.length, 6)
      assert.equal(history.at(-1)?.status, 'done')
      assert.match(JSON.stringify(history.at(-1)?.parts), new RegExp('shared-resumed-' + agent))
      console.log('Pinned provider survived restart and a new default for', agent)
    }
  }
  await closeSmokeApp(application)
  application = null
  for (const [file, content] of files) assert.equal(await readFile(join(home, file), 'utf8'), content)
} finally {
  try { await closeSmokeApp(application) } finally {
    server.closeAllConnections()
    server.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
  }
}
