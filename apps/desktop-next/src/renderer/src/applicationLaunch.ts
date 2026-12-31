import type { LinkSenseApplication } from '../../shared/applications'
import type { LinkSenseWebEditor } from '../../shared/linksense'

interface LaunchContext {
  accountScope: string
  active(): boolean
  start(accountScope: string, id: string): Promise<string>
  openEditor(target: LinkSenseWebEditor): Promise<void>
  openTask?(conversationId: string): void
  pendingForms: Map<string, string>
}

/** Only a direct user action may create a task. Retrying a failed Web
 * handoff reopens the already-created interactive session. */
export async function launchApplication(app: LinkSenseApplication, context: LaunchContext): Promise<void> {
  const { accountScope, pendingForms } = context
  if (app.state === 'publicKnowledge') {
    await context.openEditor({ type: 'publicKnowledge', applicationId: app.id, accountScope })
    return
  }
  if (app.state !== 'ready' || app.kind === 'public_knowledge') {
    await context.openEditor({
      type: 'applicationCatalog', scope: app.isOwner ? 'owned' : 'shared', accountScope,
    })
    return
  }
  if (app.kind === 'standard' && !context.openTask) return
  const conversationId = pendingForms.get(app.id) ?? await context.start(accountScope, app.id)
  if (!context.active()) return
  if (app.kind === 'standard') {
    context.openTask?.(conversationId)
    return
  }
  pendingForms.set(app.id, conversationId)
  await context.openEditor({ type: 'applicationRun', applicationId: app.id, conversationId, accountScope })
  pendingForms.delete(app.id)
}
