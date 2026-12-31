import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import {
  modelProvidersPath, probeModelProvider, saveModelProviderSettings,
} from '../src/main/model-providers.ts'

const input = { baseUrl: 'https://provider.example/v1/', model: 'org/chosen-model' }
const noDisk = 'unused'
const message = {
  type: 'message', role: 'assistant', status: 'completed',
  content: [{ type: 'output_text', text: 'OK' }],
}
const terminal = { type: 'response.completed', response: { id: 'resp-1', status: 'completed', output: [message] } }
const frame = (event: unknown) => `data: ${JSON.stringify(event)}\r\n\r\n`
const eventStream = (body: BodyInit = frame(terminal), extra?: Record<string, string>) =>
  new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', ...extra } })

async function savedProvider(t: TestContext) {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-probe-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const apiKey = randomBytes(18).toString('hex')
  const providerId = 'selected'
  await saveModelProviderSettings(dataDir, {
    activeId: null,
    providers: [{ id: providerId, name: 'Provider', baseUrl: 'https://provider.example/v1',
      defaultModel: 'saved-model', models: [], apiKey }],
  })
  return { dataDir, apiKey, providerId }
}

test('a probe uses only the chosen ID and fixed Responses input, respecting saved encryption without persisting changes', async t => {
  const { dataDir, apiKey, providerId } = await savedProvider(t)
  const before = await readFile(modelProvidersPath(dataDir))
  let calls = 0
  const result = await probeModelProvider(dataDir, { ...input, providerId }, async (url, options) => {
    ++calls
    assert.equal(String(url), 'https://provider.example/v1/responses')
    assert.equal(options?.redirect, 'error')
    assert.equal(options.method, 'POST')
    assert.ok(options.signal)
    const headers = new Headers(options.headers)
    assert.ok(headers.get('authorization') === `Bearer ${apiKey}`)
    assert.equal(headers.get('accept'), 'text/event-stream')
    assert.equal(headers.get('content-type'), 'application/json')
    assert.deepEqual(JSON.parse(String(options.body)), {
      model: input.model, input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Reply with OK.' }] }],
      stream: true, store: false, max_output_tokens: 128,
    })
    return eventStream()
  })
  assert.equal(result, 'success')
  assert.equal(calls, 1)
  assert.deepEqual(await readFile(modelProvidersPath(dataDir)), before)
})

test('invalid input, changed endpoint and a corrupt app key fail before a network call', async t => {
  const { dataDir, providerId } = await savedProvider(t)
  let calls = 0
  const fetcher = async () => { ++calls; return eventStream() }
  for (const invalid of [
    {}, { ...input, model: '  ' }, { ...input, model: 'invalid\nmodel' },
    { ...input, input: 'never forward' }, { ...input, baseUrl: 'file:///not-allowed' },
    { ...input, baseUrl: 'https://user@other.example/v1' },
    { ...input, baseUrl: 'https://other.example/v1?extra=1' },
  ]) assert.equal(await probeModelProvider(dataDir, invalid, fetcher), 'invalidInput')
  for (const baseUrl of ['https://other.example/v1', 'https://provider.example/v2']) {
    assert.equal(await probeModelProvider(dataDir, { ...input, baseUrl, providerId }, fetcher), 'endpointChanged')
  }
  await writeFile(join(dataDir, 'linksense', 'session.key'), 'corrupt fixture')
  assert.equal(await probeModelProvider(dataDir, { ...input, providerId }, fetcher), 'keyUnavailable')
  assert.equal(calls, 0)
})

test('explicit draft keys override storage and providers without keys send no credentials', async () => {
  for (const apiKey of ['', randomBytes(10).toString('hex')]) {
    assert.equal(await probeModelProvider(noDisk, { ...input, apiKey }, async (_, options) => {
      assert.ok(new Headers(options?.headers).get('authorization') === (apiKey ? `Bearer ${apiKey}` : null))
      return eventStream()
    }), 'success')
  }
})

