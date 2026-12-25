import { aiHarnessCapabilities, type AiHarnessKind } from '@linksense/shared/ai-harness'
import type { LinkSenseCloudConversation } from '../../shared/linksense'
import { turnPermissionModeEvent, turnSteeringEvent, type AgentId, type LocalPermissionMode, type Part, type Task } from '../../shared/protocol.ts'

export type ExecutionLocation = 'local' | 'cloud'
export type GreetingPeriod = 'morning' | 'afternoon' | 'evening'

export function greetingPeriod(hour: number): GreetingPeriod {
  if (hour >= 5 && hour < 12) return 'morning'
  if (hour >= 12 && hour < 18) return 'afternoon'
  return 'evening'
}

export const cloudAgentName: Record<AiHarnessKind, string> = {
  codex: 'Codex', pi: 'Pi', dsh: 'DeepSeek Harness', claude: 'Claude Agent', 'ai-sdk': 'AI SDK',
}

export function bumpLocalTask(
  tasks: Record<string, Task[]>, id: string, now: string, added: number, agent?: AgentId,
): Record<string, Task[]> {
  for (const [project, rows] of Object.entries(tasks)) {
    if (!rows.some(task => task.id === id)) continue
    const updated = rows.map(task => task.id !== id ? task : {
      ...task, agent: agent ?? task.agent, updated_at: now, message_count: task.message_count + added,
    })
    updated.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated_at.localeCompare(a.updated_at))
    return { ...tasks, [project]: updated }
  }
  return tasks
}

export function localTaskAgent({ draft, messages, draftAgent, deviceDefault }: {
  draft: boolean
  messages: readonly { agent: AgentId | null }[]
  draftAgent: AgentId | null
  deviceDefault: AgentId | null
}): AgentId | null {
  // During a history load the original runtime is unknown. Never start the default in its place.
  return messages.findLast(message => message.agent !== null)?.agent ??
    (draft ? draftAgent ?? deviceDefault : null)
}

type RecentTask =
  | { key: string; location: 'local'; task: Task; time: number }
  | { key: string; location: 'cloud'; task: LinkSenseCloudConversation; time: number }

export function mergeRecentTasks(
  local: Record<string, Task[]>,
  cloud: LinkSenseCloudConversation[],
  search: string,
  sort: 'recent' | 'name',
): RecentTask[] {
  const query = search.trim().toLowerCase()
  const rows: RecentTask[] = []
  for (const tasks of Object.values(local)) {
    for (const task of tasks) {
      if (task.message_count === 0 || !task.title.toLowerCase().includes(query)) continue
      rows.push({ key: 'local:' + task.id, location: 'local', task, time: Date.parse(task.updated_at) })
    }
  }
  for (const task of cloud) {
    // The server also finds matches inside cloud conversations.
    rows.push({ key: 'cloud:' + task.id, location: 'cloud', task, time: Date.parse(task.updated_at) })
  }
  const pinned = (row: RecentTask) => row.location === 'local' ? row.task.pinned : row.task.pinned_at != null
  return rows.sort((left, right) => {
    const pinOrder = Number(pinned(right)) - Number(pinned(left))
    if (pinOrder) return pinOrder
    if (sort === 'name') return left.task.title.localeCompare(right.task.title, undefined, { sensitivity: 'base' })
    return right.time - left.time || left.key.localeCompare(right.key)
  })
}

export function appendSuggestion(text: string, prompt: string): string {
  if (!text.trim()) return prompt
  if (text.trimEnd().endsWith(prompt)) return text
  return text + '\n\n' + prompt
}

export function activeLocalPermissionMode(parts: readonly Part[] | undefined): LocalPermissionMode | undefined {
  const event = parts?.findLast(part => part?.type === 'event' && part.kind === turnPermissionModeEvent)
  const value = event?.type === 'event' ? event.data : undefined
  if (value === 'auto' || value === 'read-only' || value === 'full-access') return value
}

export function localPermissionModeDiffers(active: LocalPermissionMode | undefined, selected: string): boolean {
  return active !== (selected === 'default' ? 'auto' : selected)
}

export function canSteerLocal(input: {
  agent: AgentId | null
  messageId: string | undefined
  parts: readonly Part[]
  blocked: boolean
  attachmentCount: number
}): boolean {
  return !!input.agent && aiHarnessCapabilities(input.agent).steer === 'native' && !!input.messageId && !input.messageId.startsWith('optimistic-')
    && !input.blocked && input.attachmentCount === 0
    && input.parts.some(part => part?.type === 'event' && part.kind === turnSteeringEvent && part.data === true)
}

export function preserveManualCloudTitle<T extends Pick<LinkSenseCloudConversation, 'title' | 'title_source'>>(
  incoming: T,
  previous: { title: string | null; title_source?: LinkSenseCloudConversation['title_source'] } | undefined,
): T {
  return previous?.title && previous.title_source === 'manual' && incoming.title_source !== 'manual'
    ? { ...incoming, title: previous.title, title_source: previous.title_source }
    : incoming
}

export function mergeCloudPage(
  previous: LinkSenseCloudConversation[],
  page: LinkSenseCloudConversation[],
  append: boolean,
  keepPages: boolean,
  pinsChanged?: ReadonlySet<string>,
): LinkSenseCloudConversation[] {
  const loaded = new Map(previous.map(item => [item.id, item]))
  const latest = page.map(item => {
    const previous = loaded.get(item.id)
    const next = preserveManualCloudTitle(item, previous)
    return previous && pinsChanged?.has(item.id) ? { ...next, pinned_at: previous.pinned_at } : next
  })
  if (!append && !keepPages) return latest
  // A new task can push the last item of the first page into the next one.
  // Reconcile by id rather than dropping a fixed number of rows on focus.
  const fresh = new Map(latest.map(item => [item.id, item]))
  if (!append) return [...fresh.values(), ...previous.filter(item => !fresh.has(item.id))]
  for (const [id, task] of fresh) loaded.set(id, task)
  return [...loaded.values()]
}
