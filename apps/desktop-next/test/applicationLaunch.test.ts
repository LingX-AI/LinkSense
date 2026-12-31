import assert from 'node:assert/strict'
import test from 'node:test'
import { launchApplication } from '../src/renderer/src/applicationLaunch.ts'
import type { LinkSenseWebEditor } from '../src/shared/linksense.ts'
import type { LinkSenseApplication } from '../src/shared/applications.ts'

const app: LinkSenseApplication = {
  id: '10000000-0000-4000-8000-000000000001', name: 'Survey', ownerName: 'Ada',
  kind: 'standard', description: null, isOwner: false, state: 'ready',
}
const task = '20000000-0000-4000-8000-000000000001'

function fixture() {
  const calls: unknown[] = []
  const context = {
    accountScope: 'alpha', pendingForms: new Map<string, string>(), active: () => true,
    async start(scope: string, id: string) { calls.push([scope, id]); return task },
    openTask(id: string) { calls.push(id) },
    async openEditor(target: LinkSenseWebEditor) { calls.push(target) },
  }
  return { calls, context }
}

test('standard apps open the created cloud conversation and never send input automatically', async () => {
  const { calls, context } = fixture()
  await launchApplication(app, context)
  assert.deepEqual(calls, [['alpha', app.id], task])
})

test('a failed interactive form handoff retries the same conversation without creating another', async () => {
  const { calls, context } = fixture()
  const interactive = { ...app, kind: 'interactive' as const }
  await assert.rejects(launchApplication(interactive, {
    ...context, openEditor: async () => { throw new Error('handoff') },
  }))
  await launchApplication(interactive, context)
  assert.deepEqual(calls, [['alpha', app.id], {
    type: 'applicationRun', accountScope: 'alpha', applicationId: app.id, conversationId: task,
  }])
  assert.equal(context.pendingForms.size, 0)
})

test('non-runnable apps and public knowledge open official management without task creation or installation', async () => {
  const { calls, context } = fixture()
  await launchApplication({ ...app, state: 'notInstalled' }, context)
  await launchApplication({ ...app, state: 'setup', isOwner: true }, context)
  await launchApplication({ ...app, kind: 'public_knowledge', state: 'publicKnowledge', isOwner: true }, context)
  assert.deepEqual(calls, [
    { type: 'applicationCatalog', scope: 'shared', accountScope: 'alpha' },
    { type: 'applicationCatalog', scope: 'owned', accountScope: 'alpha' },
    { type: 'publicKnowledge', accountScope: 'alpha', applicationId: app.id },
  ])
})

test('leaving a page during start suppresses late cloud navigation and editor handoff', async () => {
  for (const kind of ['standard', 'interactive'] as const) {
    const { calls, context } = fixture()
    await launchApplication({ ...app, kind }, { ...context, active: () => false })
    assert.deepEqual(calls, [['alpha', app.id]])
  }
})
