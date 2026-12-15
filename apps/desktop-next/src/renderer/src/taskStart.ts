import type { AiHarnessKind } from '@linksense/shared'
import type { LinkSenseCloudConversation } from '../../shared/linksense'
import type { AgentId, Task } from '../../shared/protocol'

export type ExecutionLocation = 'local' | 'cloud'
export type WorkspaceMode = 'work' | 'code'

export function workspaceMode(stored: string | null): WorkspaceMode {
  return stored === 'code' ? 'code' : 'work'
}

export const cloudAgentName: Record<AiHarnessKind, string> = {
  codex: 'Codex', pi: 'Pi', dsh: 'DeepSeek Harness', claude: 'Claude Agent',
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
  return rows.sort((left, right) => {
    if (sort === 'name') return left.task.title.localeCompare(right.task.title, undefined, { sensitivity: 'base' })
    return right.time - left.time || left.key.localeCompare(right.key)
  })
}

export function appendSuggestion(text: string, prompt: string): string {
  if (!text.trim()) return prompt
  if (text.trimEnd().endsWith(prompt)) return text
  return text + '\n\n' + prompt
}

export function canSteerLocal(input: {
  agent: AgentId | null
  messageId: string | undefined
  blocked: boolean
  attachmentCount: number
}): boolean {
  return input.agent === 'codex' && !!input.messageId && !input.messageId.startsWith('optimistic-')
    && !input.blocked && input.attachmentCount === 0
}

export function attentionGroups(
  items: RecentTask[],
  waitingIds: ReadonlySet<string>,
  unreadIds: ReadonlySet<string>,
  activeCloudId: string | null,
) {
  const waiting: RecentTask[] = []
  const unread: RecentTask[] = []
  for (const item of items) {
    if (item.location === 'local') {
      if (waitingIds.has(item.task.id)) waiting.push(item)
      else if (unreadIds.has(item.task.id)) unread.push(item)
    } else if (item.task.needs_attention) waiting.push(item)
    else if (item.task.has_unread_completion && item.task.id !== activeCloudId) unread.push(item)
  }
  return { waiting, unread }
}

export function mergeCloudPage(
  previous: LinkSenseCloudConversation[],
  page: LinkSenseCloudConversation[],
  append: boolean,
  keepPages: boolean,
): LinkSenseCloudConversation[] {
  if (!append && !keepPages) return page
  // A new task can push the last item of the first page into the next one.
  // Reconcile by id rather than dropping a fixed number of rows on focus.
  const fresh = new Map(page.map(item => [item.id, item]))
  if (!append) return [...fresh.values(), ...previous.filter(item => !fresh.has(item.id))]
  const loaded = new Map(previous.map(item => [item.id, item]))
  for (const [id, task] of fresh) loaded.set(id, task)
  return [...loaded.values()]
}
