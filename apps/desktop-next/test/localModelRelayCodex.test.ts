import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'

import { startLocalModelRelay } from '../src/main/local-model-relay.ts'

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
