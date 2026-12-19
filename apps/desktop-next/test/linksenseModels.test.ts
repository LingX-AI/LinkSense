import assert from 'node:assert/strict'
import test from 'node:test'

import type { LinkSenseAuthClient } from '../src/main/linksense-auth.ts'
import { linkSenseProvider } from '../src/main/model-providers.ts'
import { LinkSenseModelsClient } from '../src/main/linksense-models.ts'

const model = (id: string, enabled = true) => ({
  id,
  display_name: id,
  enabled,
  context_window: 128_000,
  supported_reasoning_efforts: ['low', 'medium', 'high'],
  default_reasoning_effort: 'medium',
})

const preference = {
  configured: true,
  models: [model('server-model'), model('disabled-model', false)],
  default_model: 'server-model',
  selected_model: 'selected-model',
  selected_reasoning_effort: 'high',
}

const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: status < 400, data }), {
    status,
    headers: { 'content-type': 'application/json' },
  })

function clientWith(
  handler: (path: string, init?: RequestInit) => Promise<Response> | Response,
) {
  const auth = {
    authorizedRequest: async (path: string, init?: RequestInit) => handler(path, init),
  } as unknown as LinkSenseAuthClient
  return new LinkSenseModelsClient(auth)
}

test('projects the selected server model and enabled choices', async () => {
  let requested = ''
  const client = clientWith((path) => {
    requested = path
    return response(preference)
  })

  const result = await client.preference()

  assert.equal(requested, '/api/v1/me/model-preference')
  assert.deepEqual(result, {
    configured: true,
    model: 'selected-model',
    models: [{
      id: 'server-model', name: 'server-model', contextWindow: 128000,
      supported_reasoning_efforts: ['low', 'medium', 'high'],
      default_reasoning_effort: 'medium',
    }],
    selectedReasoningEffort: 'high',
  })
})

test('uses the default model when the user has not selected one', async () => {
  const client = clientWith(() =>
    response({ ...preference, selected_model: null }),
  )
  const result = await client.preference()
  assert.equal(result.model, 'server-model')
})

test('reports an instance without model preference support as unconfigured', async () => {
  const client = clientWith(
    () =>
      new Response(
        JSON.stringify({
          success: false,
          message: 'Route GET:/api/v1/me/model-preference not found',
        }),
        { status: 404, headers: { 'content-type': 'application/json' } },
      ),
  )
  assert.deepEqual(await client.preference(), {
    configured: false,
    model: null,
    models: [],
    selectedReasoningEffort: null,
  })
})

test('surfaces server errors', async () => {
  const client = clientWith(
    () =>
      new Response(
        JSON.stringify({ success: false, message: 'Server unavailable' }),
        { status: 503, headers: { 'content-type': 'application/json' } },
      ),
  )
  await assert.rejects(() => client.preference(), /Server unavailable/)
})

test('a server choice keeps the ordered profile, applying the account effort only to the selected model', async () => {
  const client = clientWith(() => response({
    ...preference,
    models: [{ ...model('selected-model'), supported_reasoning_efforts: ['high', 'low', 'medium'] }, model('other')],
  }))
  const result = await client.preference()
  assert.deepEqual(result.models.map(choice => choice.supported_reasoning_efforts), [
    ['low', 'medium', 'high'], ['low', 'medium', 'high'],
  ])
  assert.equal(result.models[0].selected_reasoning_effort, 'high')
  assert.equal(result.models[1].selected_reasoning_effort, undefined)
})

test('the desktop relay keeps server model limits beside reasoning levels and preserves unknown image input', async () => {
  const client = clientWith(() => response({
    ...preference,
    models: [
      { ...model('selected-model'), supports_image_input: false },
      { ...model('vision'), supports_image_input: true },
      { ...model('legacy'), context_window: null },
    ],
  }))
  const result = await client.preference()
  const server = linkSenseProvider('account', result, { url: 'http://127.0.0.1:1/v1', token: 'test-only' })
  assert.ok(server)
  const { models } = server
  assert.equal(models[0].reasoning?.defaultLevel, 'high')
  assert.deepEqual(models[0].reasoning?.levels, result.models[0].supported_reasoning_efforts)
  assert.equal(models[0].contextWindow, 128000)
  assert.equal(models[0].supportsImageInput, false)
  assert.equal(models[1].supportsImageInput, true)
  assert.equal(models[2].supportsImageInput, undefined)
  assert.equal(models[2].contextWindow, undefined)
})
