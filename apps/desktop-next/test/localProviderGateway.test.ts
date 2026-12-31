import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

import { openAiSdkSession } from '@linksense/ai-adapter/ai-sdk-session'
import { modelImageOmittedPlaceholder } from '@linksense/shared'
import { responsesToolReply, sseResponse } from './responsesFixture.ts'
import type { ModelProviderConfig } from '../src/shared/model-providers.ts'
import { startLocalProviderGateway } from '../src/main/local-provider-gateway.ts'

const provider = (overrides: Partial<ModelProviderConfig> = {}): ModelProviderConfig => ({
  id: 'team',
  name: 'Team gateway',
  baseUrl: 'https://provider.example/v1',
  protocol: 'responses',
  apiKey: 'provider-secret',
  defaultModel: 'team-model',
  models: [{ id: 'team-model', name: 'Team model', maxOutputTokens: 4096 }],
  ...overrides,
})

async function startGateway(
  t: TestContext,
  config: ModelProviderConfig,
  upstreamFetch: typeof fetch,
) {
  const gateway = await startLocalProviderGateway({
    resolveProvider: async (providerId) => providerId === config.id ? config : null,
    fetch: upstreamFetch,
  })
  t.after(() => gateway.close())
  const token = gateway.issueToken(config.id)
  return {
    gateway,
    token,
    responsesUrl: gateway.url + '/responses',
    messagesUrl: gateway.url.replace(/\/v1$/u, '') + '/v1/messages',
    countUrl: gateway.url.replace(/\/v1$/u, '') + '/v1/messages/count_tokens',
  }
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` }
}

function post(url: string, token: string, body: Record<string, unknown>) {
  return fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json', ...bearer(token) },
    body: JSON.stringify({ model: 'team-model', ...body }),
  })
}

async function readSse(response: Response): Promise<Array<{ event: string; data: Record<string, unknown> }>> {
  const text = await response.text()
  return text
    .split('\n\n')
    .filter((block) => block.trim() !== '')
    .map((block) => {
      const lines = block.split('\n')
      const event = lines.find((line) => line.startsWith('event: '))?.slice(7) ?? ''
      const data = lines
        .filter((line) => line.startsWith('data: '))
        .map((line) => line.slice(6))
        .join('\n')
      return { event, data: JSON.parse(data) as Record<string, unknown> }
    })
}

function eventStream(events: Array<Record<string, unknown>>): Response {
  return new Response(
    events
      .map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`)
      .join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  )
}

function chatStream(chunks: Array<Record<string, unknown>>): Response {
  return new Response(
    chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  )
}

test('the AI SDK harness streams a real tool round trip through the selected provider', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'linksense-gateway-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  await writeFile(join(workspace, 'note.txt'), 'fixture-file-contents')
  const requests: Array<{ url: string; auth: string | null; body: string }> = []
  const { gateway, token } = await startGateway(t, provider(), async (url, init) => {
    requests.push({ url: String(url), auth: new Headers(init?.headers).get('authorization'), body: String(init?.body) })
    const data = requests.length === 1
      ? responsesToolReply('readFile', { path: 'note.txt' }, undefined, 'team-model')
      : sseResponse('gateway-reply', 'team-model')
    return new Response(data, { headers: { 'content-type': 'text/event-stream' } })
  })
  const { session } = await openAiSdkSession({
    sessionId: randomUUID(), workspace, model: 'team-model', reasoningEffort: 'high', gatewayToken: token,
    gatewayBaseUrl: gateway.url, signal: AbortSignal.timeout(15_000),
  })
  t.after(() => session.close())
  let text = ''
  await session.stream({ prompt: 'Read note.txt', emit(event) {
    if (event.type === 'text-delta') text += event.delta
  } })
  assert.equal(text, 'gateway-reply')
  assert.equal(requests.length, 2)
  for (const request of requests) {
    assert.equal(request.url, 'https://provider.example/v1/responses')
    assert.equal(request.auth, 'Bearer provider-secret')
    const body = JSON.parse(request.body)
    assert.equal(body.model, 'team-model')
    assert.equal(body.stream, true)
    assert.equal(body.store, false)
    assert.equal(body.reasoning?.effort, 'high')
    assert.ok(!request.body.includes(token))
  }
  assert.match(requests[1].body, /fixture-file-contents/)
})

test('AI SDK V4 rejects invalid requests and cannot override the provider or model using the body', async t => {
  let calls = 0
  const { gateway, token } = await startGateway(t, provider(), async () => {
    calls++
    return new Response('unexpected')
  })
  const prompt = [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
  const send = (key: string, model: string, body: unknown) => fetch(gateway.url + '/v4/ai/language-model', {
    method: 'POST',
    headers: { ...bearer(key), 'content-type': 'application/json', 'ai-language-model-id': model,
      'ai-language-model-specification-version': '4', 'ai-language-model-streaming': 'true' },
    body: JSON.stringify(body),
  })
  assert.equal((await send('invalid', 'team-model', { prompt })).status, 401)
  assert.equal((await send(token, '', { prompt })).status, 400)
  assert.equal((await send(token, 'team-model', { prompt: [null] })).status, 400)
  assert.equal((await send(token, 'team-model', { prompt: [{ role: 'user', content: [{ type: 'text' }] }] })).status, 400)
  assert.equal((await send(token, 'other-model', { model: 'team-model', prompt })).status, 403)
  gateway.revokeProvider('team')
  assert.equal((await send(token, 'team-model', { prompt })).status, 401)
  assert.equal(calls, 0)
})

test('AI SDK V4 ignores injected headers and passes back only safe provider errors', async t => {
  let authorization
  const { gateway, token } = await startGateway(t, provider(), async (_url, init) => {
    authorization = new Headers(init?.headers).get('authorization')
    return Response.json({ error: { message: 'private upstream diagnostic' } }, { status: 429 })
  })
  const response = await fetch(new URL('/v4/ai/language-model', gateway.url), {
    method: 'POST',
    headers: { ...bearer(token), 'content-type': 'application/json', 'ai-language-model-id': 'team-model' },
    body: JSON.stringify({
      headers: { authorization: 'Bearer injected' },
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    }),
  })
  assert.equal(response.status, 429)
  assert.equal(authorization, 'Bearer provider-secret')
  const result = await response.text()
  assert.match(result, /model_provider_rate_limited/)
  assert.doesNotMatch(result, /private upstream diagnostic|provider-secret/)
})

test('the gateway binds tokens to providers, enforces models and rejects unsupported images', async t => {
  let upstreamCalls = 0
  const config = provider({
    models: [{ id: 'team-model', name: 'Team model', supportsImageInput: false }],
  })
  const { token, responsesUrl, messagesUrl, countUrl } = await startGateway(t, config, async () => {
    upstreamCalls += 1
    return new Response('unexpected')
  })

  const missingToken = await fetch(responsesUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'team-model', input: 'hello' }),
  })
  assert.equal(missingToken.status, 401)
  assert.deepEqual(await missingToken.json(), {
    error: {
      type: 'model_gateway_error',
      code: 'invalid_gateway_token',
      message: 'Invalid gateway credentials.',
    },
  })

  const wrongModel = await fetch(responsesUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(token) },
    body: JSON.stringify({ model: 'other-model', input: 'hello' }),
  })
  assert.equal(wrongModel.status, 403)
  assert.equal((await wrongModel.json() as { error: { code: string } }).error.code, 'model_not_authorized')

  const image = await fetch(messagesUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(token) },
    body: JSON.stringify({
      model: 'team-model',
      max_tokens: 128,
      messages: [{
        role: 'user',
        content: [{
          type: 'image',
          source: { type: 'base64', media_type: 'image/png', data: 'AAAA' },
        }],
      }],
    }),
  })
  assert.equal(image.status, 422)
  const imageBody = await image.json() as {
    type: string
    error: { type: string; code: string; message: string }
    request_id: string
  }
  assert.equal(imageBody.type, 'error')
  assert.equal(imageBody.error.type, 'invalid_request_error')
  assert.equal(imageBody.error.code, 'model_provider_image_unsupported')
  assert.equal(imageBody.error.message, 'The selected model does not support image input.')
  assert.match(imageBody.request_id, /^[a-f0-9]+$/u)

  const counted = await fetch(countUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(token) },
    body: JSON.stringify({
      model: 'team-model',
      messages: [{ role: 'user', content: 'hello' }],
    }),
  })
  assert.equal(counted.status, 200)
  assert.equal(typeof (await counted.json() as { input_tokens: number }).input_tokens, 'number')
  assert.equal(upstreamCalls, 0)
})

