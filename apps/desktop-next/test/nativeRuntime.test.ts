import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { JsonRpcProcess } from '../src/main/runtime/json-rpc.ts'
import { CodexDriver, providerModelChoices } from '../src/main/runtime/codex.ts'
import { ClaudeDriver, claudeModelChoices, claudeProviderEnvironment } from '../src/main/runtime/claude.ts'
import { childAgents } from '../src/renderer/src/runtimePresentation.ts'
import { array, object, questionForm, type RuntimeSink } from '../src/main/runtime/protocol.ts'
import type { Part } from '../src/shared/protocol.ts'
import type { ObjectValue } from '../src/main/runtime/protocol.ts'

function harness() {
  const parts = new Map<string, Part>(),
    events: { type: string; data: unknown }[] = [],
    requests: unknown[] = [],
    configs: unknown[][] = []
  const sink: RuntimeSink = {
    part: (k, p) => parts.set(k, p),
    event: (type, data) => events.push({ type, data }),
    config: (options) => { configs.push(options) },
    request: async (m, p) => {
      requests.push({ m, p })
      return {
        action: 'accept',
        content: { q: 'Custom answer' },
        option_id: '0',
      }
    },
  }
  return { parts, events, requests, configs, sink }
}
test('full duplex RPC dispatches server requests even when their IDs collide with client requests', async () => {
  const received: unknown[] = []
  const source = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.method){console.log(JSON.stringify({id:m.id,method:'approval',params:{}}));console.log(JSON.stringify({method:'progress',params:{}}));console.log(JSON.stringify({id:m.id,result:{ok:true}}))}})`
  const rpc = new JsonRpcProcess(
    process.execPath,
    ['-e', source],
    (m) => received.push(m),
    () => {},
  )
  try {
    assert.deepEqual(await rpc.request('go'), { ok: true })
    assert.equal(received.length, 2)
  } finally {
    rpc.close()
  }
})
test('Codex reconciles streaming text with authoritative completion and preserves phase', () => {
  const h = harness(),
    driver = new CodexDriver(h.sink)
  const receive = (
    driver as unknown as { receive: (m: unknown) => void }
  ).receive.bind(driver)
  receive({
    method: 'item/started',
    params: {
      item: { id: 'a', type: 'agentMessage', text: '', phase: 'commentary' },
    },
  })
  receive({
    method: 'item/agentMessage/delta',
    params: { itemId: 'a', delta: 'Partial' },
  })
  receive({
    method: 'item/completed',
    params: {
      item: {
        id: 'a',
        type: 'agentMessage',
        text: 'Final',
        phase: 'final_answer',
      },
    },
  })
  assert.equal(h.parts.size, 1)
  assert.deepEqual(h.parts.get('a'), {
    type: 'text',
    text: 'Final',
    message_id: 'a',
    _meta: { codex: { phase: 'final_answer' } },
  })
  assert.equal(h.events.filter((e) => e.type === 'provider.raw').length, 3)
  receive({
    method: 'item/completed',
    params: { item: { id: 'new', type: 'futureProviderItem', value: 42 } },
  })
  assert.ok(h.events.some((e) => e.type === 'provider.unknown'))
})

test('Codex reports output from the active reply and ignores duplicate snapshots', async () => {
  const h = harness()
  const driver = new CodexDriver(h.sink)
  const runtime = driver as unknown as {
    threadId: string
    rpc: { request(): Promise<unknown> }
    receive(message: unknown): void
  }
  runtime.threadId = 'thread'
  runtime.rpc = { request: async () => ({ turn: { id: 'turn' } }) }
  const completion = driver.prompt([{ type: 'text', text: 'Test' }])
  const receive = (method: string, params: ObjectValue) =>
    runtime.receive({ method, params: { threadId: 'thread', ...params } })
  receive('turn/started', { turn: { id: 'turn' } })
  receive('thread/tokenUsage/updated', { turnId: 'previous', tokenUsage: { last: { outputTokens: 17 }, total: { outputTokens: 30 } } })
  receive('item/agentMessage/delta', { turnId: 'turn', itemId: 'output', delta: 'Actual content' })
  const usage = { turnId: 'turn', tokenUsage: { last: { outputTokens: 20 }, total: { outputTokens: 50 } } }
  receive('thread/tokenUsage/updated', usage)
  receive('thread/tokenUsage/updated', usage)
  receive('turn/completed', { turn: { id: 'turn', status: 'completed' } })
  await completion
  assert.deepEqual(h.events.filter(event => event.type === 'model.output.tokens').map(event => event.data),
    [{ outputTokens: 20 }])
})

test('Codex steers only a live turn, without restarting or interrupting it', async () => {
  const { sink } = harness()
  const driver = new CodexDriver(sink)
  const calls: { method: string; params: unknown }[] = []
  let accepted = 'current'
  const runtime = driver as unknown as {
    threadId: string
    rpc: { request(method: string, params: unknown): Promise<unknown> }
    receive(message: unknown): void
  }
  runtime.threadId = 'thread'
  runtime.rpc = {
    async request(method, params) {
      calls.push({ method, params })
      if (method === 'turn/start') return { turn: { id: 'current' } }
      return { turnId: accepted }
    },
  }
  await assert.rejects(driver.steer('idle'))
  const completion = driver.prompt([{ type: 'text', text: 'original' }])
  await assert.rejects(driver.steer('   '))
  await driver.steer('Use the latest file')
  assert.deepEqual(calls.map(call => call.method), ['turn/start', 'turn/steer'])
  assert.deepEqual(calls[1].params, {
    threadId: 'thread',
    expectedTurnId: 'current',
    input: [{ type: 'text', text: 'Use the latest file' }],
  })
  accepted = 'different'
  await assert.rejects(driver.steer('do not replay'))
  runtime.receive({
    method: 'turn/completed',
    params: { threadId: 'thread', turn: { id: 'current', status: 'completed' } },
  })
  assert.deepEqual(await completion, { stopReason: 'end_turn' })
  await assert.rejects(driver.steer('late'))
  assert.deepEqual(calls.map(call => call.method), ['turn/start', 'turn/steer', 'turn/steer'])
})

function runningCodex(liveStatus: 'applied' | 'targetUnavailable' | 'unsupported' = 'applied') {
  const { sink, configs } = harness()
  const driver = new CodexDriver(sink)
  const calls: { method: string; params: ObjectValue }[] = []
  let count = 0
  const runtime = driver as unknown as {
    threadId: string
    values: ObjectValue
    defaultPolicy: ObjectValue
    models: ObjectValue[]
    rpc: { request(method: string, params: ObjectValue): Promise<ObjectValue> }
    receive(message: unknown): void
  }
  runtime.threadId = 'thread'
  runtime.values = { model: 'deepseek', thought_level: 'high', mode: 'auto' }
  runtime.models = [
    { id: 'deepseek', supportedReasoningEfforts: [{ reasoningEffort: 'high' }], defaultReasoningEffort: 'high' },
    { id: 'gpt', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'low' }], defaultReasoningEffort: 'medium' },
  ]
  runtime.rpc = {
    async request(method, params) {
      calls.push({ method, params })
      if (method === 'turn/start') return { turn: { id: 'turn-' + ++count } }
      if (method === 'turn/settings/update' && liveStatus === 'unsupported') throw new Error('This live update is unavailable')
      return { status: liveStatus }
    },
  }
  return {
    calls, configs, driver, runtime,
    finish() {
      runtime.receive({
        method: 'turn/completed',
        params: { threadId: 'thread', turn: { id: 'turn-' + count, status: 'completed' } },
      })
    },
  }
}

test('Codex only advertises explicit permission modes and preserves a resumed thread’s inherited policy', async () => {
  const { calls, configs, driver, finish, runtime } = runningCodex()
  const workspacePolicy = { type: 'workspaceWrite', writableRoots: ['/fixture'], networkAccess: false }
  runtime.defaultPolicy = { approvalPolicy: 'on-request', sandboxPolicy: workspacePolicy }
  await driver.configure('mode', 'provider-default')
  const mode = configs.at(-1)?.map(object).find(option => option.id === 'mode')
  assert.equal(mode?.currentValue, 'auto')
  assert.deepEqual(array(mode?.options).map(option => option.value), ['read-only', 'auto', 'full-access'])
  const first = driver.prompt([])
  assert.deepEqual(calls.at(-1)?.params.sandboxPolicy, workspacePolicy)
  assert.equal(calls.at(-1)?.params.approvalPolicy, 'on-request')
  finish()
  await first

  runtime.defaultPolicy = { approvalPolicy: 'never', sandboxPolicy: { type: 'externalSandbox' } }
  await driver.configure('mode', 'provider-default')
  assert.equal(configs.at(-1)?.map(object).find(option => option.id === 'mode')?.currentValue, 'provider-default')
})

test('Codex publishes the selected model and its effort during the same turn and keeps new permissions for the next turn', async () => {
  const { driver, calls, finish } = runningCodex()
  const prompt = [{ type: 'text', text: 'Start' }]
  const first = driver.prompt(prompt)
  // A change made before turn/start has been acknowledged must use its exact ID.
  await driver.configure('model', 'gpt')
  await driver.configure('thought_level', 'low')
  await driver.configure('mode', 'full-access')
  assert.deepEqual(calls.slice(1), [
    { method: 'turn/settings/update', params: { threadId: 'thread', turnId: 'turn-1', model: 'gpt', effort: 'medium' } },
    { method: 'turn/settings/update', params: { threadId: 'thread', turnId: 'turn-1', model: 'gpt', effort: 'low' } },
  ])
  assert.equal(calls[0].params.model, 'deepseek')
  assert.equal(calls[0].params.approvalPolicy, 'on-request')
  finish()
  await first
  const second = driver.prompt(prompt)
  assert.deepEqual(calls.at(-1)?.params, {
    threadId: 'thread', input: prompt,
    model: 'gpt', effort: 'low', approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' },
  })
  finish()
  await second
})

test('a rejected or completed live Codex target still uses the valid selection on the next turn', async () => {
  for (const status of ['unsupported', 'targetUnavailable'] as const) {
    const { driver, calls, finish } = runningCodex(status)
    const first = driver.prompt([])
    await assert.rejects(driver.configure('model', 'unlisted'), /Unknown Codex model/)
    await driver.configure('model', 'gpt')
    assert.equal(calls.length, 2)
    finish()
    await first
    const second = driver.prompt([])
    assert.equal(calls.at(-1)?.params.model, 'gpt')
    assert.equal(calls.at(-1)?.params.effort, 'medium')
    finish()
    await second
  }
})

test('Claude changes model, effort and permission mode on the current streaming query', async () => {
  const h = harness()
  const driver = new ClaudeDriver(h.sink)
  const calls: unknown[][] = []
  const d = driver as unknown as {
    sdk: unknown
    values: ObjectValue
    models: ObjectValue[]
    consume(): Promise<void>
  }
  d.values = { model: 'sonnet' }
  d.models = [
    { value: 'sonnet', displayName: 'Sonnet', supportedEffortLevels: ['medium'] },
    { value: 'opus', displayName: 'Opus', supportedEffortLevels: ['medium', 'high'] },
  ]
  d.sdk = {
    async setModel(value: unknown) { calls.push(['model', value]) },
    async applyFlagSettings(value: unknown) { calls.push(['settings', value]) },
    async setPermissionMode(value: unknown) { calls.push(['permission', value]) },
    async *[Symbol.asyncIterator]() { yield { type: 'result', subtype: 'success' } },
  }
  const first = driver.prompt([{ type: 'text', text: 'Start' }])
  await driver.configure('model', 'opus')
  await driver.configure('thought_level', 'high')
  await driver.configure('mode', 'read-only')
  const mode = h.configs.at(-1)?.map(object).find(option => option.id === 'mode')
  assert.equal(mode?.currentValue, 'read-only')
  assert.deepEqual(array(mode?.options).map(option => option.value), ['read-only', 'default', 'full-access'])
  await driver.configure('mode', 'full-access')
  assert.deepEqual(calls, [
    ['model', 'opus'],
    ['settings', { effortLevel: 'high', env: { CLAUDE_CODE_EFFORT_LEVEL: '' } }],
    ['permission', 'plan'], ['permission', 'bypassPermissions'],
  ])
  await d.consume()
  assert.equal((await first).stopReason, 'end_turn')
})

test('Claude requires an injected provider even without a data directory or an existing login', async () => {
  for (const source of [null, { error: 'MODEL_PROVIDER_MODEL_MISSING' }]) {
    const h = harness()
    h.sink.request = async () => source
    const driver = new ClaudeDriver(h.sink, { LINKSENSE_CLAUDE_BIN: process.execPath })
    try {
      await assert.rejects(driver.open({ cwd: process.cwd() }), {
        message: source?.error ?? 'MODEL_PROVIDER_INCOMPATIBLE',
      })
    } finally {
      driver.close()
    }
  }
})

test('Claude only advertises injected models even when a CLI alias collides or omits a custom model', () => {
  const models = claudeModelChoices([
    { value: 'sonnet', resolvedModel: 'team', displayName: 'Native alias', description: '', supportedEffortLevels: ['high'] },
    { value: 'native', displayName: 'Built in', description: '' },
  ], [
    { id: 'team', name: 'Team' }, { id: 'sonnet', name: 'Gateway Sonnet' }, { id: 'extra', name: 'Extra' },
  ])
  assert.deepEqual(models.map(model => [model.value, model.displayName, model.supportedEffortLevels]), [
    ['team', 'Team', ['high']], ['sonnet', 'Gateway Sonnet', undefined], ['extra', 'Extra', undefined],
  ])
})

test('Claude rejects a missing gateway token and keeps the application home', () => {
  const provider = {
    providerId: 'team', name: 'Team', protocol: 'anthropic-messages' as const, baseUrl: 'http://127.0.0.1:4321/v1',
    apiKey: 'test-only', defaultModel: 'first', models: [{ id: 'first', name: 'First' }],
  }
  const home = { HOME: '/app/home', CLAUDE_CONFIG_DIR: '/app/home/.claude' }
  const env = claudeProviderEnvironment(provider, 'first', home)
  assert.equal(env.HOME, home.HOME)
  assert.equal(env.CLAUDE_CONFIG_DIR, home.CLAUDE_CONFIG_DIR)
  assert.equal(env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'first')
  const aliases = claudeProviderEnvironment({
    ...provider, models: [...provider.models, { id: 'sonnet', name: 'Gateway Sonnet' }],
  }, 'first', home)
  assert.equal(aliases.ANTHROPIC_DEFAULT_SONNET_MODEL, 'sonnet')
  assert.equal(aliases.ANTHROPIC_DEFAULT_OPUS_MODEL, 'first')
  assert.throws(() => claudeProviderEnvironment({ ...provider, apiKey: '' }, 'first', home), /MODEL_PROVIDER_INCOMPATIBLE/)
})

test('Claude exposes all model effort levels and overrides an inherited effort only for the session', async () => {
  const h = harness()
  const driver = new ClaudeDriver(h.sink, { CLAUDE_CODE_EFFORT_LEVEL: 'max' })
  const d = driver as unknown as {
    sdk: unknown
    values: ObjectValue
    models: ObjectValue[]
    readSelection(): Promise<void>
    emitConfig(): void
  }
  d.models = [{ value: 'provider/model', displayName: 'Provider model', supportedEffortLevels: ['low', 'high', 'max'] }]
  const updates: unknown[] = []
  let inherited = 'max'
  let chosen = 'high'
  let lockedByPolicy = false
  d.sdk = {
    async getSettings() {
      return {
        applied: { model: 'provider/model', effort: inherited || chosen },
        effective: { env: { CLAUDE_CODE_EFFORT_LEVEL: inherited } },
      }
    },
    async applyFlagSettings(patch: { effortLevel: string; env?: { CLAUDE_CODE_EFFORT_LEVEL?: string } }) {
      updates.push(patch)
      if (!lockedByPolicy) inherited = patch.env?.CLAUDE_CODE_EFFORT_LEVEL ?? inherited
      chosen = patch.effortLevel
    },
  }
  await d.readSelection()
  d.emitConfig()
  const effort = () => h.configs.at(-1)?.map(object).find(option => option.id === 'thought_level')
  assert.deepEqual(array(effort()?.options).map(option => option.value), ['low', 'high', 'max'])
  assert.equal(effort()?.currentValue, 'max')
  await driver.configure('thought_level', 'low')
  assert.equal(effort()?.currentValue, 'low')
  await driver.configure('thought_level', 'high')
  assert.equal(effort()?.currentValue, 'high')
  assert.deepEqual(updates, [
    { effortLevel: 'low', env: { CLAUDE_CODE_EFFORT_LEVEL: '' } },
    { effortLevel: 'high', env: { CLAUDE_CODE_EFFORT_LEVEL: '' } },
  ])
  await assert.rejects(driver.configure('thought_level', 'xhigh'), /Unsupported reasoning effort/)
  assert.equal(updates.length, 2)
  lockedByPolicy = true
  inherited = 'max'
  await assert.rejects(driver.configure('thought_level', 'low'), /CLAUDE_EFFORT_NOT_APPLIED/)
  assert.equal(effort()?.currentValue, 'max')
})

test('Codex collaboration counts actual child threads, not the spawn/wait tool calls', () => {
  const h = harness(),
    driver = new CodexDriver(h.sink)
  const d = driver as unknown as { receive(m: unknown): void }
  d.receive({
    method: 'item/completed',
    params: {
      item: {
        id: 'spawn-call',
        type: 'collabAgentToolCall',
        senderThreadId: 'root',
        receiverThreadIds: ['child'],
        agentsStates: { child: { status: 'running', message: null } },
      },
    },
  })
  d.receive({
    method: 'item/completed',
    params: {
      item: {
        id: 'wait-call',
        type: 'collabAgentToolCall',
        senderThreadId: 'root',
        receiverThreadIds: ['child'],
        agentsStates: { child: { status: 'completed', message: 'Done' } },
      },
    },
  })
  const children = childAgents(
    h.events.map((e) => ({ type: 'event', kind: e.type, data: e.data })),
  )
  assert.equal(children.length, 1)
  assert.equal(children[0].id, 'child')
  assert.equal(children[0].status, 'completed')
})
test('Codex requestUserInput replies use the official answer map', async () => {
  const h = harness(),
    driver = new CodexDriver(h.sink),
    replies: unknown[] = []
  const d = driver as unknown as {
    rpc: { send(m: unknown): void }
    request(m: unknown): Promise<void>
  }
  d.rpc = { send: (m) => replies.push(m) }
  await d.request({
    id: 9,
    method: 'item/tool/requestUserInput',
    params: { questions: [{ id: 'q', question: 'Choose' }] },
  })
  assert.deepEqual(replies, [
    { id: 9, result: { answers: { q: { answers: ['Custom answer'] } } } },
  ])
})
test('Codex approvals join pending file details and preserve every decision on reply', async () => {
  const decisions = ['accept', 'acceptForSession', 'decline', 'cancel', { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['pnpm', 'test'] } }]
  for (const [index, decision] of decisions.entries()) {
    const h = harness(), replies: unknown[] = []
    let payload: Record<string, unknown> = {}
    h.sink.request = async (_method, params) => { payload = params as Record<string, unknown>; return { option_id: String(index) } }
    const driver = new CodexDriver(h.sink)
    const d = driver as unknown as { rpc: { send(m: unknown): void }; receive(m: unknown): void; request(m: unknown): Promise<void> }
    d.rpc = { send: m => replies.push(m) }
    d.receive({ method: 'item/started', params: { item: { id: 'change', type: 'fileChange', changes: [{ path: '/project/report.md', diff: '+# Report' }] } } })
    await d.request({ id: 40, method: 'item/fileChange/requestApproval', params: { itemId: 'change', availableDecisions: decisions } })
    assert.deepEqual(replies, [{ id: 40, result: { decision } }])
    assert.equal(payload.title, 'Allow changes to report.md?')
    assert.deepEqual((payload.details as { files: unknown }).files, [{ path: '/project/report.md', diff: '+# Report' }])
  }
})
test('Codex invalid or unsupported approval responses fail closed', async () => {
  for (const option_id of [null, '', ' ', '-1', '999', '0.0', '0']) {
    const h = harness(), replies: unknown[] = []
    h.sink.request = async () => ({ option_id })
    const d = new CodexDriver(h.sink) as unknown as { rpc: { send(m: unknown): void }; request(m: unknown): Promise<void> }
    d.rpc = { send: m => replies.push(m) }
    await d.request({ id: 41, method: 'item/commandExecution/requestApproval', params: { availableDecisions: [{ futureGrant: {} }] } })
    assert.deepEqual(replies, [{ id: 41, result: { decision: 'cancel' } }])
  }
})
test('unknown native requests fail explicitly, never fabricate successful results', async () => {
  const h = harness(),
    driver = new CodexDriver(h.sink),
    replies: unknown[] = []
  const d = driver as unknown as {
    rpc: { send(m: unknown): void }
    request(m: unknown): Promise<void>
  }
  d.rpc = { send: (m) => replies.push(m) }
  await d.request({ id: 9, method: 'future/tool', params: {} })
  assert.equal((replies[0] as { error: { code: number } }).error.code, -32601)
  assert.ok(h.events.some((e) => e.type === 'provider.unknown'))
})
test('provider process exit rejects subsequent requests instead of hanging', async () => {
  let finish!: () => void
  const exited = new Promise<void>((resolve) => {
    finish = resolve
  })
  const rpc = new JsonRpcProcess(
    process.execPath,
    ['-e', 'process.exit(7)'],
    () => {},
    () => finish(),
  )
  await exited
  await assert.rejects(rpc.request('next'), /Provider exited/)
  rpc.close()
})
test('Claude background shell tasks are not counted as child Agents', async () => {
  const h = harness(),
    driver = new ClaudeDriver(h.sink)
  const d = driver as unknown as {
    sdk: AsyncIterable<unknown>
    consume(): Promise<void>
  }
  d.sdk = {
    async *[Symbol.asyncIterator]() {
      yield {
        type: 'system',
        subtype: 'task_started',
        task_id: 'bash',
        task_type: 'local_bash',
        description: 'Build',
      }
      yield {
        type: 'system',
        subtype: 'task_started',
        task_id: 'agent',
        task_type: 'local_agent',
        tool_use_id: 'tool',
        description: 'Review',
      }
      yield {
        type: 'system',
        subtype: 'task_updated',
        task_id: 'agent',
        patch: { status: 'completed' },
      }
    },
  }
  await d.consume()
  assert.ok(h.events.some((e) => e.type === 'task.updated'))
  const children = childAgents(
    h.events.map((e) => ({ type: 'event', kind: e.type, data: e.data })),
  )
  assert.equal(children.length, 1)
  assert.equal(children[0].id, 'tool')
  assert.equal(children[0].status, 'completed')
})
test('Claude results trigger one native context summary without waiting for it to resolve', async () => {
  const h = harness()
  const driver = new ClaudeDriver(h.sink)
  const reading = Promise.withResolvers<unknown>()
  const endStream = Promise.withResolvers<void>()
  const detailModes: string[] = []
  const d = driver as unknown as {
    sdk: AsyncIterable<unknown> & { getContextUsage(options: { detail: string }): Promise<unknown> }
    consume(): Promise<void>
  }
  d.sdk = {
    getContextUsage(options) {
      detailModes.push(options.detail)
      return reading.promise
    },
    async *[Symbol.asyncIterator]() {
      yield { type: 'stream_event', event: { type: 'message_start', message: { id: 'first', usage: { output_tokens: 1 } } } }
      yield { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 5, estimated_tokens_delta: 5 }
      yield { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi.' } } }
      yield { type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 9 } } }
      yield { type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 9 } } }
      yield { type: 'stream_event', event: { type: 'message_stop' } }
      yield { type: 'assistant', message: { id: 'first', content: [{ type: 'text', text: 'Hi.' }] } }
      yield { type: 'stream_event', event: { type: 'message_start', message: { id: 'second' } } }
      yield { type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 5 } } }
      yield { type: 'stream_event', event: { type: 'message_stop' } }
      yield { type: 'result', usage: { input_tokens: 52 }, modelUsage: { sonnet: { inputTokens: 52 } } }
      await endStream.promise
    },
  }
  const result = driver.prompt([{ type: 'text', text: 'Hi' }])
  const stream = d.consume()
  try {
    assert.deepEqual(await result, {
      stopReason: 'end_turn',
      _meta: { usage: { input_tokens: 52 }, modelUsage: { sonnet: { inputTokens: 52 } } },
    })
    assert.deepEqual(detailModes, ['summary'])
    assert.deepEqual(h.events.filter(event => event.type === 'model.output.tokens').map(event => event.data),
      [{ outputTokens: 9 }, { outputTokens: 14 }])
    assert.deepEqual(h.events.filter(event => event.type === 'model.thinking.tokens').map(event => event.data),
      [{ estimatedTokens: 5 }])
    assert.equal(h.events.some(event => event.type === 'context.usage'), false)
    reading.resolve({ totalTokens: 1000, rawMaxTokens: 200_000, categories: [{ name: 'system prompt' }] })
    await setImmediate()
    const updates = h.events.filter(event => event.type === 'context.usage')
    assert.deepEqual(updates, [{ type: 'context.usage', data: { usedTokens: 1000, modelContextWindow: 200_000 } }])
  } finally {
    endStream.resolve()
    await stream
  }
})

test('Claude ignores context reports overtaken by a new turn or returned after the deadline', async t => {
  const h = harness()
  const driver = new ClaudeDriver(h.sink)
  const firstReading = Promise.withResolvers<unknown>()
  const secondReading = Promise.withResolvers<unknown>()
  const finishSecond = Promise.withResolvers<void>()
  const endStream = Promise.withResolvers<void>()
  const d = driver as unknown as {
    sdk: AsyncIterable<unknown> & { getContextUsage(): Promise<unknown> }
    consume(): Promise<void>
  }
  let now = 10
  let requests = 0
  t.mock.method(performance, 'now', () => now)
  d.sdk = {
    getContextUsage() {
      requests++
      return requests === 1 ? firstReading.promise : secondReading.promise
    },
    async *[Symbol.asyncIterator]() {
      yield { type: 'result' }
      await finishSecond.promise
      yield { type: 'result' }
      await endStream.promise
    },
  }
  const first = driver.prompt([{ type: 'text', text: 'first' }])
  const stream = d.consume()
  try {
    await first
    const second = driver.prompt([{ type: 'text', text: 'second' }])
    firstReading.resolve({ totalTokens: 1000, rawMaxTokens: 200_000 })
    await setImmediate()
    assert.equal(h.events.some(event => event.type === 'context.usage'), false)
    finishSecond.resolve()
    await second
    assert.equal(requests, 2)
    now += 10_000
    secondReading.resolve({ totalTokens: 2000, rawMaxTokens: 200_000 })
    await setImmediate()
    assert.equal(h.events.some(event => event.type === 'context.usage'), false)
  } finally {
    finishSecond.resolve()
    endStream.resolve()
    await stream
  }
})

test('Claude samples the latest completed turn when a resume summary is still in flight', async () => {
  const h = harness()
  const driver = new ClaudeDriver(h.sink)
  const resume = Promise.withResolvers<unknown>()
  const latest = Promise.withResolvers<unknown>()
  const finishSecond = Promise.withResolvers<void>()
  const endStream = Promise.withResolvers<void>()
  const d = driver as unknown as {
    sdk: AsyncIterable<unknown> & { getContextUsage(): Promise<unknown> }
    sampleContextUsage(): void
    consume(): Promise<void>
  }
  let requests = 0
  d.sdk = {
    getContextUsage() {
      return ++requests === 1 ? resume.promise : latest.promise
    },
    async *[Symbol.asyncIterator]() {
      yield { type: 'result' }
      await finishSecond.promise
      yield { type: 'result' }
      await endStream.promise
    },
  }
  d.sampleContextUsage()
  await setImmediate()
  const first = driver.prompt([{ type: 'text', text: 'first' }])
  const stream = d.consume()
  try {
    await first
    const second = driver.prompt([{ type: 'text', text: 'second' }])
    finishSecond.resolve()
    await second
    assert.equal(requests, 1, 'only one context request can be active')
    resume.resolve({ totalTokens: 100, rawMaxTokens: 200_000 })
    await setImmediate()
    assert.equal(requests, 2, 'the latest successful turn requests a fresh sample')
    latest.resolve({ totalTokens: 300, rawMaxTokens: 200_000 })
    await setImmediate()
    assert.deepEqual(h.events.filter(event => event.type === 'context.usage'), [
      { type: 'context.usage', data: { usedTokens: 300, modelContextWindow: 200_000 } },
    ])
  } finally {
    finishSecond.resolve()
    endStream.resolve()
    await stream
  }
})

test('Claude applies and resets the per-session compaction window while keeping the explicit effort', async () => {
  const h = harness()
  const driver = new ClaudeDriver(h.sink)
  const flags: unknown[] = []
  const d = driver as unknown as {
    canSetAutoCompact: boolean
    explicitEffort: boolean
    sdk: { applyFlagSettings(settings: unknown): Promise<void>; getContextUsage(): Promise<unknown> }
  }
  d.canSetAutoCompact = true
  d.explicitEffort = true
  d.sdk = {
    async applyFlagSettings(settings) { flags.push(settings) },
    async getContextUsage() {
      return { totalTokens: 50_000, rawMaxTokens: 300_000, isAutoCompactEnabled: true, autoCompactThreshold: 267_000 }
    },
  }
  await driver.configure('auto_compact_window', '300000')
  await setImmediate()
  assert.deepEqual(flags[0], { env: { CLAUDE_CODE_EFFORT_LEVEL: '', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300000' } })
  const setting = h.configs.at(-1)?.find(option => object(option).id === 'auto_compact_window')
  assert.equal(object(setting).currentValue, '300000')
  assert.equal(h.events.some(event => event.type === 'context.usage'), true)
  await driver.configure('auto_compact_window', 'auto')
  assert.deepEqual(flags[1], { env: { CLAUDE_CODE_EFFORT_LEVEL: '', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '' } })
  await assert.rejects(driver.configure('auto_compact_window', '0'), /CONTEXT_COMPACTION_UNAVAILABLE/)
  d.canSetAutoCompact = false
  await assert.rejects(driver.configure('auto_compact_window', '300000'), /CONTEXT_COMPACTION_UNAVAILABLE/)
  assert.equal(flags.length, 2)
})

test('Claude compact uses the native slash-command path', async () => {
  const h = harness()
  const driver = new ClaudeDriver(h.sink)
  const calls: unknown[] = []
  const runtime = driver as unknown as { prompt(input: unknown[]): Promise<unknown> }
  runtime.prompt = async input => {
    calls.push(input)
    return { stopReason: 'end_turn' }
  }
  await driver.command('compact', 'keep decisions')
  assert.deepEqual(calls, [[{ type: 'text', text: '/compact keep decisions' }]])
  await assert.rejects(driver.command('clear', ''), /COMMAND_UNAVAILABLE/)
})

test('Claude renders native local command output in the active reply', async () => {
  const h = harness()
  const driver = new ClaudeDriver(h.sink)
  const runtime = driver as unknown as {
    sdk: AsyncIterable<unknown>
    pending: { resolve: (value: unknown) => void; reject: (error: Error) => void } | null
    consume(): Promise<void>
  }
  runtime.pending = { resolve: () => {}, reject: () => {} }
  runtime.sdk = {
    async *[Symbol.asyncIterator]() {
      yield {
        type: 'system', subtype: 'local_command_output',
        content: 'Usage summary', uuid: 'local-1', session_id: 'session',
      }
      yield {
        type: 'result', subtype: 'success', is_error: false,
        usage: {}, modelUsage: {},
      }
    },
  }
  await runtime.consume()
  assert.deepEqual([...h.parts.values()].find(part => part.type === 'text'), {
    type: 'text', text: 'Usage summary', message_id: 'local-local-1',
  })
})

test('Codex compact uses the native thread command and waits for completion', async () => {
  const h = harness()
  const driver = new CodexDriver(h.sink)
  const calls: { method: string; params: unknown }[] = []
  const runtime = driver as unknown as {
    threadId: string
    rpc: { request(method: string, params: unknown): Promise<unknown> }
    receive(message: unknown): void
  }
  runtime.threadId = 'thread'
  runtime.rpc = {
    async request(method, params) {
      calls.push({ method, params })
      return {}
    },
  }
  const completion = driver.command('compact', '')
  await setImmediate()
  assert.deepEqual(calls, [{
    method: 'thread/compact/start',
    params: { threadId: 'thread' },
  }])
  runtime.receive({
    method: 'turn/completed',
    params: { threadId: 'thread', turn: { id: 'compact', status: 'completed' } },
  })
  assert.deepEqual(await completion, { stopReason: 'end_turn' })
  await assert.rejects(driver.command('compact', 'custom'), /COMPACT_ARGUMENTS_UNSUPPORTED/)
  await assert.rejects(driver.command('clear', ''), /COMMAND_UNAVAILABLE/)
})

test('Codex records a compaction only after its native item completes', () => {
  const h = harness()
  const driver = new CodexDriver(h.sink)
  const receive = (driver as unknown as { receive(value: unknown): void }).receive.bind(driver)
  const item = { id: 'compact', type: 'contextCompaction' }
  receive({ method: 'item/started', params: { item } })
  assert.equal(h.events.some(event => event.type === 'context.compacted'), false)
  receive({ method: 'item/completed', params: { item } })
  const completed = h.events.find(event => event.type === 'context.compacted')
  const at = object(completed?.data).at
  assert.ok(typeof at === 'string' && Number.isFinite(Date.parse(at)))
})

test('Claude keeps one text block per reply when the SDK completes thinking and text separately', () => {
  const h = harness()
  const driver = new ClaudeDriver(h.sink)
  const d = driver as unknown as {
    stream: (event: unknown) => void
    assistant: (message: unknown) => void
  }

  for (const [id, text] of [['first', 'First reply'], ['second', 'Follow-up reply']]) {
    d.stream({ type: 'message_start', message: { id } })
    d.stream({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })
    d.assistant({
      type: 'assistant', uuid: id + '-thought',
      message: { id, content: [{ type: 'thinking', thinking: 'Consider the request' }] },
    })
    d.stream({ type: 'content_block_stop', index: 0 })
    d.stream({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } })
    d.stream({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text } })
    const replyParts = () => [...h.parts.values()].filter(part => 'message_id' in part && part.message_id === id)
    assert.ok(replyParts().some(part => part.type === 'text' && part.text === text))
    d.assistant({
      type: 'assistant', uuid: id + '-text',
      message: { id, content: [{ type: 'text', text }] },
    })
    d.stream({ type: 'content_block_stop', index: 1 })
    d.stream({ type: 'message_stop' })
    assert.deepEqual(replyParts(), [
      { type: 'thought', text: 'Consider the request', message_id: id },
      { type: 'text', text, message_id: id },
    ])
  }
})

test('Claude preserves identical text in separate completed blocks without partial events', () => {
  const h = harness()
  const driver = new ClaudeDriver(h.sink)
  const d = driver as unknown as { assistant: (message: unknown) => void }
  for (const uuid of ['first-block', 'second-block']) {
    d.assistant({
      type: 'assistant', uuid,
      message: { id: 'same-message', content: [{ type: 'text', text: 'Repeated on purpose' }] },
    })
  }
  assert.deepEqual([...h.parts.values()], [
    { type: 'text', text: 'Repeated on purpose', message_id: 'same-message' },
    { type: 'text', text: 'Repeated on purpose', message_id: 'same-message' },
  ])
})

test('Claude partial and completed messages share part identities; tool outputs stay structured', () => {
  const h = harness(),
    driver = new ClaudeDriver(h.sink)
  const d = driver as unknown as {
    stream: (m: unknown) => void
    assistant: (m: unknown) => void
  }
  d.stream({ type: 'message_start', message: { id: 'msg' } })
  d.stream({
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  })
  d.stream({
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text: 'Hello' },
  })
  d.assistant({
    type: 'assistant',
    message: {
      id: 'msg',
      content: [
        { type: 'text', text: 'Hello there' },
        {
          type: 'tool_use',
          id: 'tool',
          name: 'Artifact',
          input: { action: 'publish' },
        },
      ],
    },
  })
  assert.equal(h.parts.size, 2)
  assert.equal((h.parts.get('msg:0') as { text: string }).text, 'Hello there')
  const tool = h.parts.get('tool') as Extract<Part, { type: 'tool_call' }>
  assert.deepEqual(tool._meta, { claudeCode: { toolName: 'Artifact' } })
  assert.deepEqual(tool.raw_input, { action: 'publish' })
})
test('questions preserve provider IDs, choices, descriptions and multi-select constraints', () => {
  const form = questionForm([
    {
      id: 'q',
      question: 'Choose',
      options: [{ label: 'A', description: 'First' }],
    },
    {
      question: 'Languages',
      multiSelect: true,
      options: [{ label: 'Rust' }, { label: 'TS' }],
    },
  ])
  assert.equal(form.presentation, 'linksense')
  assert.deepEqual(form.requestedSchema.required, ['q', 'Languages'])
  assert.match(form.requestedSchema.properties.q.description, /A: First/)
  assert.equal(form.requestedSchema.properties.Languages.type, 'array')
})
test('subagent status updates preserve history and never create duplicate cards', () => {
  const agents = childAgents([
    {
      type: 'event',
      kind: 'agent.updated',
      data: {
        id: 'child',
        name: 'Research',
        parentId: 'root',
        status: 'running',
        activity: { text: 'a' },
      },
    },
    {
      type: 'event',
      kind: 'agent.updated',
      data: { id: 'child', status: 'completed' },
    },
    {
      type: 'event',
      kind: 'other',
      data: { id: 'invented', status: 'running' },
    },
  ])
  assert.deepEqual(agents, [
    {
      id: 'child',
      name: 'Research',
      parentId: 'root',
      status: 'completed',
      model: undefined,
      activities: [{ text: 'a' }],
    },
  ])
})

test('an imported catalog carries only the efforts and defaults the gateway actually supports', () => {
  const [automatic, preferred] = providerModelChoices([], [
    { id: 'gateway', name: 'Gateway', reasoning: { levels: ['none', 'max'] } },
    { id: 'api', name: 'API', reasoning: { levels: ['low', 'high'], defaultLevel: 'high' } },
  ])
  assert.deepEqual(automatic.supportedReasoningEfforts, [{ reasoningEffort: 'none' }, { reasoningEffort: 'max' }])
  assert.equal(automatic.defaultReasoningEffort, undefined)
  assert.equal(preferred.defaultReasoningEffort, 'high')
})

test('a provider catalog restricts native suggestions without inventing reasoning support for a relay model', () => {
  const metadata = { id: 'matched', displayName: 'Builtin', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }
  const native = [{ id: 'not-on-server' }, metadata]
  const provider = [{ id: 'relay', name: 'Team model' }, { id: 'matched', name: 'Shared' }]
  assert.deepEqual(providerModelChoices(native, provider), [
    { id: 'relay', displayName: 'Team model' },
    { ...metadata, displayName: 'Shared' },
  ])
  assert.deepEqual(providerModelChoices(native, []), [])
})

test('custom models keep explicit capabilities and native reasoning without inferring from matching model IDs', () => {
  const native = {
    id: 'matched', inputModalities: ['text', 'image'], supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
    _meta: { unrelated: true },
  }
  const capabilities = { contextWindow: 128000, maxOutputTokens: 8192, supportsImageInput: false }
  const [model, other] = providerModelChoices([native], [
    { id: 'matched', name: 'Team', ...capabilities },
    { id: 'other', name: 'Other', supportsImageInput: true },
  ])
  assert.deepEqual(model._meta, capabilities)
  assert.deepEqual(model.supportedReasoningEfforts, native.supportedReasoningEfforts)
  assert.deepEqual(other._meta, { supportsImageInput: true })
  const [legacy] = providerModelChoices([native], [{ id: 'matched', name: 'Without metadata' }])
  assert.equal(legacy._meta, undefined)
  assert.equal(legacy.inputModalities, undefined)
})

test('an empty provider catalog cannot expose built-in models or their image capabilities', () => {
  const native = [{ id: 'image', inputModalities: ['text', 'image'] }, { id: 'text', inputModalities: ['text'] }]
  assert.deepEqual(providerModelChoices(native, []), [])
  assert.ok(providerModelChoices(native, [{ id: 'image', name: 'Team' }]).every(model => !model._meta))
})
