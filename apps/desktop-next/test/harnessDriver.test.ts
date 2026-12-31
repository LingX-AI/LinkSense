import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { HarnessDriver, type openDesktopHarness } from '../src/main/runtime/harness-driver.ts'
import { forgetHarnessCheckpoints, harnessCheckpointDirectory } from '../src/main/harness-checkpoints.ts'
import type { RuntimeSink } from '../src/main/runtime/protocol.ts'
import type { Part } from '../src/shared/protocol.ts'

const local = {
  providerId: 'local', name: 'Local', protocol: 'responses',
  baseUrl: 'http://127.0.0.1:4321/v1', apiKey: 'a'.repeat(43),
  defaultModel: 'vendor/model',
  models: [{ id: 'vendor/model', name: 'Local model', reasoning: { levels: ['low', 'high'], defaultLevel: 'high' } }],
} as const
const server = {
  ...local, providerId: 'server', name: 'LinkSense', apiKey: 'b'.repeat(43),
}
const input = [{ type: 'text', text: 'test' }]

async function fixture() {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-harness-test-'))
  const cwd = join(dataDir, 'workspace')
  await mkdir(cwd)
  const taskId = randomUUID()
  let config: unknown
  let provider: unknown = local
  let calls = 0
  const sink: RuntimeSink = {
    part: () => {},
    event: () => {},
    config: value => { config = value },
    async request(method, params) {
      assert.equal(method, 'shared-model-provider.resolve')
      assert.deepEqual(params, {})
      calls += 1
      return provider
    },
  }
  const make = (
    open: typeof openDesktopHarness,
    agent: 'codex' | 'claude' = 'codex',
    sources?: { home: string; codex: string; claude: string },
  ) => new HarnessDriver(
    agent, sink, { dataDir, mcp: {}, environment: {}, ...(sources && { sources }) }, open,
  )
  return {
    dataDir, cwd, taskId, make, sink,
    route(value: unknown) { provider = value },
    config: () => config,
    calls: () => calls,
    cleanup: () => rm(dataDir, { recursive: true, force: true }),
  }
}

test('commits a completed checkpoint with stable native identity and rejects another task or provider', async () => {
  const f = await fixture()
  let observed: string | undefined
  let resumptions = 0
  const make = () => f.make(async (_agent, options) => {
    observed ??= options.sessionId
    assert.equal(options.sessionId, observed)
    assert.equal(options.gatewayToken, resumptions ? 'c'.repeat(43) : local.apiKey)
    assert.equal(options.model, local.defaultModel)
    assert.equal(options.reasoningEffort, 'high')
    assert.equal(options.host?.policy?.status, 'user-approval')
    if (options.resumeFrom) {
      assert.deepEqual(options.resumeFrom, { cursor: 'opaque-sdk-cursor' })
      assert.equal(await readFile(options.nativeHistoryPath!, 'utf8'), 'native transcript')
    }
    resumptions += 1
    return {
      async stream({ emit }) { emit({ type: 'finish', finishReason: 'stop' }) },
      async exportCheckpoint() {
        await writeFile(options.nativeHistoryPath!, 'native transcript')
        return { cursor: 'opaque-sdk-cursor' }
      },
      async close() {},
    }
  })
  try {
    const first = make()
    const original = await first.open(f)
    const result = await first.prompt(input)
    assert.equal(result.stopReason, 'end_turn')
    const id = result._meta?.checkpointId
    assert.ok(id)
    const file = await readFile(join(harnessCheckpointDirectory(f.dataDir, f.taskId), 'codex', id + '.json'), 'utf8')
    assert.ok(!file.includes('native transcript'))
    assert.ok(!file.includes(local.apiKey))
    assert.ok(!file.includes('opaque-sdk-cursor'))
    assert.notEqual(id, original.sessionId)
    await assert.rejects(first.prompt(input), /HARNESS_CHECKPOINT_AWAITING_COMMIT/)
    await first.commit(id)

    f.route({ ...local, apiKey: 'c'.repeat(43) })
    const second = make()
    assert.equal((await second.open({ ...f, sessionId: id })).sessionId, id)
    assert.ok((await second.prompt(input))._meta?.checkpointId)
    assert.equal(f.calls(), 4)

    const foreignTask = make()
    assert.notEqual((await foreignTask.open({ ...f, sessionId: id, taskId: randomUUID() })).sessionId, id)
    f.route(server)
    const signedIn = make()
    assert.notEqual((await signedIn.open({ ...f, sessionId: id })).sessionId, id)
    await assert.rejects(second.prompt(input), /HARNESS_CHECKPOINT_AWAITING_COMMIT/)
  } finally {
    await f.cleanup()
  }
})

test('revalidates the selected authority and fails closed for unavailable or signed-out providers', async () => {
  const f = await fixture()
  const driver = () => f.make(async () => { throw new Error('must not start a turn') })
  try {
    for (const error of ['MODEL_PROVIDER_REQUIRED', 'MODEL_PROVIDER_SETTINGS_UNREADABLE']) {
      f.route({ error })
      await assert.rejects(driver().open(f), new RegExp(error))
    }
    f.route({ error: 'Unlisted provider failure: access revoked. Bearer fixture-value' })
    await assert.rejects(driver().open(f), { message: 'Unlisted provider failure: access revoked. Bearer [redacted]' })
    f.route(server)
    const signedIn = driver()
    await signedIn.open(f)
    f.route(local)
    await assert.rejects(signedIn.prompt(input), /MODEL_PROVIDER_SELECTION_REQUIRED/)

    f.route({ ...local, baseUrl: 'https://invalid.example/v1' })
    await assert.rejects(driver().open(f), /MODEL_PROVIDER_INCOMPATIBLE/)
  } finally {
    await f.cleanup()
  }
})

