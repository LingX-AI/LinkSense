import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'

import { startLocalModelRelay } from '../src/main/local-model-relay.ts'
import { CodexDriver } from '../src/main/runtime/codex.ts'
import { LinkSenseModelsClient } from '../src/main/linksense-models.ts'
import { resolveCodexModelConfig } from '../src/main/model-providers.ts'
import { saveServerModel } from '../src/main/server-model.ts'
import { object, array } from '../src/main/runtime/protocol.ts'

const require = createRequire(import.meta.url)

function responseItem(text: string) {
  return {
    type: 'message',
    id: 'message-1',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
}

function sseResponse(text: string): string {
  const item = responseItem(text)
  return [
    ['response.created', { response: { id: 'resp-1', status: 'in_progress' } }],
    [
      'response.output_item.added',
      { output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
    ],
    [
      'response.output_text.delta',
      { output_index: 0, content_index: 0, item_id: 'message-1', delta: text },
    ],
    ['response.output_item.done', { output_index: 0, item }],
    [
      'response.completed',
      {
        response: {
          id: 'resp-1',
          status: 'completed',
          output: [item],
          usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
        },
      },
    ],
  ]
    .map(
      ([event, data]) =>
        `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`,
    )
    .join('')
}

test('the local relay completes a real Codex turn with a server model', async (t) => {
  let codexJs: string
  try {
    codexJs = require.resolve('@openai/codex/bin/codex.js')
  } catch {
    t.skip('The bundled Codex package is unavailable')
    return
  }

  const relay = await startLocalModelRelay({
    hasSession: () => true,
    authorizedRequest: async () =>
      new Response(JSON.stringify({ success: true, data: { token: 'grant-token' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    requestWithBearer: async () =>
      new Response(sseResponse('relay-ok'), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
  })
  const home = await mkdtemp(path.join(tmpdir(), 'linksense-relay-codex-'))
  const child = spawn(
    process.execPath,
    [
      codexJs,
      'app-server',
      '-c',
      'model_provider="linksense_server"',
      '-c',
      `model_providers.linksense_server={name="LinkSense",base_url="${relay.url}",wire_api="responses",requires_openai_auth=false,env_key="LINKSENSE_MODEL_RELAY_TOKEN"}`,
      '-c',
      'model="server-model"',
    ],
    {
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        CODEX_HOME: home,
        LINKSENSE_MODEL_RELAY_TOKEN: relay.token,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  )
  let text = ''
  const lines = createInterface({ input: child.stdout })
  const completed = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Codex turn timed out')), 20_000)
    lines.on('line', line => {
      let message: {
        id?: number
        method?: string
        params?: Record<string, unknown>
        result?: Record<string, unknown>
      }
      try {
        message = JSON.parse(line) as typeof message
      } catch {
        return
      }
      if (message.id === 1) {
        child.stdin.write(
          `${JSON.stringify({
            id: 2,
            method: 'thread/start',
            params: { cwd: home, model: 'server-model' },
          })}\n`,
        )
        return
      }
      if (message.id === 2) {
        const thread = message.result?.thread as { id?: unknown } | undefined
        if (typeof thread?.id !== 'string') {
          reject(new Error('Codex returned no thread ID'))
          return
        }
        child.stdin.write(
          `${JSON.stringify({
            id: 3,
            method: 'turn/start',
            params: {
              threadId: thread.id,
              model: 'server-model',
              input: [{ type: 'text', text: 'say relay-ok' }],
            },
          })}\n`,
        )
        return
      }
      if (message.method === 'item/agentMessage/delta') {
        const params = message.params as { delta?: unknown } | undefined
        if (typeof params?.delta === 'string') text += params.delta
        return
      }
      if (message.method === 'turn/completed') {
        clearTimeout(timer)
        resolve()
      }
    })
    child.once('exit', code => {
      clearTimeout(timer)
      reject(new Error(`Codex exited before the turn completed (${code ?? '-'})`))
    })
  })

  t.after(async () => {
    lines.close()
    child.kill()
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>(resolve => child.once('exit', () => resolve()))
    }
    await relay.close()
    await rm(home, { recursive: true, force: true })
  })

  child.stdin.write(
    `${JSON.stringify({
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'linksense-relay-test', version: '1' },
        capabilities: { experimentalApi: true, requestAttestation: false },
      },
    })}\n`,
  )
  await completed
  assert.equal(text, 'relay-ok')
})

test('choosing a LinkSense-only model sends the selected effort through the real Codex relay', { timeout: 30_000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'linksense-effort-'))
  const env = process.env
  process.env = { ...env, HOME: dir, USERPROFILE: dir, CODEX_HOME: dir, LINKSENSE_DATA_DIR: dir, RUST_LOG: 'error' }
  delete process.env.LINKSENSE_CODEX_BIN
  t.after(async () => {
    process.env = env
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  const serverModel = {
    id: 'team/flash', display_name: 'Flash', enabled: true,
    supported_reasoning_efforts: ['medium', 'high', 'low'], default_reasoning_effort: 'medium',
  }
  const client = new LinkSenseModelsClient({
    status: () => ({ signedIn: false, instance: null, user: null, origin: null, bootstrap: null }),
    authorizedRequest: async () => Response.json({ data: {
      configured: true, default_model: 'fixed', selected_model: 'fixed', selected_reasoning_effort: 'low',
      models: [serverModel, {
        ...serverModel, id: 'fixed', display_name: 'Fixed',
        supported_reasoning_efforts: ['low'], default_reasoning_effort: 'low',
      }],
    } }),
  })
  const { models } = await client.preference()
  saveServerModel(dir, 'fixed')
  const sent: unknown[] = []
  const relay = await startLocalModelRelay({
    hasSession: () => true,
    authorizedRequest: async () => Response.json({ success: true, data: { token: 'test-only' } }),
    requestWithBearer: async (_path, _token, init) => {
      const body = object(await new Response(init?.body).json())
      sent.push({ model: body.model, effort: object(body.reasoning).effort })
      return new Response(sseResponse('ok'), { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  let options: unknown[] = []
  const effort = () => object(options.find(o => object(o).id === 'thought_level'))
  const driver = new CodexDriver({
    part() {}, event() {}, config: next => { options = next },
    request: async method => {
      assert.equal(method, 'model-provider.resolve')
      return resolveCodexModelConfig(dir, {
        LINKSENSE_MODEL_RELAY_URL: relay.url,
        LINKSENSE_MODEL_RELAY_TOKEN: relay.token,
      }, undefined, models)
    },
  })
  try {
    await driver.open({ cwd: dir })
    assert.equal(effort().currentValue, 'low')
    await driver.configure('model', serverModel.id)
    assert.deepEqual(array(effort().options).map(choice => choice.value), ['low', 'medium', 'high'])
    assert.equal(effort().currentValue, 'medium')
    await assert.rejects(driver.configure('thought_level', 'ultra'), /Unsupported reasoning effort/)
    await driver.configure('thought_level', 'high')
    assert.equal(effort().currentValue, 'high')
    await driver.prompt([{ type: 'text', text: 'return ok' }])
    assert.deepEqual(sent, [{ model: serverModel.id, effort: 'high' }])
    await driver.configure('model', 'fixed')
    assert.equal(effort().currentValue, 'low')
    await driver.configure('model', serverModel.id)
    assert.equal(effort().currentValue, 'high', 'a fixed-level model must not erase the explicit choice')
  } finally {
    driver.close()
    await relay.close()
  }
})
