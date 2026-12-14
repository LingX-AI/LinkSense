import assert from 'node:assert/strict'
import test from 'node:test'
import { DESKTOP_HANDOFF_KEY_HEADER } from '@linksense/shared'
import { DesktopHandoff } from '../src/main/desktop-handoff.ts'
import { linkSenseAccountScope } from '../src/main/linksense-auth.ts'

test('revocation sends the original device proof and no JSON content type on a bodyless DELETE', async () => {
  const state = {
    signedIn: true, origin: 'https://desktop.example', bootstrap: null,
    user: { id: 'owner', name: 'Owner', email: 'owner@example.test', role: 'user' as const },
    instance: { id: 'instance', displayName: 'Example', minimumDesktopVersion: '0.1.0' },
  }
  let firstProof: string | null = null
  let removed = false
  const handoff = new DesktopHandoff({
    getCore: () => null, onAccepted() {}, waitingForApproval: () => false, onState() {},
    store: {
      load: async () => null, save: async () => {}, remove: async () => { removed = true },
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
  assert.equal(handoff.state('task').task, 'waiting')
  assert.equal(handoff.state('other').task, undefined)
  assert.equal((await handoff.setEnabled(false, 'Example')).enabled, false)
  assert.equal(handoff.state('task').task, undefined)
  assert.equal(removed, true)
})