test('steering follows the running turn even after a mode change for the next prompt', async () => {
  const f = await fixture()
  const events: unknown[] = []
  f.sink.event = (type, data) => { if (type === 'turn.steering') events.push(data) }
  const guided: string[] = []
  const driver = f.make(async (_agent, options) => {
    const planning = options.collaborationMode === 'plan'
    return {
      ...(!planning && { async steer(text: string) { guided.push(text) } }),
      async stream({ emit }) {
        emit({ type: 'stream-start' })
        await driver.configure('mode', planning ? 'auto' : 'read-only')
        if (planning) await assert.rejects(driver.steer('blocked'), /STEER_UNAVAILABLE/)
        else await driver.steer('allowed')
        emit({ type: 'finish', finishReason: 'stop' })
      },
      async exportCheckpoint() {
        await writeFile(options.nativeHistoryPath!, 'fixture')
        return { fixture: true }
      },
      async close() {},
    }
  })
  try {
    await driver.open({ ...f, config: { mode: 'read-only' } })
    const first = await driver.prompt(input)
    assert.deepEqual(events, [])
    assert.ok(first._meta?.checkpointId)
    await driver.commit(first._meta.checkpointId)
    await driver.prompt(input)
    assert.deepEqual(events, [true])
    assert.deepEqual(guided, ['allowed'])
  } finally {
    await f.cleanup()
  }
})

test('keeps canonical tool categories on completion and classifies calls without metadata', async () => {
  const f = await fixture()
  const kinds: string[] = []
  f.sink.part = (_key, part) => { if (part.type === 'tool_call') kinds.push(part.kind) }
  const driver = f.make(async (_agent, options) => ({
    async stream({ emit }) {
      emit({ type: 'tool-call', toolCallId: '1', toolName: 'Read', canonicalKind: 'shell', input: {} })
      emit({ type: 'tool-result', toolCallId: '1', toolName: 'Read', outcome: 'completed' })
      for (const toolName of ['Bash', 'Glob', 'readFile', 'writeFile', 'WebSearch', 'unknown']) {
        emit({ type: 'tool-call', toolCallId: toolName, toolName, input: {} })
      }
      emit({ type: 'finish', finishReason: 'stop' })
    },
    async exportCheckpoint() {
      await writeFile(options.nativeHistoryPath!, 'fixture')
      return { fixture: true }
    },
    async close() {},
  }))
  try {
    await driver.open(f)
    await driver.prompt(input)
    assert.deepEqual(kinds, ['execute', 'execute', 'execute', 'search', 'read', 'edit', 'search', 'other'])
  } finally {
    await f.cleanup()
  }
})

test('renders harness compaction as an inline context compaction activity without the summary', async () => {
  const f = await fixture()
  const parts: Array<{ key: string; part: Part }> = []
  f.sink.part = (key, part) => { parts.push({ key, part }) }
  const driver = f.make(async (_agent, options) => ({
    async stream({ emit }) {
      emit({ type: 'compaction', toolCallId: 'compact-1' })
      emit({ type: 'finish', finishReason: 'stop' })
    },
    async exportCheckpoint() {
      await writeFile(options.nativeHistoryPath!, 'fixture')
      return { fixture: true }
    },
    async close() {},
  }))
  try {
    await driver.open(f)
    await driver.prompt(input)
    assert.deepEqual(parts, [{
      key: 'compaction:compact-1',
      part: {
        type: 'tool_call',
        id: 'compact-1',
        title: 'context compaction',
        kind: 'compaction',
        status: 'completed',
        _meta: { contextCompaction: true },
      },
    }])
  } finally {
    await f.cleanup()
  }
})

test('persists captured harness file changes as review events and redacts gateway tokens', async () => {
  const f = await fixture()
  let change: unknown
  f.sink.part = (_key, part) => {
    if (part.type === 'event' && part.kind === 'file.change') change = part.data
  }
  const driver = f.make(async (_agent, options) => ({
    async stream({ emit }) {
      emit({
        type: 'file-change', toolCallId: 'write-1', files: [{
          path: 'package.json', operation: 'update', before: 'old', after: local.apiKey + '-new',
        }, { path: '.env.local', operation: 'update', before: 'old-setting', after: 'new-setting' }],
      })
      emit({ type: 'finish', finishReason: 'stop' })
    },
    async exportCheckpoint() { await writeFile(options.nativeHistoryPath!, 'fixture'); return { fixture: true } },
    async close() {},
  }))
  try {
    await driver.open(f)
    await driver.prompt(input)
    assert.deepEqual(change, {
      schema_version: 1,
      tool_call_id: 'write-1',
      files: [
        { path: 'package.json', operation: 'update', before: 'old', after: '[redacted]-new' },
        { path: '.env.local', operation: 'update' },
      ],
    })
  } finally {
    await f.cleanup()
  }
})

