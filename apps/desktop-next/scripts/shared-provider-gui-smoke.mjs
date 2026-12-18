// Run the installed local agent runtimes against an isolated, multi-protocol fixture.
/* global window, localStorage */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron } from 'playwright'
import { closeSmokeApp } from './close-smoke-app.mjs'
import { fixtureCodex } from './fixture-codex.mjs'
import { sseBrowserNavigation, sseResponse } from '../test/responsesFixture.ts'

const require = createRequire(import.meta.url)
const directory = await mkdtemp(join(tmpdir(), 'linksense-shared-provider-gui-'))
const claude = process.env.LINKSENSE_CLAUDE_BIN || join(homedir(), '.local', 'bin', 'claude')
const pi = process.env.LINKSENSE_PI_BIN || join(homedir(), '.local', 'bin', 'pi')
const dsh = process.env.LINKSENSE_DSH_BIN
assert.ok(existsSync(claude) && existsSync(pi), 'Claude Code and Pi fixture binaries are required')
const agents = ['codex', 'claude', 'pi', ...(dsh && existsSync(dsh) ? ['dsh'] : [])]
const modelId = 'deepseek-flash'
const calls = new Map()
const pages = new Set()
const readResults = new Set()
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
  const expected = route === 'responses' ? 'codex' : route === 'messages' ? 'claude' : currentAgent
  // Ignore SDK auxiliary title/context requests, but never count a request to the wrong provider.
  const main = body.includes('shared-provider-fixture-' + expected)
  const target = origin + '/page?agent=' + expected
  const tools = input.tools?.map(item => ({ name: item.name ?? item.function?.name, schema: item.input_schema ?? item.function?.parameters })) ?? []
  const browserTool = expected === 'claude' ? undefined
    : tools.find(tool => typeof tool.name === 'string' && tool.name.endsWith('browser_navigate'))
      || (route === 'responses' && body.includes('browser_navigate') ? { name: 'browser_navigate' } : undefined)
  const readTool = tools.find(tool => /^(?:read|read_file|file_read)$/i.test(tool.name ?? ''))
  const tool = browserTool || readTool
  const toolName = tool?.name
  const readProperty = readTool?.schema?.properties?.file_path ? 'file_path' : 'path'
  const toolInput = browserTool ? { url: target } : { [readProperty]: currentFile }
  const verified = url.pathname.startsWith('/b/') && input.model === modelId &&
    (request.headers.authorization === 'Bearer ' + key || request.headers['x-api-key'] === key)
  const first = main && verified && toolName && !calls.has(expected)
  if (main && body.includes('shared-provider-tool-result-' + expected)) readResults.add(expected)
  if (main) console.log('Fixture route', expected, route, url.pathname, input.model,
    'verified:', verified, 'authorization matched:', request.headers.authorization === 'Bearer ' + key || request.headers['x-api-key'] === key,
    'tool:', toolName ?? '(absent)')
  if (main && !toolName) console.log('Advertised tool names:', tools.map(tool => tool.name))
  if (first) calls.set(expected, route)
  const text = main ? 'shared-complete-' + expected : 'OK'
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  if (route === 'responses') response.end(first ? sseBrowserNavigation(target) : sseResponse(text))
  else if (route === 'messages') response.end(anthropicReply(text, first && toolName, toolInput))
  else response.end(chatReply(text, first && toolName, toolInput))
})

