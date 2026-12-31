import type { LinkSenseCapability } from '../../shared/capabilities'
import type { LinkSenseKnowledgeBase } from '../../shared/knowledge'
import type { LinkSenseCloudSteerInput } from '../../shared/linksense'

export type CloudResourceKind = 'skill' | 'knowledge'
export interface CloudResource {
  kind: CloudResourceKind
  id: string
  name: string
  slug?: string
  description?: string | null
  checking?: boolean
  unavailable?: boolean
}

export interface CloudResourcePage {
  items: CloudResource[]
  nextCursor: string | null
  available: boolean
}

export async function loadCloudResources(
  kind: CloudResourceKind,
  search = '',
  cursor?: string,
): Promise<CloudResourcePage> {
  if (kind === 'skill') {
    const page = await window.linksense.linksenseCapabilities({ view: 'available', type: 'skill', search })
    return { items: cloudSkills(page.items), nextCursor: null, available: true }
  }
  if (!cursor && !await window.linksense.linksenseKnowledgeSearchAvailable()) {
    return { items: [], nextCursor: null, available: false }
  }
  const page = await window.linksense.linksenseKnowledge({
    scope: 'all', lifecycleStatus: 'active', search, limit: 50, cursor,
  })
  return { ...page, items: page.items.map(cloudKnowledge) }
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
    .map(item => ({
      kind: 'skill',
      id: item.id,
      name: item.display_name || item.name,
      slug: item.slug || item.name,
      description: item.description,
    }))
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