const historyImageBytes = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGOAAQAABQABDQottAAAAABJRU5ErkJggg=='
const historyImageUrl = 'https://image.example.invalid/history.png'
const textOnlyModel = { id: 'team-model', name: 'Text model', supportsImageInput: false }

test('a text-only Responses model receives historical user and tool images as placeholders', async t => {
  for (const protocol of ['responses', 'chat-completions'] as const) {
    await t.test(protocol, async t => {
      let body = ''
      const { token, responsesUrl } = await startGateway(t, provider({ protocol, models: [textOnlyModel] }),
        async (_url, init) => {
          body = String(init?.body)
          return protocol === 'responses'
            ? Response.json({ status: 'completed', output: [] })
            : Response.json({ choices: [{ message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }] })
        })
      const response = await post(responsesUrl, token, { input: [
        { role: 'user', content: [
          { type: 'input_image', image_url: `data:image/png;base64,${historyImageBytes}` },
          { type: 'input_text', text: 'earlier question' },
        ] },
        { type: 'function_call', call_id: 'call-history', name: 'inspect', arguments: '{}' },
        { type: 'function_call_output', call_id: 'call-history', output: [
          { type: 'input_image', image_url: historyImageUrl },
          { type: 'input_text', text: 'earlier tool result' },
        ] },
        { role: 'user', content: 'current question' },
      ] })
      assert.equal(response.status, 200)
      assert.equal(body.split(modelImageOmittedPlaceholder).length - 1, 2)
      for (const text of ['earlier question', 'earlier tool result', 'current question']) assert.ok(body.includes(text))
      assert.ok(!body.includes(historyImageBytes))
      assert.ok(!body.includes(historyImageUrl))
    })
  }
})

test('a text-only Claude route replaces historical Anthropic images before forwarding', async t => {
  for (const protocol of ['anthropic-messages', 'responses'] as const) {
    await t.test(protocol, async t => {
      let body = ''
      const { token, messagesUrl } = await startGateway(t, provider({ protocol, models: [textOnlyModel] }),
        async (_url, init) => {
          body = String(init?.body)
          return protocol === 'anthropic-messages'
            ? Response.json({ type: 'message', content: [], stop_reason: 'end_turn' })
            : Response.json({ status: 'completed', output: [] })
        })
      const response = await post(messagesUrl, token, { max_tokens: 128, messages: [
        { role: 'user', content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: historyImageBytes } },
          { type: 'text', text: 'earlier question' },
        ] },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu-history', name: 'inspect', input: {} }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu-history', content: [
          { type: 'image', source: { type: 'url', url: historyImageUrl } },
          { type: 'text', text: 'earlier tool result' },
        ] }] },
        { role: 'user', content: 'current question' },
      ] })
      assert.equal(response.status, 200)
      assert.equal(body.split(modelImageOmittedPlaceholder).length - 1, 2)
      for (const text of ['earlier question', 'earlier tool result', 'current question']) assert.ok(body.includes(text))
      assert.ok(!body.includes(historyImageBytes))
      assert.ok(!body.includes(historyImageUrl))
    })
  }
})

test('a text-only model still rejects images in the latest request and its tool follow-ups', async t => {
  let upstreamCalls = 0
  const { token, responsesUrl, messagesUrl } = await startGateway(t, provider({ models: [textOnlyModel] }),
    async () => { upstreamCalls++; return Response.json({ status: 'completed', output: [] }) })
  const responseImage = { type: 'input_image', image_url: historyImageUrl }
  const anthropicImage = { type: 'image', source: { type: 'url', url: historyImageUrl } }
  const currentUser = { role: 'user', content: 'current question' }
  const requests = [
    post(responsesUrl, token, { input: [
      { role: 'user', content: 'earlier question' },
      { role: 'assistant', content: 'earlier answer' },
      { role: 'user', content: [responseImage] },
      currentUser,
    ] }),
    post(responsesUrl, token, { input: [
      currentUser,
      { type: 'function_call', call_id: 'call-current', name: 'inspect', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call-current', output: [responseImage] },
    ] }),
    post(messagesUrl, token, { messages: [
      currentUser,
      { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu-current', name: 'inspect', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu-current', content: [anthropicImage] }] },
    ] }),
    post(messagesUrl, token, { messages: [
      { role: 'user', content: [anthropicImage] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu-current', name: 'inspect', input: {} }] },
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'toolu-current', content: 'tool output' },
        { type: 'text', text: 'same request' },
      ] },
    ] }),
  ]
  for (const response of await Promise.all(requests)) {
    assert.equal(response.status, 422)
    assert.match(await response.text(), /model_provider_image_unsupported/)
  }
  assert.equal(upstreamCalls, 0)
})

test('the AI SDK harness can reopen an image conversation on a text-only model', { timeout: 20_000 }, async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'linksense-image-history-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const visionModel = { id: 'vision-model', name: 'Vision model', supportsImageInput: true }
  const requests: string[] = []
  const { gateway, token } = await startGateway(t, provider({ models: [visionModel, textOnlyModel] }),
    async (_url, init) => {
      requests.push(String(init?.body))
      const { model } = JSON.parse(requests.at(-1) ?? '')
      return new Response(sseResponse('fixture reply', model), { headers: { 'content-type': 'text/event-stream' } })
    })
  const base = { sessionId: randomUUID(), workspace, gatewayToken: token, gatewayBaseUrl: gateway.url,
    signal: AbortSignal.timeout(15_000), reasoningEffort: 'low' as const }
  const firstHome = join(workspace, 'first')
  const secondHome = join(workspace, 'second')
  await Promise.all([mkdir(firstHome), mkdir(secondHome)])
  const firstHistory = join(firstHome, 'history')
  const secondHistory = join(secondHome, 'history')
  const first = (await openAiSdkSession({ ...base, model: visionModel.id,
    runtimeHome: firstHome, nativeHistoryPath: firstHistory,
  })).session
  t.after(() => first.close())
  await first.stream({ prompt: [{ role: 'user', content: [
    { type: 'image', image: historyImageBytes, mediaType: 'image/png' },
    { type: 'text', text: 'first question' },
  ] }], emit() {} })
  const resumeFrom = await first.exportCheckpoint()
  await copyFile(firstHistory, secondHistory)
  const next = (await openAiSdkSession({ ...base, model: textOnlyModel.id, resumeFrom,
    runtimeHome: secondHome, nativeHistoryPath: secondHistory,
  })).session
  t.after(() => next.close())
  assert.equal(next.isResume, true)
  let reply = ''
  await next.stream({ prompt: 'next question', emit(event) {
    if (event.type === 'text-delta') reply += event.delta
  } })
  assert.equal(reply, 'fixture reply')
  assert.equal(requests.length, 2)
  assert.ok(requests[0].includes(historyImageBytes))
  assert.ok(!requests[1].includes(historyImageBytes))
  for (const text of [modelImageOmittedPlaceholder, 'first question', 'next question']) {
    assert.ok(requests[1].includes(text))
  }
})

