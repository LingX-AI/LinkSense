export type AppHistoryPage = 'capabilities' | 'automations' | 'knowledge'

export type CapabilityTab = 'applications' | 'sites' | 'installed' | 'marketplace'

export type AppHistoryDestination =
  | { kind: 'local-task'; taskId: string }
  | { kind: 'local-new'; projectId: string | null }
  | { kind: 'cloud'; conversationId: string | null }
  | { kind: 'settings' }
  | { kind: 'page'; view: AppHistoryPage; tab?: CapabilityTab }

export interface AppHistory {
  readonly entries: readonly AppHistoryDestination[]
  readonly index: number
}

export const emptyAppHistory: AppHistory = { entries: [], index: -1 }

export function destinationKey(destination: AppHistoryDestination): string {
  switch (destination.kind) {
    case 'local-task': return `local-task:${destination.taskId}`
    case 'local-new': return `local-new:${destination.projectId ?? ''}`
    case 'cloud': return `cloud:${destination.conversationId ?? ''}`
    case 'settings': return 'settings'
    case 'page': return destination.view === 'capabilities'
      ? `page:capabilities:${destination.tab ?? 'applications'}` : `page:${destination.view}`
  }
}

export function pushAppHistory(history: AppHistory, destination: AppHistoryDestination): AppHistory {
  const current = history.entries[history.index]
  if (current && destinationKey(current) === destinationKey(destination)) return history
  const entries = [...history.entries.slice(0, history.index + 1), destination]
  return { entries, index: entries.length - 1 }
}

/** Change the current entry in place, such as a new chat becoming a real conversation. */
export function replaceAppHistory(history: AppHistory, destination: AppHistoryDestination): AppHistory {
  if (history.index < 0) return history
  const current = history.entries[history.index]
  if (destinationKey(current) === destinationKey(destination)) return history
  const entries = [...history.entries.slice(0, history.index), destination]
  return { entries, index: entries.length - 1 }
}

export function findAppHistoryStep(
  history: AppHistory,
  direction: -1 | 1,
  available: (destination: AppHistoryDestination) => boolean = () => true,
): { history: AppHistory; destination: AppHistoryDestination } | null {
  for (let index = history.index + direction; index >= 0 && index < history.entries.length; index += direction) {
    const destination = history.entries[index]
    if (available(destination)) return { history: { entries: history.entries, index }, destination }
  }
  return null
}
