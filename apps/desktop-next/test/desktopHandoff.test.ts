import assert from 'node:assert/strict'
import test from 'node:test'
import { DESKTOP_HANDOFF_KEY_HEADER } from '@linksense/shared'
import { DesktopHandoff } from '../src/main/desktop-handoff.ts'
import { linkSenseAccountScope } from '../src/main/linksense-auth.ts'

test('Web can read a Pi task but can only continue with the enabled original agent', { timeout: 5000 }, async t => {
  const state = {
    signedIn: true, origin: 'https://desktop.example', bootstrap: null,
    user: { id: 'owner', name: 'Owner', email: 'owner@example.test', role: 'user' as const },
    instance: { id: 'instance', displayName: 'Example', minimumDesktopVersion: '0.1.0' },
  }
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  const stream = writable.getWriter()
  const write = (event: string, data: unknown) =>
    stream.write(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
  const snapshot = Promise.withResolvers<unknown>()
  let receipt = Promise.withResolvers<string>()
  let original = 'pi'
  const sent: unknown[] = []
  const core = {
    async request(method: string, input: unknown) {
      if (method === 'handoff.history') return {
        title: 'Draft', message_count: 1, history_truncated: false,
        messages: [{ id: 'last', role: 'assistant', agent: original, status: 'done', text: 'Previous' }],
      }
      assert.equal(method, 'chat.send')
      sent.push(input)
      return { user_message_id: 'followup', assistant_message_id: 'reply' }
    },
  }
  const handoff = new DesktopHandoff({
    getCore: () => core, onAccepted() {}, waitingForApproval: () => false, onState() {},
    store: {
      load: async () => ({
        device: { id: crypto.randomUUID(), name: 'Example' }, proof: 'a'.repeat(64), deleted: [],
        tasks: { task: { agent: 'pi', title: 'Draft', messages: ['last'] } },
      }),
      save: async () => {}, remove: async () => {},
    },
    auth: {
      status: () => state,
      authorizedRequest: async (url, options) => {
        if (url.endsWith('/commands')) return new Response(readable)
        const body = JSON.parse(String(options?.body))
        if (url.endsWith('/receipt')) receipt.resolve(body.outcome)
        else if (url.endsWith('/tasks/task')) snapshot.resolve(body.messages)
        return new Response(null, { status: 204 })
      },
    },
  })
  t.after(async () => {
    handoff.disconnect()
    await stream.close()
  })
  const followUp = async () => {
    receipt = Promise.withResolvers<string>()
    await write('command', { request_id: crypto.randomUUID(), task_id: 'task', text: 'Continue' })
    return receipt.promise
  }
  await handoff.setAccount(linkSenseAccountScope(state))
  await write('ready', {})
  assert.deepEqual(await snapshot.promise, [{ id: 'last', role: 'assistant', text: 'Previous' }])
  assert.equal(await followUp(), 'rejected')
  handoff.setAvailableAgents(['codex'])
  assert.equal(await followUp(), 'rejected')
  handoff.setAvailableAgents(['codex', 'pi'])
  original = 'codex'
  assert.equal(await followUp(), 'rejected')
  assert.deepEqual(sent, [])
  original = 'pi'
  assert.equal(await followUp(), 'accepted')
  assert.equal(sent.length, 1)
  assert.partialDeepStrictEqual(sent[0], { agent: 'pi', task_id: 'task', text: 'Continue' })
})

test('handoff pins the accepted draft agent and revokes with the original proof and no JSON body', async () => {
  const state = {
    signedIn: true, origin: 'https://desktop.example', bootstrap: null,
    user: { id: 'owner', name: 'Owner', email: 'owner@example.test', role: 'user' as const },
    instance: { id: 'instance', displayName: 'Example', minimumDesktopVersion: '0.1.0' },
  }
  let firstProof: string | null = null
  let removed = false
  let savedAgent: string | undefined
  const handoff = new DesktopHandoff({
    getCore: () => null, onAccepted() {}, waitingForApproval: () => false, onState() {},
    store: {
      load: async () => null,
      save: async (_scope, value) => { savedAgent = value.tasks.task?.agent },
      remove: async () => { removed = true },
    },
    auth: {
      status: () => state,
      authorizedRequest: async (_url, options, scope) => {
        assert.equal(scope, linkSenseAccountScope(state))
        const headers = new Headers(options?.headers)
        const proof = headers.get(DESKTOP_HANDOFF_KEY_HEADER)
        if (options?.method === 'POST') {
          assert.ok(proof)
          firstProof = proof
          assert.equal(headers.get('content-type'), 'application/json')
          return Response.json({ data: { id: crypto.randomUUID(), name: 'Example' } })
        }
        assert.equal(options?.method, 'DELETE')
        assert.ok(proof && proof === firstProof)
        assert.equal(options.body, undefined)
        assert.equal(headers.get('content-type'), null)
        return Response.json({ data: {} })
      },
    },
  })
  await handoff.setAccount(linkSenseAccountScope(state))
  assert.equal((await handoff.setEnabled(true, 'Example')).enabled, true)
  assert.equal(handoff.state('not-registered').task, undefined)
  assert.equal(handoff.state('../outside').task, undefined)
  await handoff.enroll('task', 'codex')
  // The first send failed before Core accepted any message. The draft is still editable.
  await handoff.enroll('task', 'pi')
  assert.equal(savedAgent, 'pi')
  await handoff.recordMessages(linkSenseAccountScope(state), 'task', { assistant_message_id: 'answer' })
  await handoff.enroll('task', 'codex')
  assert.equal(savedAgent, 'pi')
  assert.equal(handoff.state('task').task, 'waiting')
  assert.equal(handoff.state('other').task, undefined)
  assert.equal((await handoff.setEnabled(false, 'Example')).enabled, false)
  assert.equal(handoff.state('task').task, undefined)
  assert.equal(removed, true)
})