test('sensitive file edits only persist metadata through their call, result, and file change', async () => {
  const f = await fixture()
  const parts: Part[] = []
  f.sink.part = (_key, part) => { parts.push(part) }
  const edit = { file_path: '.env.local', old_string: 'old-setting-fixture', new_string: 'new-setting-fixture' }
  const patch = { changes: [{
    path: 'app-settings.txt', kind: { type: 'update', move_path: '.env.local' },
    diff: edit.old_string,
  }] }
  const requestProvider = f.sink.request
  f.sink.request = async (method, params, signal) => {
    if (method !== 'permission.request') return requestProvider(method, params, signal)
    assert.ok(params && typeof params === 'object' && 'details' in params)
    const { details } = params
    assert.ok(details && typeof details === 'object' && 'input' in details)
    assert.deepEqual(details.input, edit)
    return { option_id: 'allow' }
  }
  const driver = f.make(async (_agent, options, { approve }) => ({
    async stream({ emit }) {
      assert.equal(await approve({ toolCallId: 'secret', toolName: 'Edit', input: edit }, options.signal), true)
      for (const call of [
        { toolCallId: 'secret', toolName: 'Edit', input: edit },
        { toolCallId: 'write', toolName: 'writeFile', input: { path: '.env.test', content: edit.new_string } },
        { toolCallId: 'camel', toolName: 'Edit', input: { filePath: '.npmrc', content: edit.new_string } },
        { toolCallId: 'patch', toolName: 'apply_patch', input: patch },
      ]) {
        emit({ type: 'tool-call', ...call })
        emit({ type: 'tool-result', toolCallId: call.toolCallId, toolName: call.toolName,
          outcome: call.toolCallId === 'camel' ? 'failed' : 'completed', output: { before: edit.old_string, after: edit.new_string } })
      }
      emit({ type: 'file-change', toolCallId: 'secret', files: [{
        path: edit.file_path, operation: 'update', before: edit.old_string, after: edit.new_string,
      }] })
      const ordinary = { toolCallId: 'ordinary', toolName: 'Edit' }
      emit({ type: 'tool-call', ...ordinary, input: { file_path: 'app.ts', new_string: 'new code' } })
      emit({ type: 'tool-result', ...ordinary, outcome: 'completed', output: 'updated app.ts' })
      const read = { toolCallId: 'read', toolName: 'Read' }
      emit({ type: 'tool-call', ...read, input: { file_path: edit.file_path, limit: 2 } })
      emit({ type: 'tool-result', ...read, outcome: 'completed', output: 'explicit read result' })
      emit({ type: 'finish', finishReason: 'stop' })
    },
    async exportCheckpoint() { await writeFile(options.nativeHistoryPath!, 'fixture'); return { fixture: true } },
    async close() {},
  }))
  try {
    await driver.open(f)
    await driver.prompt(input)
    const tools = parts.filter(part => part.type === 'tool_call')
    assert.deepEqual(tools.filter(part => part.id === 'secret').map(({ kind, status, raw_input, output }) =>
      ({ kind, status, raw_input, output })), [
      { kind: 'edit', status: 'in_progress', raw_input: { file_path: edit.file_path }, output: undefined },
      { kind: 'edit', status: 'completed', raw_input: { file_path: edit.file_path }, output: undefined },
    ])
    assert.deepEqual(tools.findLast(part => part.id === 'write')?.raw_input, { path: '.env.test' })
    assert.deepEqual(tools.findLast(part => part.id === 'camel')?.raw_input, { filePath: '.npmrc' })
    assert.equal(tools.findLast(part => part.id === 'camel')?.status, 'failed')
    assert.deepEqual(tools.findLast(part => part.id === 'patch')?.raw_input, {
      changes: [{ path: 'app-settings.txt', kind: { type: 'update', move_path: '.env.local' } }],
    })
    assert.deepEqual(parts.find(part => part.type === 'event' && part.kind === 'file.change'), {
      type: 'event', kind: 'file.change',
      data: { schema_version: 1, tool_call_id: 'secret', files: [{ path: edit.file_path, operation: 'update' }] },
    })
    assert.deepEqual(tools.findLast(part => part.id === 'ordinary')?.raw_input, { file_path: 'app.ts', new_string: 'new code' })
    assert.equal(tools.findLast(part => part.id === 'ordinary')?.output, 'updated app.ts')
    assert.deepEqual(tools.findLast(part => part.id === 'read')?.raw_input, { file_path: edit.file_path, limit: 2 })
    assert.equal(tools.findLast(part => part.id === 'read')?.output, 'explicit read result')
    assert.doesNotMatch(JSON.stringify(parts), /(?:old|new)-setting-fixture/u)
  } finally {
    await f.cleanup()
  }
})

test('persists plain tool JSON and the literal text inside a result wrapper', async () => {
  const f = await fixture()
  const parts: Extract<Part, { type: 'tool_call' }>[] = []
  f.sink.part = (_key, part) => { if (part.type === 'tool_call') parts.push(part) }
  const page = { content: [{ id: 1 }], totalElements: 1 }
  const array = [{ id: 2, value: local.apiKey }]
  const wrapped = JSON.stringify({ content: [{ type: 'text', text: 'JSON from the tool' }] })
  const results = { page, array, wrapped: { content: [{ type: 'text', text: wrapped }] }, empty: { stdout: '', stderr: '' } }
  const driver = f.make(async (_agent, options) => ({
    async stream({ emit }) {
      for (const [toolCallId, output] of Object.entries(results)) {
        emit({ type: 'tool-result', toolCallId, toolName: 'fixture', outcome: 'completed', output })
      }
      emit({ type: 'finish', finishReason: 'stop' })
    },
    async exportCheckpoint() { await writeFile(options.nativeHistoryPath!, 'fixture'); return { fixture: true } },
    async close() {},
  }))
  try {
    await driver.open(f)
    await driver.prompt(input)
    assert.deepEqual(JSON.parse(parts[0].output ?? 'null'), page)
    assert.deepEqual(JSON.parse(parts[1].output ?? 'null'), [{ id: 2, value: '[redacted]' }])
    assert.equal(parts[2].output, wrapped)
    assert.equal(parts[2]._meta?.toolOutputFormat, 'text')
    assert.equal(parts[3].output, undefined)
  } finally {
    await f.cleanup()
  }
})

test('emits cumulative turn usage events with cache details and ignores malformed values', async () => {
  const f = await fixture()
  f.route({ ...local, models: [{ ...local.models[0], contextWindow: 200_000, maxOutputTokens: 8_192 }] })
  const usage: unknown[] = []
  const output: unknown[] = []
  const context: unknown[] = []
  f.sink.event = (type, data) => {
    if (type === 'model.usage') usage.push(data)
    if (type === 'model.output.tokens') output.push(data)
    if (type === 'context.usage') context.push(data)
  }
  const driver = f.make(async (_agent, options) => ({
    async stream({ emit }) {
      assert.equal(options.maxOutputTokens, 8_192)
      emit({ type: 'usage', inputTokens: 100, outputTokens: 5 })
      emit({ type: 'usage', inputTokens: 1000, outputTokens: 20, cachedInputTokens: 900,
        cacheWriteTokens: 100, reasoningOutputTokens: 10, requestTotalTokens: 1021 })
      emit({ type: 'usage', inputTokens: -1, outputTokens: 2.5, cachedInputTokens: -5 })
      emit({ type: 'finish', finishReason: 'stop' })
    },
    async exportCheckpoint() { await writeFile(options.nativeHistoryPath!, 'fixture'); return { fixture: true } },
    async close() {},
  }))
  try {
    await driver.open(f)
    await driver.prompt(input)
    assert.deepEqual(usage, [
      { inputTokens: 100, outputTokens: 5 },
      { inputTokens: 1100, outputTokens: 25, cachedInputTokens: 900, cacheWriteTokens: 100 },
    ])
    assert.deepEqual(output, [{ outputTokens: 5 }, { outputTokens: 25 }])
    assert.deepEqual(context, [
      { model: local.defaultModel, modelContextWindow: 200_000, request: true, usedTokens: 105, measurementMethod: 'provider',
        breakdown: { inputTokens: 100, outputTokens: 5 } },
      { model: local.defaultModel, modelContextWindow: 200_000, request: true, usedTokens: 1021, measurementMethod: 'provider',
        breakdown: { inputTokens: 1000, outputTokens: 20, cachedInputTokens: 900, reasoningOutputTokens: 10 } },
    ])
  } finally {
    await f.cleanup()
  }
})

