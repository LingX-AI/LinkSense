import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'

import {
  startLocalModelRelay,
  type LocalModelRelayAuth,
} from '../src/main/local-model-relay.ts'

function auth(overrides: Partial<LocalModelRelayAuth> = {}): LocalModelRelayAuth {
  return {
    accountScope: () => 'account',
    authorizedRequest: async () =>
      new Response(JSON.stringify({ success: true, data: { token: 'grant-token' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    requestWithBearer: async (_pathname, bearer) => {
      assert.equal(bearer, 'grant-token')
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
    ...overrides,
  }
}

test('relay grants a server model and forwards the response', async () => {
  const relay = await startLocalModelRelay(auth())
  try {
    const response = await fetch(`${relay.url}/responses`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${relay.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'server-model', input: 'hello' }),
    })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true })
  } finally {
    await relay.close()
  }
})

test('a grant for one account never forwards a transcript after changing accounts', async t => {
  let scope = 'first'
  let forwards = 0
  const relay = await startLocalModelRelay(auth({
    accountScope: () => scope,
    authorizedRequest: async () => {
      scope = 'second'
      return Response.json({ success: true, data: { token: 'grant-token' } })
    },
    requestWithBearer: async () => {
      forwards++
      return Response.json({ ok: true })
    },
  }))
  t.after(() => relay.close())
  const response = await fetch(relay.url + '/responses', {
    method: 'POST', headers: { authorization: 'Bearer ' + relay.token, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'server-model', input: 'fixture' }),
  })
  assert.equal(forwards, 0)
  assert.equal(response.status, 401)
})

test('relay forwards a streaming response without buffering it', async () => {
  const encoder = new TextEncoder()
  const relay = await startLocalModelRelay(
    auth({
      requestWithBearer: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode('event: response.output_text.delta\n'))
              controller.enqueue(encoder.encode('data: {"delta":"hi"}\n\n'))
              controller.close()
            },
          }),
          {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          },
        ),
    }),
  )
  try {
    const response = await fetch(`${relay.url}/responses`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${relay.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'server-model' }),
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'text/event-stream')
    assert.match(await response.text(), /response\.output_text\.delta/)
  } finally {
    await relay.close()
  }
})

test('disconnecting after a streamed delta aborts inference and cancels the upstream body', { timeout: 5_000 }, async (t) => {
  const started = Promise.withResolvers<AbortSignal>()
  const upstreamEvents = new EventTarget()
  const relay = await startLocalModelRelay(auth({
    requestWithBearer: async (_pathname, _bearer, init) => {
      assert.ok(init?.signal)
      started.resolve(init.signal)
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"delta":"hi"}\n\n'))
        },
        cancel() {
          upstreamEvents.dispatchEvent(new Event('cancel'))
        },
      }), { headers: { 'content-type': 'text/event-stream' } })
    },
  }))
  t.after(() => relay.close())
  const client = new AbortController()
  const response = await fetch(`${relay.url}/responses`, {
    method: 'POST',
    headers: { authorization: `Bearer ${relay.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'server-model', stream: true }),
    signal: AbortSignal.any([client.signal, AbortSignal.timeout(4_000)]),
  })
  assert.equal(response.status, 200)
  const reader = response.body?.getReader()
  assert.ok(reader)
  try {
    assert.match(new TextDecoder().decode((await reader.read()).value), /"delta":"hi"/u)
    const signal = AbortSignal.timeout(2_000)
    const aborted = once(await started.promise, 'abort', { signal })
    const cancelled = once(upstreamEvents, 'cancel', { signal })
    client.abort()
    await Promise.all([aborted, cancelled])
  } finally {
    client.abort()
    reader.releaseLock()
  }
})

test('a provider stream that fails before its first chunk returns a redacted error', async (t) => {
  const relay = await startLocalModelRelay(auth({
    requestWithBearer: async () => new Response(new ReadableStream({
      start(controller) { controller.error(new Error('private upstream details')) },
    }), { headers: { 'content-type': 'text/event-stream' } }),
  }))
  t.after(() => relay.close())
  const response = await fetch(`${relay.url}/responses`, {
    method: 'POST',
    headers: { authorization: `Bearer ${relay.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'server-model', stream: true }),
  })
  assert.equal(response.status, 502)
  assert.deepEqual(await response.json(), {
    error: { code: 'NETWORK_UNAVAILABLE', message: 'NETWORK_UNAVAILABLE' },
  })
})

test('relay rejects an unknown local bearer before contacting LinkSense', async () => {
  let called = false
  const relay = await startLocalModelRelay(
    auth({
      authorizedRequest: async () => {
        called = true
        return new Response('{}')
      },
    }),
  )
  try {
    const response = await fetch(`${relay.url}/responses`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer wrong',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'server-model' }),
    })
    assert.equal(response.status, 404)
    assert.equal(called, false)
  } finally {
    await relay.close()
  }
})

test('relay refuses a server model when the account is signed out', async () => {
  let called = false
  const relay = await startLocalModelRelay(
    auth({
      accountScope: () => null,
      authorizedRequest: async () => {
        called = true
        return new Response('{}')
      },
    }),
  )
  try {
    const response = await fetch(`${relay.url}/responses`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${relay.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'server-model' }),
    })
    assert.equal(response.status, 401)
    assert.equal(called, false)
  } finally {
    await relay.close()
  }
})

test('relay preserves a bounded grant failure instead of turning it into auth', async () => {
  const relay = await startLocalModelRelay(
    auth({
      authorizedRequest: async () =>
        new Response(
          JSON.stringify({ error: { code: 'RUNNER_UNAVAILABLE', message: 'busy' } }),
          { status: 429, headers: { 'content-type': 'application/json' } },
        ),
    }),
  )
  try {
    const response = await fetch(`${relay.url}/responses`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${relay.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'server-model' }),
    })
    assert.equal(response.status, 429)
    assert.deepEqual(await response.json(), {
      error: { code: 'RUNNER_UNAVAILABLE', message: 'RUNNER_UNAVAILABLE' },
    })
  } finally {
    await relay.close()
  }
})

test('relay rejects malformed models and content types', async () => {
  const relay = await startLocalModelRelay(auth())
  try {
    const wrongType = await fetch(`${relay.url}/responses`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${relay.token}`,
        'content-type': 'text/plain',
      },
      body: 'x',
    })
    assert.equal(wrongType.status, 400)

    const wrongModel = await fetch(`${relay.url}/responses`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${relay.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'bad model' }),
    })
    assert.equal(wrongModel.status, 400)
  } finally {
    await relay.close()
  }
})

test('relay strips hop-by-hop and decompressed encoding headers', async () => {
  const relay = await startLocalModelRelay(
    auth({
      requestWithBearer: async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'content-encoding': 'gzip',
            'content-length': '999',
          },
        }),
    }),
  )
  try {
    const response = await fetch(`${relay.url}/responses`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${relay.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'server-model' }),
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-encoding'), null)
    assert.equal(response.headers.get('content-length'), null)
  } finally {
    await relay.close()
  }
})