test('compacted tool results and their images cannot leak through desktop cross-protocol requests', async t => {
  for (const protocol of ['chat-completions', 'anthropic-messages'] as const) {
    let payload: unknown
    const local = await startGateway(t, provider({ protocol }), async (_url, init) => {
      payload = JSON.parse(String(init?.body)).messages
      return Response.json(protocol === 'chat-completions'
        ? { id: 'chat', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }
        : { id: 'msg', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' })
    })
    const response = await post(local.responsesUrl, local.token, {
      input: [
        { type: 'function_call_output', call_id: 'compacted', output: [
          { type: 'input_text', text: 'old result' },
          { type: 'input_image', image_url: 'https://example.test/old.png' },
        ] },
        { role: 'user', content: 'next' },
      ],
    })
    assert.equal(response.status, 200)
    assert.deepEqual(payload, [{ role: 'user', content: protocol === 'chat-completions'
      ? 'next' : [{ type: 'text', text: 'next' }] }])
  }
})

test('Responses clients can use a Chat Completions provider and recover namespace tool calls', async t => {
  let received: { url: string; headers: Headers; body: Record<string, unknown> } | undefined
  const config = provider({ protocol: 'chat-completions' })
  const { token, responsesUrl } = await startGateway(t, config, async (input, init) => {
    received = {
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    }
    return chatStream([
      {
        choices: [{
          delta: {
            tool_calls: [{
              index: 0,
              id: 'call_1',
              type: 'function',
              function: { name: 'multi_agent_v1__spawn', arguments: '{"task":"check"}' },
            }],
          },
        }],
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ])
  })

  const response = await fetch(responsesUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(token) },
    body: JSON.stringify({
      model: 'team-model',
      stream: true,
      input: [{ role: 'user', content: 'spawn a helper' }],
      tools: [{
        type: 'namespace',
        name: 'multi_agent_v1',
        tools: [{
          type: 'function',
          name: 'spawn',
          parameters: {
            type: 'object',
            properties: { task: { type: 'string' } },
          },
        }],
      }],
    }),
  })
  assert.equal(response.status, 200)
  const events = await readSse(response)
  assert.equal(received?.url, 'https://provider.example/v1/chat/completions')
  assert.equal(received?.headers.get('authorization'), 'Bearer provider-secret')
  assert.deepEqual(received?.body.tools, [{
    type: 'function',
    function: {
      name: 'multi_agent_v1__spawn',
      description: '',
      parameters: {
        type: 'object',
        properties: { task: { type: 'string' } },
      },
      strict: false,
    },
  }])
  const completed = events.find((event) => event.event === 'response.completed')
  assert.ok(completed)
  const completedResponse = completed.data.response as {
    id: string
    object: string
    created_at: number
    status: string
    model: string
    output: Array<Record<string, unknown>>
    output_text: string
  }
  assert.match(completedResponse.id, /^resp_/u)
  assert.equal(completedResponse.object, 'response')
  assert.equal(typeof completedResponse.created_at, 'number')
  assert.equal(completedResponse.status, 'completed')
  assert.equal(completedResponse.model, 'team-model')
  assert.equal(completedResponse.output_text, '')
  assert.equal(completedResponse.output.length, 1)
  assert.deepEqual({
    ...completedResponse.output[0],
    id: 'generated',
  }, {
    id: 'generated',
    type: 'function_call',
    status: 'completed',
    call_id: 'call_1',
    namespace: 'multi_agent_v1',
    name: 'spawn',
    arguments: '{"task":"check"}',
  })
})

test('Responses clients can use an Anthropic provider with streamed tool calls', async t => {
  let received: { url: string; headers: Headers; body: Record<string, unknown> } | undefined
  const config = provider({
    protocol: 'anthropic-messages',
    baseUrl: 'https://provider.example',
    anthropicAuth: 'api-key',
  })
  const { token, responsesUrl } = await startGateway(t, config, async (input, init) => {
    received = {
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    }
    return eventStream([
      {
        type: 'message_start',
        message: {
          id: 'msg_1',
          model: 'team-model',
          usage: { input_tokens: 12, output_tokens: 0 },
        },
      },
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '{"path":"guide.txt"}' },
      },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'message_delta',
        delta: { stop_reason: 'tool_use' },
        usage: { output_tokens: 4 },
      },
      { type: 'message_stop' },
    ])
  })

  const response = await fetch(responsesUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(token) },
    body: JSON.stringify({
      model: 'team-model',
      stream: true,
      input: [{ role: 'user', content: 'read the guide' }],
      reasoning: { effort: 'high' },
      tools: [{
        type: 'function',
        name: 'Read',
        parameters: { type: 'object', properties: { path: { type: 'string' } } },
      }],
    }),
  })
  assert.equal(response.status, 200)
  const events = await readSse(response)
  assert.equal(received?.url, 'https://provider.example/v1/messages')
  assert.equal(received?.headers.get('x-api-key'), 'provider-secret')
  assert.equal(received?.headers.get('anthropic-version'), '2023-06-01')
  assert.deepEqual(received?.body.output_config, { effort: 'high' })
  assert.deepEqual(received?.body.tools, [{
    name: 'Read',
    input_schema: { type: 'object', properties: { path: { type: 'string' } } },
  }])
  const completed = events.find((event) => event.event === 'response.completed')
  assert.ok(completed)
  const output = (completed.data.response as { output: Array<Record<string, unknown>> }).output
  assert.equal(output.length, 1)
  assert.match(String(output[0]?.id), /^fc_/u)
  assert.deepEqual({ ...output[0], id: 'generated' }, {
    id: 'generated',
    type: 'function_call',
    status: 'completed',
    call_id: 'toolu_1',
    name: 'Read',
    arguments: '{"path":"guide.txt"}',
  })
})