test('keeps a DSH context estimate separate from provider request and turn totals', async () => {
  const f = await fixture()
  const events: { kind: string; data: unknown }[] = []
  f.sink.event = (kind, data) => {
    if (kind === 'context.usage' || kind === 'model.usage') events.push({ kind, data })
  }
  const driver = new HarnessDriver('dsh', f.sink, { dataDir: f.dataDir, mcp: {}, environment: {} }, async (_agent, options) => ({
    async stream({ emit }) {
      emit({ type: 'context-usage', usedTokens: 1234, modelContextWindow: 128_000 })
      emit({ type: 'finish', finishReason: 'stop' })
    },
    async exportCheckpoint() { await writeFile(options.nativeHistoryPath!, 'fixture'); return { fixture: true } },
    async close() {},
  }))
  try {
    await driver.open(f)
    await driver.prompt(input)
    assert.deepEqual(events, [{ kind: 'context.usage', data: {
      usedTokens: 1234, modelContextWindow: 128_000, model: local.defaultModel, measurementMethod: 'estimated',
    } }])
  } finally {
    await f.cleanup()
  }
})

test('a rejected server stop does not mark the later process exit as user-stopped', async () => {
  const f = await fixture()
  let latest: unknown
  let reportExit: (() => void) | undefined
  f.sink.part = (_key, part) => {
    if (part.type === 'event' && part.kind === 'dev_server') latest = part.data
  }
  const driver = f.make(async (_agent, options) => {
    const observer = options.host?.devServer
    assert.ok(observer)
    reportExit = () => observer.exited('fixture', 1)
    observer.started({
      id: 'fixture', command: 'pnpm dev', title: 'Example',
      async stop() { throw new Error('fixture stop failed') },
    })
    return {
      async stream({ emit }) { emit({ type: 'finish', finishReason: 'stop' }) },
      async exportCheckpoint() { await writeFile(options.nativeHistoryPath!, 'fixture'); return { fixture: true } },
      async close() {},
    }
  })
  try {
    await driver.open(f)
    await driver.prompt(input)
    await assert.rejects(driver.command('dev_server.stop', 'fixture'), /fixture stop failed/)
    reportExit?.()
    assert.equal((latest as { status: string }).status, 'failed')
  } finally {
    driver.close()
    await f.cleanup()
  }
})

test('stops a detached development server without cancelling the completed turn', async () => {
  const f = await fixture()
  let stopCalls = 0
  let latest: unknown
  f.sink.part = (_key, part) => {
    if (part.type === 'event' && part.kind === 'dev_server') latest = part.data
  }
  const driver = f.make(async (_agent, options) => {
    const observer = options.host?.devServer
    if (!observer) throw new Error('missing dev server observer')
    observer.started({
      id: 'detached-1', command: 'npm run dev', title: 'dev server',
      async stop() {
        stopCalls += 1
        observer.exited('detached-1', 137)
      },
    })
    return {
      async stream({ emit }) { emit({ type: 'finish', finishReason: 'stop' }) },
      async exportCheckpoint() { await writeFile(options.nativeHistoryPath!, 'fixture'); return { fixture: true } },
      async close() {},
    }
  })
  try {
    await driver.open(f)
    const result = await driver.prompt(input)
    assert.equal(result.stopReason, 'end_turn')
    await driver.command('dev_server.stop', 'detached-1')
    assert.equal(stopCalls, 1)
    assert.equal((latest as { status: string }).status, 'stopped')
  } finally {
    driver.close()
    await f.cleanup()
  }
})

test('closing the driver marks active development servers as stopped', async () => {
  const f = await fixture()
  let latest: unknown
  f.sink.part = (_key, part) => {
    if (part.type === 'event' && part.kind === 'dev_server') latest = part.data
  }
  const driver = f.make(async (_agent, options) => {
    const observer = options.host?.devServer
    if (!observer) throw new Error('missing dev server observer')
    observer.started({
      id: 'detached-close', command: 'npm run dev', title: 'dev server',
      async stop() { observer.exited('detached-close', 137) },
    })
    return {
      async stream({ emit }) { emit({ type: 'finish', finishReason: 'stop' }) },
      async exportCheckpoint() { await writeFile(options.nativeHistoryPath!, 'fixture'); return { fixture: true } },
      async close() {},
    }
  })
  try {
    await driver.open(f)
    await driver.prompt(input)
    driver.close()
    assert.equal((latest as { status: string }).status, 'stopped')
  } finally {
    driver.close()
    await f.cleanup()
  }
})