test('supports split SSE frames and cancels an open stream after completed text', async () => {
  let cancelled = false
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const data = new TextEncoder().encode(': heartbeat\r\n\r\n' +
        frame({ type: 'response.output_item.done', item: message }) +
        frame({ type: 'response.completed', response: { id: 'resp-1', status: 'completed' } }))
      for (const byte of data) controller.enqueue(Uint8Array.of(byte))
    },
    cancel() { cancelled = true },
  })
  assert.equal(await probeModelProvider(noDisk, input, async () => eventStream(body)), 'success')
  assert.equal(cancelled, true)
})

test('never treats 200 without completed Responses text as a successful probe', async () => {
  for (const response of [
    Response.json({ choices: [{ message: { content: 'OK' } }] }),
    eventStream('data: [DONE]\n\n'),
    eventStream('data: not-json\n\n'),
    eventStream(frame({ type: 'response.output_text.delta', delta: 'OK' })),
    eventStream(frame({ type: 'response.completed', response: { id: 'resp-1', status: 'completed', output: [] } })),
    eventStream(frame({ type: 'response.incomplete' }) + frame(terminal)),
    eventStream(frame({ type: 'response.failed' }) + frame(terminal)),
    eventStream(frame({ type: 'error' }) + frame(terminal)),
  ]) assert.equal(await probeModelProvider(noDisk, input, async () => response), 'incompatible')
})

test('denied, redirected and transport failures return only a stable code without retries', async () => {
  const privateText = randomBytes(32).toString('hex')
  for (const [status, result] of [[401, 'unauthorized'], [403, 'unauthorized'], [307, 'failed'], [500, 'failed']] as const) {
    let calls = 0
    assert.equal(await probeModelProvider(noDisk, input, async () => {
      ++calls
      return new Response(privateText, { status, headers: { location: 'https://other.example' } })
    }), result)
    assert.equal(calls, 1)
  }
  assert.equal(await probeModelProvider(noDisk, input, async () => { throw new Error(privateText) }), 'failed')
})

test('bounds declared and streamed bytes before parsing any oversized frames', async () => {
  for (const response of [
    eventStream(frame(terminal), { 'content-length': '65537' }),
    eventStream('x'.repeat(65537), { 'content-length': '1' }),
  ]) assert.equal(await probeModelProvider(noDisk, input, async () => response), 'tooLarge')
})

test('the deadline also bounds uncooperative requests and aborts stalled body reads', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const stall of ['fetch', 'body']) {
    let aborted = false
    const running = probeModelProvider(noDisk, input, async (_, options) => {
      options?.signal?.addEventListener('abort', () => { aborted = true })
      return stall === 'fetch'
        ? new Promise<Response>(() => {})
        : eventStream(new ReadableStream<Uint8Array>())
    })
    await new Promise(resolve => setImmediate(resolve))
    t.mock.timers.tick(15_000)
    assert.equal(await running, 'timeout')
    assert.equal(aborted, true)
  }
})

test('a provider key read that finishes after the deadline cannot start a probe', async t => {
  const { dataDir, providerId, apiKey } = await savedProvider(t)
  const keyRead = Promise.withResolvers<string>()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let calls = 0
  const running = probeModelProvider(dataDir, { ...input, providerId }, async () => {
    ++calls
    return eventStream()
  }, { open: () => keyRead.promise })
  t.mock.timers.tick(15_000)
  assert.equal(await running, 'timeout')
  keyRead.resolve(apiKey)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 0)
})

test('settings show upstream error messages from HTTP and stream probes, without echoing the saved key', async t => {
  const { dataDir, apiKey, providerId } = await savedProvider(t)
  const error = { message: 'This workspace cannot use ' + apiKey, request: 'do not expose request bodies' }
  for (const response of [
    Response.json({ error }, { status: 401 }),
    Response.json({ error }),
    eventStream(frame({ type: 'response.failed', response: { error } })),
    eventStream(frame({ type: 'error', error })),
  ]) {
    assert.deepEqual(await probeModelProvider(dataDir, { ...input, providerId }, async () => response),
      { message: 'This workspace cannot use [redacted]' })
  }
})

test('settings expose transport reasons without credentials', async () => {
  const result = await probeModelProvider(noDisk, { ...input, apiKey: 'example-key' }, async () => {
    throw new TypeError('fetch failed', { cause: new Error('certificate expired for example-key') })
  })
  assert.deepEqual(result, { message: 'fetch failed\nCaused by: certificate expired for [redacted]' })
})