test('Claude Code can use a Responses provider and receives Anthropic tool events', async t => {
  let received: { url: string; headers: Headers; body: Record<string, unknown> } | undefined
  const config = provider({
    protocol: 'responses',
    models: [{
      id: 'team-model',
      name: 'Team model',
      maxOutputTokens: 4096,
      reasoning: { levels: ['low', 'medium', 'high'], defaultLevel: 'medium' },
    }],
  })
  const { token, messagesUrl } = await startGateway(t, config, async (input, init) => {
    received = {
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    }
    return eventStream([
      {
        type: 'response.created',
        response: { id: 'resp_1', model: 'team-model', usage: null },
      },
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: {
          id: 'fc_1',
          type: 'function_call',
          call_id: 'call_1',
          name: 'Read',
          arguments: '',
        },
      },
      {
        type: 'response.function_call_arguments.delta',
        output_index: 0,
        delta: '{"path":"guide.txt"}',
      },
      {
        type: 'response.output_item.done',
        output_index: 0,
        item: {
          id: 'fc_1',
          type: 'function_call',
          call_id: 'call_1',
          name: 'Read',
          arguments: '{"path":"guide.txt"}',
        },
      },
      {
        type: 'response.completed',
        response: {
          id: 'resp_1',
          model: 'team-model',
          status: 'completed',
          output: [],
          usage: {
            input_tokens: 12,
            output_tokens: 4,
            total_tokens: 16,
          },
        },
      },
    ])
  })

  const response = await fetch(messagesUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(token) },
    body: JSON.stringify({
      model: 'team-model',
      max_tokens: 2048,
      stream: true,
      system: [{ type: 'text', text: 'Follow the task.' }],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'read the guide' }] }],
      tools: [{
        name: 'Read',
        input_schema: { type: 'object', properties: { path: { type: 'string' } } },
      }],
      output_config: { effort: 'high' },
      thinking: { type: 'adaptive', display: 'omitted' },
    }),
  })
  assert.equal(response.status, 200)
  const events = await readSse(response)
  assert.equal(received?.url, 'https://provider.example/v1/responses')
  assert.equal(received?.headers.get('authorization'), 'Bearer provider-secret')
  assert.equal(received?.body.instructions, 'Follow the task.')
  assert.equal(received?.body.store, false)
  assert.equal(received?.body.max_output_tokens, 2048)
  assert.deepEqual(received?.body.reasoning, { effort: 'high' })
  assert.deepEqual(received?.body.tools, [{
    type: 'function',
    name: 'Read',
    strict: false,
    parameters: { type: 'object', properties: { path: { type: 'string' } } },
  }])
  assert.ok(events.some((event) =>
    event.event === 'content_block_start' &&
    (event.data.content_block as { type: string; id?: string; name?: string }).type === 'tool_use' &&
    (event.data.content_block as { id?: string }).id === 'call_1'))
  assert.equal(
    (events.find((event) => event.event === 'message_delta')?.data.delta as { stop_reason: string }).stop_reason,
    'tool_use',
  )
})

for (const [delivery, source] of [
  ['stream', undefined],
  ['json', undefined],
  ['stream-fallback', undefined],
  ['stream', 'linksense'],
] as const) {
  const preservesThinking = source === undefined
  const name = preservesThinking
    ? `Claude Code resumes from Responses thinking and tool results across ${delivery} requests`
    : 'Claude Code keeps plaintext thinking out of requests to the LinkSense relay'
  test(name, async t => {
    const requests: Array<Record<string, unknown>> = []
    const expectedThinking = 'fixture step 1\nfixture step 2'
    const continuation = 'Continue from where you left off.'
    const reasoning = {
      id: 'rs_fixture',
      type: 'reasoning',
      summary: [],
      content: [{ type: 'reasoning_text', text: expectedThinking }],
    }
    const call = {
      id: 'fc_fixture', type: 'function_call', call_id: 'call_fixture', name: 'Read',
      arguments: '{"path":"guide.txt"}', status: 'completed',
    }
    const completion = {
      id: 'resp_fixture', model: 'team-model', status: 'completed', output: [reasoning, call],
      usage: { input_tokens: 10, output_tokens: 15, total_tokens: 25 },
    }
    const config = provider({ source, models: [{
      id: 'team-model', name: 'Team model', reasoning: { levels: ['high', 'max'], defaultLevel: 'max' },
    }] })
    const { messagesUrl, token } = await startGateway(t, config, async (_url, init) => {
      const request = JSON.parse(String(init?.body))
      requests.push(request)
      if (requests.length > 1) {
        const text = preservesThinking && JSON.stringify(request.input.at(-1)).includes(continuation)
          ? 'No response requested.' : 'Checklist ready'
        return Response.json({ ...completion, output: [{
          type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }],
        }] })
      }
      if (delivery !== 'stream') return Response.json(completion)
      return eventStream([
        { type: 'response.created', response: { id: completion.id, model: completion.model, output: [] } },
        { type: 'response.output_item.added', output_index: 0, item: { ...reasoning, content: [] } },
        { type: 'response.reasoning_text.delta', output_index: 0, content_index: 0, delta: 'fixture step 1\n' },
        { type: 'response.reasoning_text.delta', output_index: 0, content_index: 0, delta: 'fixture step 2' },
        { type: 'response.reasoning_text.done', output_index: 0, content_index: 0, text: expectedThinking },
        { type: 'response.output_item.done', output_index: 0, item: reasoning },
        { type: 'response.output_item.added', output_index: 1, item: { ...call, status: 'in_progress', arguments: '' } },
        { type: 'response.output_item.done', output_index: 1, item: call },
        { type: 'response.completed', response: completion },
      ])
    })
    const history = [{ role: 'user', content: 'Please read the guide and list test cases.' }]
    const tools = [{ name: 'Read', input_schema: { type: 'object', properties: {} } }]
    const first = await post(messagesUrl, token, {
      messages: history, tools, stream: delivery !== 'json',
      thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'max' },
    })
    assert.equal(first.status, 200)
    const toolBlock = { type: 'tool_use', id: call.call_id, name: 'Read', input: { path: 'guide.txt' } }
    let thinkingBlock: Record<string, unknown> | undefined
    if (delivery === 'json') {
      const content: Array<Record<string, unknown>> = (await first.json()).content
      assert.deepEqual(content.slice(1), [toolBlock])
      thinkingBlock = content[0]
    } else {
      const events = await readSse(first)
      const starts = events.flatMap(({ event, data }) => event === 'content_block_start' ? [data.content_block] : [])
      const thinkingStarts = preservesThinking ? [{ type: 'thinking', thinking: '', signature: '' }] : []
      assert.deepEqual(starts, [...thinkingStarts, { ...toolBlock, input: {} }])
      const deltas = events.flatMap(({ event, data }) =>
        event === 'content_block_delta' && data.index === 0
          ? [data.delta as { type: string; thinking?: string; signature?: string }]
          : [])
      const thinking = deltas.filter(delta => delta.type === 'thinking_delta').map(delta => delta.thinking).join('')
      const signature = deltas.find(delta => delta.type === 'signature_delta')?.signature
      assert.equal(thinking, preservesThinking ? expectedThinking : '')
      if (preservesThinking) thinkingBlock = { type: 'thinking', thinking, signature }
      else assert.equal(signature, undefined)
    }
    if (preservesThinking) {
      assert.ok(thinkingBlock)
      assert.equal(thinkingBlock.type, 'thinking')
      assert.equal(thinkingBlock.thinking, expectedThinking)
      assert.ok(typeof thinkingBlock.signature === 'string' && thinkingBlock.signature.length > 0)
    }

    const continued = await post(messagesUrl, token, { tools, messages: [
      ...history,
      { role: 'assistant', content: [
        { type: 'thinking', thinking: 'unrelated sealed history', signature: 'fixture-native-signature' },
        { type: 'thinking', thinking: 'unrelated unsigned history' },
        { type: 'redacted_thinking', data: 'fixture-redacted-history' },
        ...(thinkingBlock ? [thinkingBlock] : []), toolBlock,
      ] },
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: call.call_id, content: 'Guide contents' },
        { type: 'text', text: continuation },
      ] },
    ] })
    assert.equal(continued.status, 200)
    assert.deepEqual((await continued.json()).content, [{ type: 'text', text: 'Checklist ready' }])
    assert.deepEqual(requests[1]?.input, [
      ...history,
      ...(preservesThinking ? [{ type: 'reasoning', summary: [], content: reasoning.content }] : []),
      { type: 'function_call', name: 'Read', call_id: call.call_id, arguments: call.arguments },
      { type: 'function_call_output', call_id: call.call_id, output: 'Guide contents' },
      ...(preservesThinking ? [] : [{ role: 'user', content: [{ type: 'input_text', text: continuation }] }]),
    ])
  })
}