test('merges detached output when the tool result arrives before the server callback', async () => {
  const f = await fixture()
  const parts: unknown[] = []
  f.sink.part = (_key, part) => {
    if (part.type === 'event' && part.kind === 'dev_server') parts.push(part.data)
  }
  const driver = f.make(async (_agent, options) => {
    const observer = options.host?.devServer
    if (!observer) throw new Error('missing dev server observer')
    return {
      async stream({ emit }) {
        emit({ type: 'tool-call', toolCallId: 'tool-1', toolName: 'Bash', input: { command: 'pnpm dev' } })
        emit({ type: 'tool-result', toolCallId: 'tool-1', toolName: 'Bash', output: 'tool result', outcome: 'completed' })
        observer.output('detached-1', '\u001b[32mLocal: http://localhost:5173/\u001b[39m\n')
        observer.started({
          id: 'detached-1', command: 'pnpm dev', title: 'dev server',
          async stop() { observer.exited('detached-1', 137) },
        })
        emit({ type: 'finish', finishReason: 'stop' })
      },
      async exportCheckpoint() { await writeFile(options.nativeHistoryPath!, 'fixture'); return { fixture: true } },
      async close() {},
    }
  })
  try {
    await driver.open(f)
    await driver.prompt(input)
    const latest = parts.at(-1) as { id: string; status: string; url?: string; logs?: string }
    assert.equal(latest.id, 'tool-1')
    assert.equal(latest.status, 'running')
    assert.equal(latest.url, 'http://localhost:5173/')
    assert.match(latest.logs ?? '', /tool result/)
    assert.match(latest.logs ?? '', /Local: http:\/\/localhost:5173\//)
  } finally {
    driver.close()
    await f.cleanup()
  }
})

test('cancels a running turn without publishing a checkpoint', async () => {
  const f = await fixture()
  const streaming = Promise.withResolvers()
  let closed = false
  const driver = f.make(async (_agent, { signal }) => ({
    async stream() {
      streaming.resolve(undefined)
      const aborted = Promise.withResolvers()
      signal.addEventListener('abort', () => aborted.reject(signal.reason), { once: true })
      await aborted.promise
    },
    async exportCheckpoint() { throw new Error('cancelled turn must not be committed') },
    async close() { closed = true },
  }))
  try {
    const original = await driver.open(f)
    const turn = driver.prompt(input)
    await streaming.promise
    await driver.cancel()
    assert.deepEqual(await turn, { stopReason: 'cancelled' })
    assert.equal(closed, true)
    assert.notEqual((await f.make(async () => { throw new Error('unused') }).open({ ...f, sessionId: original.sessionId })).sessionId, original.sessionId)
  } finally {
    await f.cleanup()
  }
})

test('model changes preserve explicitly selected reasoning without treating fallback as a preference', async () => {
  const f = await fixture()
  const models = [
    { id: 'fixed', name: 'Fixed', reasoning: { levels: ['low'], defaultLevel: 'low' } },
    { id: 'flexible', name: 'Flexible', reasoning: { levels: ['low', 'medium', 'high'], defaultLevel: 'medium' } },
    { id: 'plain', name: 'Plain', reasoning: { levels: ['none'], defaultLevel: 'none' } },
  ]
  f.route({ ...local, defaultModel: 'fixed', models })
  const driver = f.make(async () => { throw new Error('unused') })
  const effort = () => (f.config() as { id: string; currentValue: string }[])
    .find(option => option.id === 'thought_level')?.currentValue
  try {
    await driver.open(f)
    assert.equal(effort(), 'low')
    await driver.configure('model', 'flexible')
    assert.equal(effort(), 'medium')
    await driver.configure('thought_level', 'high')
    await driver.configure('model', 'fixed')
    assert.equal(effort(), 'low')
    await driver.configure('model', 'plain')
    assert.equal(effort(), 'none')
    await driver.configure('model', 'flexible')
    assert.equal(effort(), 'high')

    f.route({ ...local, defaultModel: 'flexible', models })
    const reopened = f.make(async () => { throw new Error('unused') })
    await reopened.open({ ...f, config: { thought_level: 'high' } })
    assert.equal(effort(), 'high')
  } finally {
    await f.cleanup()
  }
})

test('task deletion erases only that task and a late turn cannot recreate its checkpoint directory', async () => {
  const f = await fixture()
  const otherTask = '../../other'
  const otherDirectory = harnessCheckpointDirectory(f.dataDir, otherTask)
  const ownDirectory = harnessCheckpointDirectory(f.dataDir, f.taskId)
  assert.equal(dirname(otherDirectory), dirname(ownDirectory))
  const otherFile = join(otherDirectory, 'other.json')
  await mkdir(otherDirectory, { recursive: true })
  await writeFile(otherFile, 'keep')
  const completed = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const driver = f.make(async (_agent, options) => ({
    async stream({ emit }) {
      emit({ type: 'finish', finishReason: 'stop' })
    },
    async exportCheckpoint() {
      assert.ok(options.nativeHistoryPath)
      await writeFile(options.nativeHistoryPath, 'native transcript')
      completed.resolve(undefined)
      await resume.promise
      return { completed: true }
    },
    async close() {},
  }))
  try {
    await driver.open(f)
    const turn = driver.prompt(input)
    await completed.promise
    await forgetHarnessCheckpoints(f.dataDir, f.taskId)
    resume.resolve(undefined)
    await assert.rejects(turn, /HARNESS_TURN_FAILED/)
    await assert.rejects(access(ownDirectory), { code: 'ENOENT' })
    assert.equal(await readFile(otherFile, 'utf8'), 'keep')

    const second = f.make(async (_agent, options) => ({
      async stream({ emit }) { emit({ type: 'finish', finishReason: 'stop' }) },
      async exportCheckpoint() {
        await writeFile(options.nativeHistoryPath!, 'native transcript')
        return { completed: true }
      },
      async close() {},
    }))
    await second.open(f)
    const checkpoint = (await second.prompt(input))._meta?.checkpointId
    assert.ok(checkpoint)
    await second.commit(checkpoint)
    const receipt = join(ownDirectory, 'codex', checkpoint + '.json')
    await access(receipt)
    await forgetHarnessCheckpoints(f.dataDir, f.taskId)
    await assert.rejects(access(receipt), { code: 'ENOENT' })
    assert.equal(await readFile(otherFile, 'utf8'), 'keep')
  } finally {
    resume.resolve(undefined)
    await f.cleanup()
  }
})

test('configures permission while skill discovery is pending and uses it for the first turn', async t => {
  const f = await fixture()
  const { codexHomePath } = await import('../src/main/desktop-paths.ts')
  const { default: fs } = await import('node:fs/promises')
  const { syncBuiltinESMExports } = await import('node:module')
  const skillsRoot = join(codexHomePath(f.dataDir), 'skills')
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const readdir = fs.readdir
  const delayedRead = t.mock.method(fs, 'readdir', async (...args: Parameters<typeof readdir>) => {
    if (args[0] === skillsRoot) {
      entered.resolve()
      await release.promise
    }
    return readdir(...args)
  })
  syncBuiltinESMExports()
  const driver = f.make(async (_agent, options) => {
    assert.equal(options.collaborationMode, 'plan')
    return {
      async stream({ emit }) { emit({ type: 'finish', finishReason: 'stop' }) },
      async exportCheckpoint() {
        await writeFile(options.nativeHistoryPath!, 'fixture')
        return {}
      },
      async close() {},
    }
  })
  const opened = driver.open(f)
  let turn: ReturnType<HarnessDriver['prompt']> | undefined
  try {
    assert.equal(await Promise.race([
      opened.then(() => 'ready'),
      entered.promise.then(() => 'scanning skills'),
    ]), 'ready')
    await driver.configure('mode', 'read-only')
    turn = driver.prompt(input)
    assert.equal(await Promise.race([
      turn.then(() => 'finished'),
      entered.promise.then(() => 'scanning skills'),
    ]), 'scanning skills')
    release.resolve()
    assert.equal((await turn).stopReason, 'end_turn')
  } finally {
    release.resolve()
    await Promise.allSettled([opened, turn])
    delayedRead.mock.restore()
    syncBuiltinESMExports()
    driver.close()
    await f.cleanup()
  }
})

test('lists skills independently and loads only one copy of each enabled skill at turn start', async () => {
  const f = await fixture()
  const { symlink } = await import('node:fs/promises')
  const { codexHomePath } = await import('../src/main/desktop-paths.ts')
  const { changeSkillLink } = await import('../src/main/local-skills.ts')
  const { listWorkspaceSkillCommands } = await import('../src/main/skill-commands.ts')
  const { realpath } = await import('node:fs/promises')
  const events: unknown[] = []
  f.sink.event = (kind, data) => { if (kind === 'available_commands_update') events.push(data) }
  const paths = { dataDir: f.dataDir, home: f.dataDir, codex: f.dataDir, claude: f.dataDir }
  const personal = join(f.dataDir, 'personal')
  const add = async (root: string, name: string, description: string) => {
    const folder = join(root, name)
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nUse this fixture.\n`)
    return realpath(folder)
  }
  try {
    const project = join(f.cwd, '.agents', 'skills')
    await add(project, 'project-skill', 'Project description')
    await add(project, 'same-name', 'Project copy')
    const linked = await add(personal, 'same-name', 'Linked copy')
    const disabled = await add(personal, 'disabled-skill', 'Disabled')
    const unlinked = await add(personal, 'unlinked-skill', 'Personal')
    for (const folder of [linked, disabled]) {
      await changeSkillLink(paths, {
        folder, summary: {
          id: 'fixture', name: folder, description: '', sources: ['global'], state: 'available', enabled: null,
        },
      }, true)
    }
    await writeFile(join(codexHomePath(f.dataDir), 'config.toml'),
      '[[skills.config]]\npath = ' + JSON.stringify(join(disabled, 'SKILL.md')) + '\nenabled = false\n')
    await writeFile(join(linked, 'reference.md'), 'Authorized reference')
    await symlink(join(unlinked, 'SKILL.md'), join(linked, 'private-link.md'))
    const driver = f.make(async (_agent, options) => {
      assert.deepEqual(options.host?.skills?.map(({ name, description }) => ({ name, description })), [
        { name: 'project-skill', description: 'Project description' },
        { name: 'same-name', description: 'Linked copy' },
      ])
      assert.deepEqual(options.host?.skills?.find(skill => skill.name === 'same-name')?.files,
        [{ path: 'reference.md', content: 'Authorized reference' }])
      return {
        async stream({ emit }) { emit({ type: 'finish', finishReason: 'stop' }) },
        async exportCheckpoint() {
          await writeFile(options.nativeHistoryPath!, 'fixture')
          return { fixture: true }
        },
        async close() {},
      }
    })
    const expected = {
      availableCommands: [
        { name: '$project-skill', description: 'Project description' },
        { name: '$same-name', description: 'Linked copy' },
      ],
    }
    assert.deepEqual(await listWorkspaceSkillCommands(paths, 'codex', f.cwd), expected.availableCommands)
    await driver.open(f)
    assert.deepEqual(events.at(-1), { availableCommands: [] })
    const result = await driver.prompt(input)
    assert.equal(result.stopReason, 'end_turn')
    assert.deepEqual(events.at(-1), expected)
  } finally {
    await f.cleanup()
  }
})

test('advertises the selected agent native skills without an explicit import', async () => {
  const f = await fixture()
  const events: unknown[] = []
  f.sink.event = (kind, data) => { if (kind === 'available_commands_update') events.push(data) }
  const home = join(f.dataDir, 'home')
  const codex = join(home, '.codex')
  const claude = join(home, '.claude')
  const add = async (root: string, name: string, description: string) => {
    const folder = join(root, name)
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nUse this fixture.\n`)
  }
  try {
    await add(join(claude, 'skills'), 'claude-native', 'Claude default')
    await add(join(codex, 'skills'), 'codex-native', 'Codex default')
    await add(join(home, '.agents', 'skills'), 'shared-default', 'Shared default')
    const driver = f.make(async (_agent, options) => {
      assert.deepEqual(options.host?.skills?.map(skill => skill.name).sort(), ['claude-native', 'shared-default'])
      return {
        async stream({ emit }) { emit({ type: 'finish', finishReason: 'stop' }) },
        async exportCheckpoint() {
          await writeFile(options.nativeHistoryPath!, 'fixture')
          return { fixture: true }
        },
        async close() {},
      }
    }, 'claude', { home, codex, claude })
    await driver.open(f)
    const result = await driver.prompt(input)
    assert.equal(result.stopReason, 'end_turn')
    const last = events.at(-1) as { availableCommands: { name: string; description: string }[] }
    assert.deepEqual(last.availableCommands.map(command => command.name).sort(), ['$claude-native', '$shared-default'])
  } finally {
    await f.cleanup()
  }
})