let application
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
  if (process.env.LINKSENSE_FIXTURE_EXISTING_CLAUDE) {
    const claudeConfig = join(directory, 'claude')
    await mkdir(claudeConfig)
    await writeFile(join(claudeConfig, 'settings.json'), JSON.stringify({ env: {
      ANTHROPIC_BASE_URL: origin + '/a/anthropic',
      ANTHROPIC_AUTH_TOKEN: 'fixture-a',
      ANTHROPIC_API_KEY: 'fixture-a',
      ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer fixture-a',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'stale-model',
    } }))
  }
  const env = { ...process.env, LINKSENSE_DATA_DIR: directory, HOME: directory, USERPROFILE: directory,
    CODEX_HOME: join(directory, 'codex'), CLAUDE_CONFIG_DIR: join(directory, 'claude'),
    PI_CODING_AGENT_DIR: join(directory, 'pi'), DSH_HOME: join(directory, 'dsh'),
    LINKSENSE_CODEX_BIN: fixtureCodex, LINKSENSE_CLAUDE_BIN: claude,
    LINKSENSE_PI_BIN: pi, LINKSENSE_DSH_BIN: dsh || join(directory, 'missing-dsh'),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
  }
  for (const name of Object.keys(env)) {
    if (/^(?:ANTHROPIC_|OPENAI_API_KEY|OPENAI_BASE_URL|DEEPSEEK_API_KEY|CLAUDE_CODE_USE_)/.test(name)) delete env[name]
  }
  for (const name of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'LINKSENSE_CORE_BIN', 'LINKSENSE_AGENT_TRANSPORT']) delete env[name]
  application = await _electron.launch({ executablePath: require('electron'), args: [join(import.meta.dirname, '..')], env })
  const page = await application.firstWindow()
  page.setDefaultTimeout(20_000)
  await page.locator('.task-welcome').waitFor()
  await page.evaluate(({ origin, key, modelId, agents }) => {
    localStorage.setItem('linksense.language', 'en-US')
    localStorage.setItem('linksense.providers.enabled', JSON.stringify(Object.fromEntries(agents.map(agent => [agent, true]))))
    localStorage.setItem('linksense.providers.default', 'codex')
    const models = [{ id: modelId, name: 'Shared fixture' }]
    return window.linksense.saveModelProviders({ activeId: 'a', followServerModel: false, providers: [
      { id: 'a', name: 'Gateway A', apiKey: 'fixture-a', baseUrl: origin + '/a/v1',
        additionalEndpoints: { 'anthropic-messages': origin + '/a/anthropic' }, defaultModel: modelId, models },
      { id: 'b', name: 'Gateway B', apiKey: key, baseUrl: origin + '/b/v1', protocol: 'chat-completions',
        additionalEndpoints: { responses: origin + '/b/v1', 'anthropic-messages': origin + '/b/anthropic' },
        defaultModel: 'alternate-fixture', models: [{ id: 'alternate-fixture', name: 'Alternate fixture' }, ...models] },
      { id: 'only', name: 'Responses only', baseUrl: origin + '/only/v1', defaultModel: modelId, models },
    ] })
  }, { origin, key, modelId, agents })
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
    if (!(await picker.innerText()).includes(label)) {
      await picker.click()
      await page.locator('[data-trigger=task-agent-picker] [role^=menuitem]').filter({ hasText: label }).click()
    }
    const input = page.locator('.composer-command-input [role="textbox"]')
    await input.fill('shared-provider-fixture-' + agent)
    await page.locator('.pill-model').click()
    const list = page.locator('.mp-model-list')
    await list.waitFor()
    if (agent === 'claude') assert.ok(await list.getByRole('button').filter({ hasText: 'Responses only' }).isDisabled())
    assert.equal(await list.getByRole('button').filter({ hasText: 'Gateway B' }).count(), 2)
    await list.getByRole('button').filter({ hasText: 'Gateway B' }).filter({ hasText: 'Shared fixture' }).click()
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
    assert.equal(history?.at(-1)?.status, 'done', JSON.stringify(history))
    assert.match(JSON.stringify(history.at(-1)?.parts), new RegExp('shared-complete-' + agent))
    assert.ok(calls.has(agent), 'Selected gateway, credential, model and tool request for ' + agent)
    assert.ok(pages.has(agent) || readResults.has(agent), 'Tool executed for ' + agent)
    console.log('Shared provider model and tool passed for', agent)
  }
} finally {
  try { await closeSmokeApp(application) } finally {
    server.closeAllConnections()
    server.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
  }
}