test('Claude Code replays thinking only to the Responses endpoint and model that produced it', async t => {
  const config = provider({ models: [{ id: 'team-model', name: 'Team' }, { id: 'other-model', name: 'Other' }] })
  const requests: Array<Record<string, unknown>> = []
  const { messagesUrl, token } = await startGateway(t, config, async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)))
    return config.protocol === 'anthropic-messages'
      ? Response.json({ type: 'message', content: [{ type: 'text', text: 'Native reply' }] })
      : Response.json({ status: 'completed', output: [
        { type: 'reasoning', content: [{ type: 'reasoning_text', text: 'Fixture reasoning' }] },
        { type: 'message', content: [{ type: 'output_text', text: 'Fixture reply' }] },
      ] })
  })
  const messages = [{ role: 'user', content: 'hello' }]
  const first = await post(messagesUrl, token, { messages })
  assert.equal(first.status, 200)
  const { content } = await first.json()
  const history = [...messages, { role: 'assistant', content }, { role: 'user', content: 'continue' }]

  assert.equal((await post(messagesUrl, token, { messages: history })).status, 200)
  assert.match(JSON.stringify(requests[1]?.input), /Fixture reasoning/)
  assert.equal((await post(messagesUrl, token, { model: 'other-model', messages: history })).status, 200)
  assert.doesNotMatch(JSON.stringify(requests[2]?.input), /Fixture reasoning/)
  config.baseUrl = 'https://replacement.example/v1'
  assert.equal((await post(messagesUrl, token, { messages: history })).status, 200)
  assert.doesNotMatch(JSON.stringify(requests[3]?.input), /Fixture reasoning/)

  config.protocol = 'anthropic-messages'
  assert.equal((await post(messagesUrl, token, { messages: history })).status, 200)
  assert.deepEqual(requests[4]?.messages, [
    ...messages, { role: 'assistant', content: [{ type: 'text', text: 'Fixture reply' }] },
    { role: 'user', content: 'continue' },
  ])
})

test('Claude Code can use a Chat Completions provider and Anthropic-native providers are proxied', async t => {
  const chatConfig = provider({ protocol: 'chat-completions' })
  const chat = await startGateway(t, chatConfig, async () => chatStream([
    {
      choices: [{
        delta: {
          tool_calls: [{
            index: 0,
            id: 'call_chat',
            type: 'function',
            function: { name: 'Read', arguments: '{"path":"guide.txt"}' },
          }],
        },
      }],
    },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ]))
  const chatResponse = await fetch(chat.messagesUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(chat.token) },
    body: JSON.stringify({
      model: 'team-model',
      max_tokens: 2048,
      stream: true,
      messages: [{ role: 'user', content: 'read the guide' }],
      tools: [{ name: 'Read', input_schema: { type: 'object', properties: {} } }],
    }),
  })
  assert.equal(chatResponse.status, 200)
  const chatEvents = await readSse(chatResponse)
  assert.ok(chatEvents.some((event) =>
    event.event === 'content_block_start' &&
    (event.data.content_block as { id?: string }).id === 'call_chat'))

  const nativeConfig = provider({ protocol: 'anthropic-messages' })
  const native = await startGateway(t, nativeConfig, async () => eventStream([
    {
      type: 'message_start',
      message: {
        id: 'msg_native',
        model: 'team-model',
        usage: { input_tokens: 3, output_tokens: 0 },
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'native' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]))
  const nativeResponse = await fetch(native.messagesUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...bearer(native.token),
      'anthropic-beta': 'prompt-caching-2024-07-31',
    },
    body: JSON.stringify({
      model: 'team-model',
      max_tokens: 2048,
      stream: true,
      messages: [{ role: 'user', content: 'hello' }],
    }),
  })
  assert.equal(nativeResponse.status, 200)
  assert.match(await nativeResponse.text(), /msg_native/)
})

test('Claude Code automatic effort is omitted when the selected model does not advertise reasoning', async t => {
  let received: Record<string, unknown> | undefined
  const config = provider({
    protocol: 'chat-completions',
    models: [{ id: 'team-model', name: 'Team model' }],
  })
  const { token, messagesUrl } = await startGateway(t, config, async (_input, init) => {
    received = JSON.parse(String(init?.body)) as Record<string, unknown>
    return chatStream([
      { choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] },
    ])
  })
  const response = await fetch(messagesUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(token) },
    body: JSON.stringify({
      model: 'team-model',
      max_tokens: 32000,
      stream: true,
      messages: [{ role: 'user', content: 'hello' }],
      output_config: { effort: 'high' },
      thinking: { type: 'adaptive', display: 'omitted' },
    }),
  })
  assert.equal(response.status, 200)
  assert.equal('reasoning_effort' in (received ?? {}), false)
  assert.equal(received?.max_tokens, 8192)
  assert.match(await response.text(), /OK/u)
})

test('Claude Code max_tokens is bounded by the selected model output limit', async t => {
  let upstreamMaxTokens: unknown
  const config = provider({
    protocol: 'chat-completions',
    models: [{ id: 'team-model', name: 'Team model', maxOutputTokens: 4096 }],
  })
  const { token, messagesUrl } = await startGateway(t, config, async (_input, init) => {
    upstreamMaxTokens = (JSON.parse(String(init?.body)) as { max_tokens: unknown }).max_tokens
    return chatStream([
      { choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] },
    ])
  })
  const response = await fetch(messagesUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(token) },
    body: JSON.stringify({
      model: 'team-model',
      max_tokens: 32000,
      stream: true,
      messages: [{ role: 'user', content: 'hello' }],
    }),
  })
  assert.equal(response.status, 200)
  assert.equal(upstreamMaxTokens, 4096)
})

test('Claude Code effort maps to a supported reasoning level advertised by the model', async t => {
  let reasoningEffort: unknown
  const config = provider({
    protocol: 'chat-completions',
    models: [{
      id: 'team-model',
      name: 'Team model',
      reasoning: { levels: ['low', 'medium'], defaultLevel: 'medium' },
    }],
  })
  const { token, messagesUrl } = await startGateway(t, config, async (_input, init) => {
    reasoningEffort = (JSON.parse(String(init?.body)) as { reasoning_effort: unknown }).reasoning_effort
    return chatStream([
      { choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] },
    ])
  })
  const response = await fetch(messagesUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(token) },
    body: JSON.stringify({
      model: 'team-model',
      max_tokens: 128,
      stream: true,
      messages: [{ role: 'user', content: 'hello' }],
      output_config: { effort: 'high' },
    }),
  })
  assert.equal(response.status, 200)
  assert.equal(reasoningEffort, 'medium')
})