test('permission changes apply to the running turn and pending approvals without cancelling it', async () => {
  const f = await fixture()
  const requests: { signal?: AbortSignal; aborted: boolean; reply(value: unknown): void }[] = []
  const sink: RuntimeSink = {
    ...f.sink,
    request(method, params, signal) {
      if (method !== 'permission.request') return f.sink.request(method, params, signal)
      return new Promise(resolve => {
        const entry = {
          signal, aborted: false,
          reply: (value: unknown) => resolve(value),
        }
        signal?.addEventListener('abort', () => {
          entry.aborted = true
          resolve({ action: 'cancel', option_id: null })
        }, { once: true })
        requests.push(entry)
      })
    },
  }
  const decisions: boolean[] = []
  const policies: (string | undefined)[] = []
  let opened = 0
  const driver = new HarnessDriver('codex', sink, { dataDir: f.dataDir, mcp: {}, environment: {} },
    async (_agent, options, { approve }) => {
      const turn = ++opened
      policies.push(options.host?.policy?.status)
      return {
        async stream({ emit }) {
          emit({ type: 'stream-start' })
          if (turn === 1) {
            decisions.push(await approve({ toolCallId: 'first', toolName: 'Bash', input: { command: 'ls' } }, options.signal))
          } else if (turn === 2) {
            decisions.push(await approve({ toolCallId: 'second', toolName: 'Bash', input: { command: 'ls' } }, options.signal))
            decisions.push(await approve({ toolCallId: 'browser', toolName: 'mcp__linksense_browser__browser_click', input: {} }, options.signal))
            decisions.push(await approve({ toolCallId: 'mcp', toolName: 'mcp__fixture__tool', input: {} }, options.signal))
          } else {
            await driver.configure('mode', 'auto')
            decisions.push(await approve({ toolCallId: 'third', toolName: 'Bash', input: { command: 'ls' } }, options.signal))
          }
          emit({ type: 'finish', finishReason: 'stop' })
        },
        async exportCheckpoint() {
          await writeFile(options.nativeHistoryPath!, 'fixture')
          return { fixture: true }
        },
        async close() {},
      }
    })
  const waitForRequests = async (count: number) => {
    while (requests.length < count) await new Promise(resolve => setTimeout(resolve, 0))
  }
  try {
    await driver.open(f)
    const first = driver.prompt(input)
    await waitForRequests(1)
    assert.equal(policies[0], 'user-approval')
    await driver.configure('mode', 'full-access')
    const firstResult = await first
    assert.ok(firstResult._meta?.checkpointId)
    assert.equal(requests[0].aborted, true, 'the pending card is dismissed when Full access is chosen')
    assert.deepEqual(decisions, [true])
    await driver.commit(firstResult._meta.checkpointId)

    const second = driver.prompt(input)
    await waitForRequests(2)
    assert.equal(policies[1], 'user-approval')
    assert.equal(requests[1].signal?.aborted, false, 'linked MCP tools keep asking even under Full access')
    requests[1].reply({ option_id: 'allow' })
    const secondResult = await second
    assert.ok(secondResult._meta?.checkpointId)
    assert.deepEqual(decisions, [true, true, true, true])
    await driver.commit(secondResult._meta.checkpointId)

    const third = driver.prompt(input)
    await waitForRequests(3)
    assert.equal(requests[2].signal?.aborted, false, 'switching back to Ask makes the next tool ask again')
    requests[2].reply({ option_id: 'deny' })
    await third
    assert.deepEqual(decisions, [true, true, true, true, false])
  } finally {
    await f.cleanup()
  }
})

