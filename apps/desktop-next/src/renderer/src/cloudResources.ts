import type { LinkSenseCapability } from '../../shared/capabilities'
import type { LinkSenseKnowledgeBase } from '../../shared/knowledge'
import type { LinkSenseCloudSteerInput } from '../../shared/linksense'
import type { CloudTranscript } from './cloudEvents'

export type CloudResourceKind = 'skill' | 'knowledge'
export interface CloudResource {
  kind: CloudResourceKind
  id: string
  name: string
  checking?: boolean
  unavailable?: boolean
}

export async function resolveCloudKnowledge(
  selection: CloudResource[],
  get: (id: string) => Promise<LinkSenseKnowledgeBase>,
  active: () => boolean,
): Promise<Map<string, CloudResource>> {
  const resolved = new Map<string, CloudResource>()
  const checking = selection.filter(item => item.checking)
  // Older conversations can have many references outside the visible list page.
  for (let i = 0; i < checking.length && active(); i += 4) {
    await Promise.all(checking.slice(i, i + 4).map(async item => {
      try {
        resolved.set(item.id, cloudKnowledge(await get(item.id)))
      } catch {
        resolved.set(item.id, { ...item, checking: false, unavailable: true })
      }
    }))
  }
  return resolved
}

export function cloudSkills(capabilities: LinkSenseCapability[]): CloudResource[] {
  return capabilities
    .filter(item => item.type === 'skill' && item.status === 'active' && item.preference_status === 'enabled')
    .map(item => ({ kind: 'skill', id: item.id, name: item.display_name || item.name }))
}

export function cloudKnowledge(base: LinkSenseKnowledgeBase): CloudResource {
  const available = base.lifecycle_status === 'active' && base.availability_status === 'enabled' &&
    base.permissions.view_content
  return { kind: 'knowledge', id: base.id, name: base.name, unavailable: !available }
}

export function cloudResourceSelected(selection: CloudResource[], item: CloudResource): boolean {
  return selection.some(current => current.kind === item.kind && current.id === item.id)
}

export function toggleCloudResource(selection: CloudResource[], item: CloudResource): CloudResource[] {
  if (cloudResourceSelected(selection, item)) {
    return selection.filter(current => current.kind !== item.kind || current.id !== item.id)
  }
  return item.unavailable || item.checking ? selection : [...selection, item]
}

export function cloudTurnSelection(selection: CloudResource[]) {
  return {
    priorityCapabilityIds: selection.filter(item => item.kind === 'skill').map(item => item.id),
    knowledgeBaseIds: selection.filter(item => item.kind === 'knowledge').map(item => item.id),
  }
}

export function cloudSteerTarget(transcript: CloudTranscript, harness: string | null): string | null {
  if (!transcript.busy || transcript.status !== 'running' ||
      (harness && harness !== 'codex') ||
      transcript.userInputRequests.some(request => request.status === 'pending' || request.status === 'answering') ||
      transcript.planReviews.some(review => review.status === 'pending' || review.status === 'preparing')) return null
  return transcript.activeTurnId
}

// Only a manual repeat of the same unresolved submission may reuse its idempotency key.
export function cloudSteeringRequest(
  input: Omit<LinkSenseCloudSteerInput, 'idempotencyKey'>,
  previous?: LinkSenseCloudSteerInput,
): LinkSenseCloudSteerInput {
  if (previous && previous.accountScope === input.accountScope &&
      previous.conversationId === input.conversationId && previous.turnId === input.turnId &&
      previous.text === input.text) return previous
  return { ...input, idempotencyKey: crypto.randomUUID() }
}
