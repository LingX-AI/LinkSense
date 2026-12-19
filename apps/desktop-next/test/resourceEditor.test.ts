import assert from 'node:assert/strict'
import test from 'node:test'
import { launchApplication } from '../src/renderer/src/applicationLaunch.ts'
import { createResourceEditor } from '../src/renderer/src/resourceEditor.ts'
import type { LinkSenseApplication } from '../src/shared/applications.ts'
import type { LinkSenseWebEditor } from '../src/shared/linksense.ts'

const app: LinkSenseApplication = {
  id: '10000000-0000-4000-8000-000000000001', name: 'Survey', ownerName: 'Ada',
  kind: 'interactive', description: null, isOwner: false, state: 'ready',
}
const conversationId = '20000000-0000-4000-8000-000000000001'

test('an editor closed before it is ready leaves the created application run available for one retry', async () => {
  const editor = createResourceEditor()
  const pendingForms = new Map<string, string>()
  let starts = 0
  const launch = () => launchApplication(app, {
    accountScope: 'alpha', pendingForms, active: () => true,
    start: async () => { starts++; return conversationId },
    openEditor: target => editor.open(target, 'alpha'),
  })
  const first = launch()
  await Promise.resolve()
  const attempt = editor.current
  assert.ok(attempt)
  assert.deepEqual(attempt.target, {
    type: 'applicationRun', applicationId: app.id, accountScope: 'alpha', conversationId,
  })
  assert.equal(editor.close(attempt), false)
  await assert.rejects(first, { name: 'AbortError' })
  assert.equal(pendingForms.get(app.id), conversationId)

  const retry = launch()
  const next = editor.current
  assert.ok(next)
  assert.deepEqual(next.target, attempt.target)
  attempt.onReady()
  assert.equal(editor.close(attempt), false)
  assert.equal(editor.current, next)
  assert.equal(pendingForms.get(app.id), conversationId)
  next.onReady()
  await retry
  assert.equal(starts, 1)
  assert.equal(pendingForms.size, 0)
  assert.equal(editor.close(next), true)
  assert.equal(editor.close(next), false)
})

test('account and editor boundaries reject stale targets and late opens without replacing the active page', async () => {
  const editor = createResourceEditor()
  const foreign: LinkSenseWebEditor = { type: 'applicationCatalog', accountScope: 'beta', scope: 'owned' }
  await assert.rejects(editor.open(foreign, 'alpha'), { name: 'AbortError' })
  assert.equal(editor.current, null)
  const opened = editor.open('sites', 'alpha')
  const active = editor.current
  assert.ok(active)
  await assert.rejects(editor.open('automations', 'alpha'), { name: 'AbortError' })
  assert.equal(editor.current, active)
  active.onReady()
  await opened
  assert.equal(editor.close(active), true)
  assert.equal(editor.current, null)
})
