import assert from 'node:assert/strict'
import test from 'node:test'
import { LinkSenseApplicationsClient } from '../src/main/linksense-applications.ts'
import { linkSenseAccountScope, LinkSenseSessionExpiredError } from '../src/main/linksense-auth.ts'
import { canOpenLinkSenseEditor } from '../src/shared/linksense.ts'

const appId = '10000000-0000-4000-8000-000000000001'
const conversationId = '20000000-0000-4000-8000-000000000001'
const owner = { id: '30000000-0000-4000-8000-000000000001', name: 'Ada' }
const status = {
  origin: 'https://example.test', instance: { id: 'instance', displayName: 'LinkSense', minimumDesktopVersion: '0.1.0' },
  signedIn: true, user: { ...owner, email: 'ada@example.test', role: 'user' as const },
  bootstrap: { initialized: true, desktopCloudTasks: true, selectionRequired: false,
    aiHarness: 'codex', availableAiHarnesses: ['codex'], systemName: 'LinkSense' },
}
const scope = linkSenseAccountScope(status)!
const app = {
  id: appId, name: 'Survey', owner, description: null, status: 'active', is_owner: false,
  dependencies_available: true, kind: 'standard', instructions: 'hidden', capabilities: [{ private: true }],
}
const distribution = {
  application_id: appId, installation: null, usage_modes: ['service'],
  service_installation: { installed_version_id: owner.id, installed_version_number: '1.0.0' },
}
const response = (data: unknown) => Response.json({ data })

test('loads only the current account’s accessible applications and strips instructions and dependencies', async () => {
  const calls: string[] = []
  const client = new LinkSenseApplicationsClient({
    status: () => status,
    async authorizedRequest(path, init, account) {
      calls.push(path)
      assert.equal(account, scope)
      assert.ok(init?.signal)
      return response({ items: path.endsWith('/distribution') ? [distribution] : [app] })
    },
  })
  assert.deepEqual(await client.list(scope), [{
    id: appId, name: 'Survey', description: null, kind: 'standard', isOwner: false,
    ownerName: 'Ada', state: 'ready',
  }])
  assert.deepEqual(calls.sort(), ['/api/v1/applications/distribution', '/api/v1/applications?scope=all&limit=200'])
})

test('mirrors Web eligibility for owned, shared, unconfigured, disabled and public knowledge applications', async () => {
  for (const [overrides, release, state] of [
    [{}, { usage_modes: ['install'] }, 'notInstalled'],
    [{}, { service_installation: null }, 'notInstalled'],
    [{}, { installation: { setup_required: true } }, 'setup'],
    [{ status: 'disabled' }, {}, 'disabled'],
    [{ dependencies_available: false }, {}, 'unavailable'],
    [{ kind: 'interactive', is_owner: true }, { usage_modes: [] }, 'ready'],
    [{ kind: 'public_knowledge', is_owner: true }, {}, 'publicKnowledge'],
    [{ kind: 'public_knowledge' }, {}, 'unavailable'],
  ] as const) {
    const client = new LinkSenseApplicationsClient({
      status: () => status,
      async authorizedRequest(path) {
        return response({ items: path.endsWith('/distribution') ? [{ ...distribution, ...release }] : [{ ...app, ...overrides }] })
      },
    })
    assert.equal((await client.list(scope))[0]?.state, state)
  }
})

test('starts one direct application conversation, refuses invalid IDs and never retries denied launches', async () => {
  const calls: string[] = []
  const client = new LinkSenseApplicationsClient({
    status: () => status,
    async authorizedRequest(path, init, account) {
      calls.push(path)
      assert.equal(account, scope)
      assert.equal(init?.method, 'POST')
      assert.equal(init?.body, JSON.stringify({ channel: 'direct' }))
      return calls.length === 1
        ? response({ conversation_id: conversationId })
        : Response.json({ message: 'Denied' }, { status: 403 })
    },
  })
  await assert.rejects(client.start(scope, '../../admin'))
  await assert.rejects(client.start('wrong', appId), LinkSenseSessionExpiredError)
  assert.equal(await client.start(scope, appId), conversationId)
  await assert.rejects(client.start(scope, appId), /Denied/)
  assert.deepEqual(calls, Array(2).fill(`/api/v1/applications/${appId}/conversations`))
})

test('rejects stale replies after account changes and invalid conversation IDs', async () => {
  let active = status
  const client = new LinkSenseApplicationsClient({
    status: () => active,
    async authorizedRequest() {
      active = { ...status, origin: 'https://other.example.test' }
      return response({ conversation_id: conversationId })
    },
  })
  await assert.rejects(client.start(scope, appId), LinkSenseSessionExpiredError)
  const malformed = new LinkSenseApplicationsClient({
    status: () => status, authorizedRequest: async () => response({ conversation_id: '../outside' }),
  })
  await assert.rejects(malformed.start(scope, appId))
})

test('interactive launch requires a secure instance or local development origin', () => {
  assert.equal(canOpenLinkSenseEditor('https://example.test'), true)
  assert.equal(canOpenLinkSenseEditor('http://localhost:3000'), true)
  assert.equal(canOpenLinkSenseEditor('http://example.test'), false)
  assert.equal(canOpenLinkSenseEditor('file:///etc/hosts'), false)
  assert.equal(canOpenLinkSenseEditor(null), false)
})

test('an expired access token can refresh through the scoped client, but a signed-out account cannot start', async () => {
  let expired = true
  let calls = 0
  const auth = {
    status: () => ({ ...status, signedIn: !expired }),
    async authorizedRequest() {
      ++calls
      expired = false
      return response({ conversation_id: conversationId })
    },
  }
  assert.equal(await new LinkSenseApplicationsClient(auth).start(scope, appId), conversationId)
  const signedOut = new LinkSenseApplicationsClient({
    ...auth, status: () => ({ ...status, signedIn: false, user: null }),
  })
  await assert.rejects(signedOut.start(scope, appId), LinkSenseSessionExpiredError)
  assert.equal(calls, 1)
})
