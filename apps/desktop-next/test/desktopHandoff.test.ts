import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { DesktopHandoff } from '../src/main/desktop-handoff.ts'
import type { HandoffAuthorization } from '../src/main/handoff-authorization-store.ts'
import type { HandoffHistory } from '../src/main/handoff-history.ts'
import { linkSenseAccountScope } from '../src/main/linksense-auth.ts'
import type { LinkSenseConnectionState } from '../src/shared/linksense.ts'

const device = { id: '2b441f57-2e80-4a3b-8161-b5e67c393539', name: 'Office Mac' }
const requestId = '4a599a1b-9942-4116-bcfc-f9eee25c546e'

async function until(condition: () => boolean): Promise<void> {
  for (let tries = 0; tries < 160; tries += 1) {
    if (condition()) return
    await wait(15)
  }
  assert.fail('Expected handoff transition did not arrive')
}

test('projects only granted messages and forwards an online command once with a stable request ID', async t => {
  const state: LinkSenseConnectionState = {
    origin: 'https://linksense.example',
    user: { id: 'user-a', name: 'Test', email: 'test@example.test', role: 'user' },
    instance: { id: 'test-instance', displayName: 'LinkSense', minimumDesktopVersion: '1' },
    signedIn: true,
    bootstrap: null,
  }
  const scope = linkSenseAccountScope(state)!
  const history: HandoffHistory = {
    title: 'A different account renamed this task',
    message_count: 3,
    history_truncated: false,
    messages: [
      { id: 'foreign', role: 'assistant', text: 'Unsynced local text', agent: 'codex', status: 'done' },
      { id: 'first', role: 'user', text: 'Shared question', agent: 'codex', status: 'done' },
      { id: 'reply', role: 'assistant', text: 'Shared reply', agent: 'codex', status: 'done' },
    ],
  }
  let stored: HandoffAuthorization | null = null
  let stream: ReadableStreamDefaultController<Uint8Array> | null = null
  const snapshots: unknown[] = []
  const receipts: { id: string; outcome: string }[] = []
  const commands: unknown[] = []
  const core = {
    async request(method: string, params?: unknown) {
      if (method === 'handoff.history') return history
      assert.equal(method, 'chat.send')
      commands.push(params)
      history.messages.push({
        id: 'continued', role: 'assistant', text: '', agent: 'codex', status: 'streaming',
      })
      return { user_message_id: 'followup', assistant_message_id: 'continued' }
    },
  }
  const handoff = new DesktopHandoff({
    auth: {
      status: () => state,
      async authorizedRequest(path, options, requestedScope) {
        assert.equal(requestedScope, scope)
        const proof = new Headers(options?.headers).get('x-linksense-device-key')
        assert.match(proof ?? '', /^[a-f0-9]{64}$/u)
        if (path.endsWith('/devices')) return Response.json({ data: device })
        if (path.endsWith('/commands')) {
          return new Response(new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller
              controller.enqueue(new TextEncoder().encode('event: ready\ndata: {}\n\n'))
              options?.signal?.addEventListener('abort', () => controller.close(), { once: true })
            },
          }))
        }
        const data = JSON.parse(String(options?.body))
        if (path.endsWith('/receipt')) receipts.push({ id: path.split('/').at(-2) ?? '', ...data })
        else snapshots.push(data)
        return Response.json({ data: {} })
      },
    },
    store: {
      async load() { return stored },
      async save(_scope, value) { stored = structuredClone(value) },
      async remove() { stored = null },
    },
    getCore: () => core,
    waitingForApproval: () => false,
    onState: () => undefined,
    onAccepted: () => undefined,
  })
  t.after(() => handoff.disconnect())
  await handoff.setAccount(scope)
  await handoff.setEnabled(true, device.name)
  await until(() => handoff.state().connected)
  await handoff.enroll('task', 'codex')
  await handoff.renameTask(scope, 'task', 'Shared name')
  await handoff.recordMessages(scope, 'task', { user_message_id: 'first', assistant_message_id: 'reply' })
  await until(() => snapshots.length > 0)
  assert.deepEqual(snapshots[0], {
    title: 'Shared name',
    status: 'completed',
    messages: [
      { id: 'first', role: 'user', text: 'Shared question' },
      { id: 'reply', role: 'assistant', text: 'Shared reply' },
    ],
    history_truncated: false,
  })
  const send = (task_id: string, id: string) => {
    const payload = JSON.stringify({ request_id: id, task_id, text: 'Continue' })
    assert.ok(stream)
    stream.enqueue(new TextEncoder().encode('event: command\ndata: ' + payload + '\n\n'))
  }
  send('task', requestId)
  await until(() => receipts.length === 1)
  assert.deepEqual(commands, [{
    task_id: 'task', agent: 'codex', text: 'Continue',
    handoff: { request_id: requestId, last_message_id: 'reply' },
  }])
  assert.equal(receipts[0].outcome, 'accepted')
  send('task', requestId)
  await until(() => receipts.length === 2)
  assert.equal(receipts[1].outcome, 'accepted')
  assert.equal(commands.length, 1)
  send('unshared', 'fbb272a7-ba9a-402e-8851-7f2ffc8a5904')
  await until(() => receipts.length === 3)
  assert.equal(receipts[2].outcome, 'rejected')
  assert.equal(commands.length, 1)
  await handoff.setAccount(null)
  assert.deepEqual(handoff.state(), { enabled: false, connected: false, deviceName: null })
})