test('JSON upstream responses are converted to SSE when the client requests streaming', async t => {
  const config = provider({ protocol: 'chat-completions' })
  const { token, responsesUrl } = await startGateway(t, config, async () => Response.json({
    id: 'chatcmpl_1',
    model: 'team-model',
    choices: [{
      finish_reason: 'stop',
      message: { content: 'Finished.' },
    }],
    usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
  }))
  const response = await fetch(responsesUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(token) },
    body: JSON.stringify({ model: 'team-model', stream: true, input: 'hello' }),
  })
  assert.equal(response.status, 200)
  const events = await readSse(response)
  assert.equal(events[0]?.event, 'response.created')
  assert.equal(events.at(-1)?.event, 'response.completed')
  assert.match(JSON.stringify(events.at(-1)?.data), /Finished\./)
})

test('JSON Anthropic responses are converted to Anthropic SSE when streaming was requested', async t => {
  const config = provider({ protocol: 'anthropic-messages' })
  const { token, messagesUrl } = await startGateway(t, config, async () => Response.json({
    id: 'msg_json',
    type: 'message',
    role: 'assistant',
    model: 'team-model',
    content: [
      { type: 'thinking', thinking: 'Native thinking.', signature: 'fixture-native-signature' },
      { type: 'redacted_thinking', data: 'fixture-redacted-history' },
      { type: 'text', text: 'Native JSON.' },
    ],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 3, output_tokens: 2 },
  }))
  const response = await fetch(messagesUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(token) },
    body: JSON.stringify({
      model: 'team-model',
      max_tokens: 128,
      stream: true,
      messages: [{ role: 'user', content: 'hello' }],
    }),
  })
  assert.equal(response.status, 200)
  const events = await readSse(response)
  assert.deepEqual(events.map(event => event.event), [
    'message_start',
    'content_block_start',
    'content_block_delta',
    'content_block_stop',
    'message_delta',
    'message_stop',
  ])
  assert.deepEqual(events[2]?.data.delta, { type: 'text_delta', text: 'Native JSON.' })
})

test('upstream context-length failures become a stable error without leaking provider details', async t => {
  const config = provider({ protocol: 'chat-completions' })
  const { token, responsesUrl } = await startGateway(t, config, async () => Response.json({
    error: {
      code: 'context_length_exceeded',
      message: 'private provider detail: maximum context length exceeded',
    },
  }, { status: 400 }))
  const response = await fetch(responsesUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(token) },
    body: JSON.stringify({ model: 'team-model', input: 'too long' }),
  })
  assert.equal(response.status, 400)
  const body = await response.json() as { error: { code: string; message: string } }
  assert.equal(body.error.code, 'context_length_exceeded')
  assert.equal(body.error.message, 'The request exceeded the model context window.')
  assert.equal(JSON.stringify(body).includes('private provider detail'), false)
})

test('unsupported provider-specific tools fail before contacting the upstream', async t => {
  let called = false
  const config = provider({ protocol: 'anthropic-messages' })
  const { token, responsesUrl } = await startGateway(t, config, async () => {
    called = true
    return new Response('unexpected')
  })
  const response = await fetch(responsesUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(token) },
    body: JSON.stringify({
      model: 'team-model',
      input: 'search',
      tools: [{ type: 'web_search' }],
    }),
  })
  assert.equal(response.status, 400)
  const body = await response.json() as { error: { code: string; message: string } }
  assert.equal(body.error.code, 'model_provider_unsupported_tool')
  assert.equal(body.error.message, 'The selected provider protocol does not support this tool type.')
  assert.equal(called, false)
})

test('Claude Code long-context model suffixes resolve to the configured upstream model', async t => {
  let upstreamModel: unknown
  const config = provider({ protocol: 'chat-completions' })
  const { token, messagesUrl } = await startGateway(t, config, async (_input, init) => {
    upstreamModel = (JSON.parse(String(init?.body)) as { model: unknown }).model
    return chatStream([
      { choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] },
    ])
  })
  const response = await fetch(messagesUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(token) },
    body: JSON.stringify({
      model: 'team-model[1m]',
      max_tokens: 128,
      stream: true,
      messages: [{ role: 'user', content: 'hello' }],
    }),
  })
  assert.equal(response.status, 200)
  assert.equal(upstreamModel, 'team-model')
})

test('Magpie and other providers only accept selected IDs, including Claude long-context aliases', async t => {
  let sent = 0
  const local = await startGateway(t, provider({ source: 'magpie', defaultModel: 'disabled' }), async () => {
    sent++
    return Response.json({ status: 'completed', output: [] })
  })
  for (const url of [local.responsesUrl, local.messagesUrl, local.countUrl]) {
    for (const model of ['disabled', 'disabled[1m]']) {
      assert.equal((await post(url, local.token, { model, input: 'x' })).status, 403)
    }
  }
  assert.equal((await post(local.responsesUrl, local.token, { model: 'team-model[1m]', input: 'x' })).status, 403)
  assert.equal(sent, 0)
})

test('invalid stream flags are rejected before a model is contacted', async t => {
  let sent = false
  const local = await startGateway(t, provider(), async () => {
    sent = true
    return Response.json({})
  })
  assert.equal((await post(local.responsesUrl, local.token, { input: 'test', stream: 'true' })).status, 400)
  assert.equal(sent, false)
})

test('revoking a token during provider lookup cannot route an old request to new credentials', async t => {
  const started = Promise.withResolvers<void>()
  const ready = Promise.withResolvers<void>()
  let sent = 0
  const gateway = await startLocalProviderGateway({
    resolveProvider: async () => {
      started.resolve()
      await ready.promise
      return provider()
    },
    fetch: async () => {
      sent++
      return Response.json({ status: 'completed', output: [] })
    },
  })
  t.after(() => gateway.close())
  const old = gateway.issueToken('team')
  const request = (token: string) => post(gateway.url + '/responses', token, { input: 'hello' })
  const pending = request(old)
  await started.promise
  try {
    gateway.revokeProvider('team')
  } finally {
    ready.resolve()
  }
  const fresh = gateway.issueToken('team')
  assert.notEqual(fresh, old)
  assert.equal((await pending).status, 401)
  assert.equal((await request(old)).status, 401)
  assert.equal(sent, 0)
  assert.equal((await request(fresh)).status, 200)
  assert.equal(sent, 1)
})

test('revocation interrupts an active upstream stream and cancels its reader', { timeout: 5000 }, async t => {
  let signal: AbortSignal | undefined
  const cancelled = Promise.withResolvers<void>()
  const local = await startGateway(t, provider(), async (_input, init) => {
    signal = init?.signal ?? undefined
    return new Response(new ReadableStream({ cancel: () => cancelled.resolve() }),
      { headers: { 'content-type': 'text/event-stream' } })
  })
  const response = await post(local.responsesUrl, local.token, { input: 'hello', stream: true })
  local.gateway.revokeProvider('team')
  assert.equal(signal?.aborted, true)
  assert.equal((await readSse(response)).at(-1)?.event, 'response.failed')
  await cancelled.promise
})