test('switching to Full access releases a pending in-app browser approval', async () => {
  const f = await fixture()
  let permissionRequests = 0
  const sink: RuntimeSink = {
    ...f.sink,
    request(method, params, signal) {
      if (method !== 'permission.request') return f.sink.request(method, params, signal)
      permissionRequests += 1
      return new Promise(resolve => {
        signal?.addEventListener('abort', () => resolve({ action: 'cancel', option_id: null }), { once: true })
      })
    },
  }
  const decisions: boolean[] = []
  const driver = new HarnessDriver('pi', sink, { dataDir: f.dataDir, mcp: {}, environment: {} },
    async (_agent, options, { approve }) => ({
      async stream({ emit }) {
        decisions.push(await approve({
          toolCallId: 'browser', toolName: 'mcp__linksense_browser__browser_click', input: {},
        }, options.signal))
        emit({ type: 'finish', finishReason: 'stop' })
      },
      async exportCheckpoint() {
        await writeFile(options.nativeHistoryPath!, 'fixture')
        return { fixture: true }
      },
      async close() {},
    }))
  try {
    await driver.open(f)
    const running = driver.prompt(input)
    while (permissionRequests < 1) await new Promise(resolve => setTimeout(resolve, 0))
    await driver.configure('mode', 'full-access')
    const result = await running
    assert.ok(result._meta?.checkpointId)
    assert.deepEqual(decisions, [true])
    await driver.commit(result._meta.checkpointId)
  } finally {
    await f.cleanup()
  }
})

test('every agent exposes full access while keeping linked MCP approval separate', async () => {
  const f = await fixture()
  const choices = () => (f.config() as { id: string; currentValue: string; options: { value: string }[] }[])
    .find(option => option.id === 'mode')
  let permissionRequests = 0
  let silentComputerGrants = 0
  const sink: RuntimeSink = {
    ...f.sink,
    request(method, params, signal) {
      if (method === 'permission.request') {
        if ((params as { full_access?: boolean }).full_access === true) {
          silentComputerGrants += 1
          return Promise.resolve({ option_id: 'allow' })
        }
        permissionRequests += 1
        return Promise.resolve({ option_id: 'deny' })
      }
      return f.sink.request(method, params, signal)
    },
  }
  try {
    for (const agent of ['codex', 'claude', 'pi', 'ai-sdk', 'dsh'] as const) {
      const before = permissionRequests
      const beforeSilentGrants = silentComputerGrants
      const driver = new HarnessDriver(agent, sink, { dataDir: f.dataDir, mcp: {}, environment: {} },
        async (_agent, options, { approve }) => {
          assert.equal(options.host?.policy?.status, 'user-approval')
          assert.equal(await approve({ toolCallId: 'builtin', toolName: 'Bash', input: { command: 'ls' } }, options.signal), true)
          assert.equal(await approve({
            toolCallId: 'browser', toolName: 'mcp__linksense_browser__browser_click', input: {},
          }, options.signal), true)
          assert.equal(await approve({
            toolCallId: 'computer', toolName: 'mcp__linksense_computer__desktop_click', input: { x: 1, y: 2 },
          }, options.signal), true)
          assert.equal(await approve({
            toolCallId: 'tool', toolName: 'mcp__fixture__tool', input: {},
          }, options.signal), false)
          return {
            async stream({ emit }) { emit({ type: 'finish', finishReason: 'stop' }) },
            async exportCheckpoint() {
              await writeFile(options.nativeHistoryPath!, 'fixture')
              return { fixture: true }
            },
            async close() {},
          }
        })
      await driver.open({ ...f, config: { mode: 'full-access' } })
      assert.equal(choices()?.currentValue, 'full-access')
      const result = await driver.prompt(input)
      assert.ok(result._meta?.checkpointId)
      assert.equal(permissionRequests - before, 1, 'only the linked MCP tool asks under Full access')
      assert.equal(silentComputerGrants - beforeSilentGrants, 1, 'Computer Use grants its host permit silently under Full access')
      await driver.commit(result._meta.checkpointId)
      const defaultMode = agent === 'claude' ? 'default' : 'auto'
      await driver.configure('mode', defaultMode)
      assert.equal(choices()?.currentValue, defaultMode)
    }
  } finally {
    await f.cleanup()
  }
})

