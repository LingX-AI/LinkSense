export const AppView = {
  Chat: 'chat',
  Settings: 'settings',
  Capabilities: 'capabilities',
  Automations: 'automations',
  Knowledge: 'knowledge',
} as const
export type AppView = (typeof AppView)[keyof typeof AppView]

export const AppHistoryPage = {
  Capabilities: 'capabilities',
  Automations: 'automations',
  Knowledge: 'knowledge',
} as const
export type AppHistoryPage = (typeof AppHistoryPage)[keyof typeof AppHistoryPage]

export const CapabilityTab = {
  Applications: 'applications',
  Sites: 'sites',
  Installed: 'installed',
  Marketplace: 'marketplace',
} as const
export type CapabilityTab = (typeof CapabilityTab)[keyof typeof CapabilityTab]

export const AppHistoryKind = {
  LocalTask: 'local-task',
  LocalNew: 'local-new',
  Cloud: 'cloud',
  Settings: 'settings',
  Page: 'page',
} as const
export type AppHistoryKind = (typeof AppHistoryKind)[keyof typeof AppHistoryKind]

export type AppHistoryDestination =
  | { kind: typeof AppHistoryKind.LocalTask; taskId: string }
  | { kind: typeof AppHistoryKind.LocalNew; projectId: string | null }
  | { kind: typeof AppHistoryKind.Cloud; conversationId: string | null }
  | { kind: typeof AppHistoryKind.Settings }
  | { kind: typeof AppHistoryKind.Page; view: AppHistoryPage; tab?: CapabilityTab }

export interface AppHistory {
  readonly entries: readonly AppHistoryDestination[]
  readonly index: number
}

export const emptyAppHistory: AppHistory = { entries: [], index: -1 }

export function destinationKey(destination: AppHistoryDestination): string {
  switch (destination.kind) {
    case AppHistoryKind.LocalTask: return `local-task:${destination.taskId}`
    case AppHistoryKind.LocalNew: return `local-new:${destination.projectId ?? ''}`
    case AppHistoryKind.Cloud: return `cloud:${destination.conversationId ?? ''}`
    case AppHistoryKind.Settings: return 'settings'
    case AppHistoryKind.Page: return destination.view === AppHistoryPage.Capabilities
      ? `page:capabilities:${destination.tab ?? CapabilityTab.Applications}` : `page:${destination.view}`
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