test('native 200 error events are redacted and terminate both protocols', async t => {
  const error = { code: 'context_length_exceeded', message: 'private upstream detail' }
  for (const protocol of ['responses', 'anthropic-messages'] as const) {
    const local = await startGateway(t, provider({ protocol }), async () => eventStream([
      protocol === 'responses' ? { type: 'response.failed', response: { status: 'failed', error } } : { type: 'error', error },
      { type: protocol === 'responses' ? 'response.completed' : 'message_stop' },
    ]))
    const url = protocol === 'responses' ? local.responsesUrl : local.messagesUrl
    const response = await post(url, local.token, { stream: true, input: 'x', messages: [{ role: 'user', content: 'x' }] })
    const events = await readSse(response)
    assert.deepEqual(events.map(item => item.event), [protocol === 'responses' ? 'response.failed' : 'error'])
    assert.doesNotMatch(JSON.stringify(events), /private upstream detail/)
    assert.match(JSON.stringify(events), /context_length_exceeded/)
  }
})

test('native SSE rejects truncated or oversized frames and cancels without waiting for EOF', { timeout: 6000 }, async t => {
  const cancelled = Promise.withResolvers<void>()
  let first = true
  const local = await startGateway(t, provider(), async () => {
    if (first) {
      first = false
      return eventStream([{ type: 'response.created', response: { id: 'first' } }])
    }
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: ' + 'x'.repeat(16 * 1024 * 1024)))
      },
      cancel() { cancelled.resolve() },
    }), { headers: { 'content-type': 'text/event-stream' } })
  })
  for (let i = 0; i < 2; i++) {
    const result = await readSse(await post(local.responsesUrl, local.token, { stream: true, input: 'x' }))
    assert.equal(result.at(-1)?.event, 'response.failed')
  }
  await cancelled.promise
})

test('native JSON fallback never publishes a tool cut short by output limits', async t => {
  for (const protocol of ['responses', 'anthropic-messages'] as const) {
    const local = await startGateway(t, provider({ protocol }), async () => Response.json(protocol === 'responses'
      ? { id: 'resp', status: 'incomplete', output: [
        { type: 'function_call', name: 'unsafe', call_id: 'call', arguments: '{"path":' },
      ] }
      : { id: 'msg', type: 'message', stop_reason: 'max_tokens', content: [
        { type: 'tool_use', id: 'tool', name: 'unsafe', input: {} },
      ] }))
    const url = protocol === 'responses' ? local.responsesUrl : local.messagesUrl
    const result = await readSse(await post(url, local.token, { stream: true, input: 'x', messages: [] }))
    assert.doesNotMatch(JSON.stringify(result), /unsafe|response\.completed/)
    assert.match(JSON.stringify(result), /response\.incomplete|max_tokens/)
  }
})

test('native JSON fallback rejects unfinished calls even if arguments parse', async t => {
  for (const protocol of ['responses', 'anthropic-messages'] as const) {
    const local = await startGateway(t, provider({ protocol }), async () => Response.json(protocol === 'responses'
      ? { status: 'completed', output: [
        { type: 'function_call', status: 'in_progress', name: 'unsafe', call_id: 'call', arguments: '{}' },
      ] }
      : { type: 'message', stop_reason: 'end_turn', content: [
        { type: 'tool_use', id: 'tool', name: 'unsafe', input: {} },
      ] }))
    const url = protocol === 'responses' ? local.responsesUrl : local.messagesUrl
    const response = await post(url, local.token, { stream: true, input: 'x', messages: [] })
    assert.equal(response.status, 502)
    assert.doesNotMatch(await response.text(), /unsafe/)
  }
})

test('Anthropic token counts use only the native count endpoint and return the validated count', async t => {
  const local = await startGateway(t, provider({ protocol: 'anthropic-messages', anthropicAuth: 'api-key' }), async (url, init) => {
    assert.equal(url, 'https://provider.example/v1/messages/count_tokens')
    assert.equal(new Headers(init?.headers).get('x-api-key'), 'provider-secret')
    const payload = JSON.parse(String(init?.body))
    assert.equal(payload.model, 'team-model')
    return Response.json({ input_tokens: payload.messages.length ? 123 : -2, diagnostic: 'private' })
  })
  const result = await post(local.countUrl, local.token, { model: 'team-model[1m]', messages: [{ role: 'user', content: 'Hi' }] })
  assert.deepEqual(await result.json(), { input_tokens: 123 })
  const invalid = await post(local.countUrl, local.token, { messages: [] })
  assert.equal(invalid.status, 502)
  assert.doesNotMatch(await invalid.text(), /private/)
})

test('conversion to Chat Completions rejects unsupported tools and choices before inference', async t => {
  let sent = false
  const local = await startGateway(t, provider({ protocol: 'chat-completions' }), async () => {
    sent = true
    return Response.json({})
  })
  for (const body of [
    { tools: [{ type: 'web_search' }] },
    { tools: [{ type: 'function', name: '' }] },
    { tools: { type: 'function', name: 'read' } },
    { tools: [{ type: 'namespace', name: 'remote', tools: [{ type: 'web_search', name: 'search' }] }] },
    { tools: [{ type: 'function', name: 'read' }], tool_choice: { type: 'web_search' } },
  ]) {
    const response = await post(local.responsesUrl, local.token, { input: 'search', ...body })
    assert.equal(response.status, 400)
    assert.match(await response.text(), /model_provider_unsupported_tool/)
  }
  assert.equal(sent, false)
})

test('malformed Chat Completions cannot become successful responses or streams', async t => {
  const local = await startGateway(t, provider({ protocol: 'chat-completions' }), async () =>
    Response.json({ choices: [], message: 'private upstream detail' }))
  for (const stream of [true, false]) {
    const response = await post(local.responsesUrl, local.token, { input: 'hello', stream })
    assert.equal(response.status, 502)
    assert.doesNotMatch(await response.text(), /private upstream detail/)
  }
})

test('abort or timeout cancels pending SSE and JSON reads without retrying', { timeout: 5000 }, async t => {
  for (const stream of [true, false]) {
    const cancelled = Promise.withResolvers<void>()
    let attempts = 0
    const gateway = await startLocalProviderGateway({
      requestTimeoutMs: stream ? 2000 : 30,
      resolveProvider: async () => provider(),
      fetch: async () => {
        attempts++
        return new Response(new ReadableStream({ cancel: () => cancelled.resolve() }),
          { headers: { 'content-type': stream ? 'text/event-stream' : 'application/json' } })
      },
    })
    t.after(() => gateway.close())
    const response = await post(gateway.url + '/responses', gateway.issueToken('team'), { input: 'x', stream })
    if (stream) await response.body?.cancel()
    else {
      assert.equal(response.status, 504)
      assert.match(await response.text(), /model_provider_timeout/)
    }
    await cancelled.promise
    assert.equal(attempts, 1)
  }
})

test('complete tool arguments are streamed exactly once, malformed arguments never become tool calls', async t => {
  let args = '{"city":"上海"}'
  const local = await startGateway(t, provider(), async () => Response.json({
    id: 'resp', status: 'completed',
    output: [{ id: 'item', type: 'function_call', name: 'weather', call_id: 'c1', arguments: args }],
  }))
  const run = () => post(local.responsesUrl, local.token, { input: 'hello', stream: true })
  const events = await readSse(await run())
  assert.deepEqual(events.find(row => row.event === 'response.output_item.added')?.data.item, {
    id: 'item', type: 'function_call', name: 'weather', call_id: 'c1', arguments: '', status: 'in_progress',
  })
  assert.deepEqual(events.filter(row => row.event === 'response.function_call_arguments.delta').map(row => row.data.delta), [args])
  args = '{"city":'
  const result = await run()
  assert.equal(result.status, 502)
  assert.doesNotMatch(await result.text(), /weather/)
})