test('read-only changes wait for the next tool set and report the effective turn mode', async () => {
  const f = await fixture()
  const modes: unknown[] = []
  let prompts = 0
  let opened = 0
  const sink: RuntimeSink = {
    ...f.sink,
    event(kind, data) {
      if (kind === 'turn.permission-mode') modes.push(data)
    },
    request(method, params, signal) {
      if (method !== 'permission.request') return f.sink.request(method, params, signal)
      prompts += 1
      return Promise.resolve({ option_id: 'deny' })
    },
  }
  const driver = new HarnessDriver('codex', sink, { dataDir: f.dataDir, mcp: {}, environment: {} },
    async (_agent, options, { approve }) => {
      const turn = ++opened
      return {
        async stream({ emit }) {
          assert.equal(options.collaborationMode, turn === 2 ? 'plan' : 'default')
          if (turn === 1) await driver.configure('mode', 'read-only')
          if (turn === 2) await driver.configure('mode', 'full-access')
          const allowed = await approve({
            toolCallId: 'read', toolName: 'Read', input: { path: 'README.md' },
          }, options.signal)
          assert.equal(allowed, turn !== 2)
          emit({ type: 'finish', finishReason: 'stop' })
        },
        async exportCheckpoint() {
          await writeFile(options.nativeHistoryPath!, 'fixture')
          return { fixture: true }
        },
        async close() {},
      }
    })
  try {
    await driver.open({ ...f, config: { mode: 'full-access' } })
    for (let turn = 0; turn < 3; turn++) {
      const result = await driver.prompt(input)
      assert.ok(result._meta?.checkpointId)
      await driver.commit(result._meta.checkpointId)
    }
    assert.deepEqual(modes, ['full-access', 'read-only', 'full-access'])
    assert.equal(prompts, 1)
  } finally {
    await f.cleanup()
  }
})

test('a pending writable approval stays manual when read-only is chosen for the next turn', async () => {
  const f = await fixture()
  const pending = Promise.withResolvers<{ signal?: AbortSignal; decide: (value: unknown) => void }>()
  const answer = Promise.withResolvers<unknown>()
  const sink: RuntimeSink = {
    ...f.sink,
    request(method, params, signal) {
      if (method !== 'permission.request') return f.sink.request(method, params, signal)
      pending.resolve({ signal, decide: answer.resolve })
      return answer.promise
    },
  }
  const driver = new HarnessDriver('codex', sink, { dataDir: f.dataDir, mcp: {}, environment: {} },
    async (_agent, options, { approve }) => ({
      async stream({ emit }) {
        assert.equal(options.collaborationMode, 'default')
        assert.equal(await approve({ toolCallId: 'write', toolName: 'Write', input: {} }, options.signal), false)
        emit({ type: 'finish', finishReason: 'stop' })
      },
      async exportCheckpoint() {
        await writeFile(options.nativeHistoryPath!, 'fixture')
        return { fixture: true }
      },
      async close() {},
    }))
  try {
    await driver.open(f)
    const turn = driver.prompt(input)
    const request = await Promise.race([pending.promise, turn.then(() => { throw new Error('Turn ended without approval') })])
    await driver.configure('mode', 'read-only')
    assert.equal(request.signal?.aborted, false)
    request.decide({ option_id: 'deny' })
    assert.ok((await turn)._meta?.checkpointId)
  } finally {
    answer.resolve({ option_id: 'deny' })
    await f.cleanup()
  }
})

test('separates upstream rate limits from opaque turn failures', async () => {
  const f = await fixture()
  const failing = (message: string) => f.make(async () => ({
    async stream() {
      throw new Error(message)
    },
    async exportCheckpoint() {
      return { fixture: true }
    },
    async close() {},
  }))
  try {
    // Claude Code retries a 429 with backoff, then rejects with the gateway's Anthropic error text.
    const limited = failing('API Error: Request rejected (429) · OpenCode Go: Free usage limit reached. '
      + 'Free models work in OpenCode; subscribe to OpenCode Go to keep going (reset after 15m40s)')
    await limited.open(f)
    await assert.rejects(limited.prompt(input), error => {
      assert.match((error as Error).message, /^MODEL_PROVIDER_RATE_LIMITED\nAPI Error: Request rejected \(429\)/u)
      assert.match((error as Error).message, /Free usage limit reached/u)
      return true
    })

    const throttled = failing('Too Many Requests: rate limit exceeded')
    await throttled.open(f)
    await assert.rejects(throttled.prompt(input), error => {
      assert.match((error as Error).message, /^MODEL_PROVIDER_RATE_LIMITED\nToo Many Requests/u)
      return true
    })

    const quota = failing('insufficient_quota: quota exceeded')
    await quota.open(f)
    await assert.rejects(quota.prompt(input), error => {
      assert.match((error as Error).message, /^MODEL_PROVIDER_RATE_LIMITED\ninsufficient_quota/u)
      return true
    })

    const denied = failing('API Error: 401 Incorrect API key provided')
    await denied.open(f)
    await assert.rejects(denied.prompt(input), { message: 'MODEL_PROVIDER_AUTHENTICATION_FAILED\nAPI Error: 401 Incorrect API key provided' })

    const structured = failing('HARNESS_TURN_FAILED\nrequest rejected ' + local.apiKey)
    await structured.open(f)
    await assert.rejects(structured.prompt(input), { message: 'HARNESS_TURN_FAILED\nrequest rejected [redacted]' })

    const generic = failing('socket hang up')
    await generic.open(f)
    await assert.rejects(generic.prompt(input), error => {
      assert.equal((error as Error).message, 'HARNESS_TURN_FAILED\nsocket hang up')
      return true
    })
  } finally {
    await f.cleanup()
  }
})

test('a diagnostic timeout preserves the SDK error and its cause without replaying the request', async () => {
  const f = await fixture()
  let attempts = 0
  const driver = new HarnessDriver('codex', f.sink, {
    dataDir: f.dataDir, mcp: {}, environment: {},
    openProviderTurn: async () => ({
      token: 't'.repeat(43),
      async release() { throw new DOMException('Timeout', 'TimeoutError') },
    }),
  }, async () => ({
    async stream() {
      attempts++
      throw new Error('SDK rejected request', { cause: new Error('Invalid field on line 401') })
    },
    async exportCheckpoint() { throw new Error('Unexpected checkpoint') },
    async close() {},
  }))
  try {
    await driver.open(f)
    await assert.rejects(driver.prompt(input), {
      message: 'HARNESS_TURN_FAILED\nSDK rejected request\nCaused by: Invalid field on line 401',
    })
    assert.equal(attempts, 1)
  } finally {
    await f.cleanup()
  }
})