test('a complete UTF-8 frame can span reads and does not wait for the upstream connection to close', { timeout: 4000 }, async t => {
  const cancelled = Promise.withResolvers<void>()
  const local = await startGateway(t, provider(), async () => new Response(new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder().encode([
        ': ping', 'data: {"type":"response.output_text.delta", "delta":"中文"}', '',
        'data: {"type":"response.completed","response":{"status":"completed"}}', '', '',
      ].join('\r\n'))
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
    },
    cancel() { cancelled.resolve() },
  }), { headers: { 'content-type': 'text/event-stream; charset=UTF-8' } }))
  const rows = await readSse(await post(local.responsesUrl, local.token, { input: 'x', stream: true }))
  assert.equal(rows[0]?.data.delta, '中文')
  assert.equal(rows[1]?.event, 'response.completed')
  await cancelled.promise
})

test('native JSON errors hidden behind HTTP 200 cannot expose non-object errors to either agent', async t => {
  for (const protocol of ['responses', 'anthropic-messages'] as const) {
    const local = await startGateway(t, provider({ protocol }), async () => Response.json({ error: 'private detail' }))
    const result = await post(protocol === 'responses' ? local.responsesUrl : local.messagesUrl, local.token, { input: 'x', messages: [] })
    assert.equal(result.status, 502)
    assert.doesNotMatch(await result.text(), /private detail/)
  }
})

test('only the owning turn can recover the upstream error, without exposing credentials to the SDK or other chats', async t => {
  const { gateway, token, responsesUrl } = await startGateway(t, provider(), async (_url, init) => {
    const { input } = JSON.parse(String(init?.body))
    if (input === 'denied') return Response.json({
      error: { message: 'Unknown deployment provider-secret', credentials: 'private' },
    }, { status: 403 })
    if (input === 'reason') return Response.json({
      error: { code: 'invalid_request', reason: 'Rule deployment pending' },
    }, { status: 422 })
    if (input === 'balance') return new Response('Credit balance is empty', { status: 402 })
    if (input === 'ok') return Response.json({ id: 'x', status: 'completed', output: [] })
    return new Response('event: response.failed\ndata: {"response":{"error":{"message":"Unseen error in stream"}}}\n\n',
      { headers: { 'content-type': 'text/event-stream' } })
  })
  const route = gateway.url + '/turn'
  const exchange = (body: object, secret = token) => fetch(route, {
    method: 'POST', headers: { 'content-type': 'application/json', ...bearer(secret) }, body: JSON.stringify(body),
  })
  const open = async () => (await (await exchange({})).json() as { token: string }).token
  const close = async (release: string) => (await exchange({ release })).json()
  assert.equal((await exchange({}, 'wrong')).status, 401)
  const [a, b, c] = await Promise.all([open(), open(), open()])
  assert.notEqual(a, b)
  const response = await post(responsesUrl, a, { input: 'denied' })
  assert.equal(response.status, 403)
  assert.doesNotMatch(await response.text(), /Unknown deployment|private|provider-secret/)
  await post(responsesUrl, b, { input: 'balance' })
  await post(responsesUrl, c, { input: 'denied' })
  await post(responsesUrl, c, { input: 'ok' })
  assert.equal((await exchange({ release: a }, b)).status, 403)
  assert.equal((await exchange({ release: a }, gateway.issueToken('elsewhere'))).status, 403)
  assert.deepEqual(await close(b), { message: 'Credit balance is empty', status: 402 })
  assert.deepEqual(await close(a), { message: 'Unknown deployment [redacted]', status: 403 })
  assert.deepEqual(await close(c), {})
  assert.equal((await post(responsesUrl, a, { input: 'again' })).status, 401)
  const pending = await open()
  await post(responsesUrl, pending, { input: 'reason' })
  assert.deepEqual(await close(pending), { message: 'Rule deployment pending', status: 422 })
  const streaming = await open()
  await (await post(responsesUrl, streaming, { input: 'stream', stream: true })).text()
  assert.deepEqual(await close(streaming), { message: 'Unseen error in stream' })
  const revoked = await open()
  gateway.revokeProvider('team')
  assert.equal((await post(responsesUrl, revoked, { input: 'again' })).status, 401)
})

test('translated streams preserve their provider reason for the worker and keep the model wire private', async t => {
  for (const protocol of ['chat-completions', 'anthropic-messages'] as const) {
    const { gateway, responsesUrl, token } = await startGateway(t, provider({ protocol }), async () =>
      new Response('event: error\ndata: {"type":"error","error":{"message":"Account blocked by organization policy"}}\n\n',
        { headers: { 'content-type': 'text/event-stream' } }))
    const exchange = (body: object) => fetch(gateway.url + '/turn', {
      method: 'POST', headers: { 'content-type': 'application/json', ...bearer(token) }, body: JSON.stringify(body),
    })
    const { token: release } = await (await exchange({})).json() as { token: string }
    const response = await post(responsesUrl, release, { input: 'x', stream: true })
    assert.doesNotMatch(await response.text(), /Account blocked/)
    assert.deepEqual(await (await exchange({ release })).json(), { message: 'Account blocked by organization policy' })
  }
})

test('a slow earlier failure cannot overwrite the result of a later request from the same turn', async t => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const { gateway, responsesUrl, token } = await startGateway(t, provider(), async (_url, init) => {
    if (JSON.parse(String(init?.body)).input === 'slow') {
      started.resolve()
      await release.promise
      return Response.json({ error: { message: 'unrelated failure' } }, { status: 403 })
    }
    return Response.json({ error: { message: 'actual failure' } }, { status: 401 })
  })
  const exchange = (body: object) => fetch(gateway.url + '/turn', {
    method: 'POST', headers: { 'content-type': 'application/json', ...bearer(token) }, body: JSON.stringify(body),
  })
  const { token: scoped } = await (await exchange({})).json() as { token: string }
  const first = post(responsesUrl, scoped, { input: 'slow' })
  await started.promise
  try { assert.equal((await post(responsesUrl, scoped, { input: 'latest' })).status, 401) }
  finally { release.resolve() }
  await first
  assert.deepEqual(await (await exchange({ release: scoped })).json(), { status: 401, message: 'actual failure' })
})

test('a failed provider lookup retains its own diagnosis without exposing the reason on the SDK endpoint', async t => {
  const gateway = await startLocalProviderGateway({
    resolveProvider: async () => { throw new Error('Unlisted provider error. Bearer example-value') },
  })
  t.after(() => gateway.close())
  const token = gateway.issueToken('team')
  const exchange = (body: object) => fetch(gateway.url + '/turn', {
    method: 'POST', headers: { 'content-type': 'application/json', ...bearer(token) }, body: JSON.stringify(body),
  })
  const { token: scoped } = await (await exchange({})).json() as { token: string }
  const response = await post(gateway.url + '/responses', scoped, { input: 'hello' })
  assert.equal(response.status, 503)
  assert.doesNotMatch(await response.text(), /Unlisted|example-value/)
  assert.deepEqual(await (await exchange({ release: scoped })).json(), { message: 'Unlisted provider error. Bearer [redacted]' })
})
