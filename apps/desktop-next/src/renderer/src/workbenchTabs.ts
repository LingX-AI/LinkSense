import type { ArtifactPreview, ProjectFilePreview } from '../../shared/protocol'
import type { SideChatTarget } from '../../shared/side-chat'

export interface WorkbenchTabBase {
  key: string
  taskId: string
  label: string
}

export type PreviewSnapshot =
  | { text: string; truncated: boolean }
  | { renderedHtml: string }
  | { workbook: Uint8Array }

type FileTab = WorkbenchTabBase & { previous?: PreviewSnapshot }

export type WorkbenchTab =
  | (FileTab & { kind: 'artifact'; preview: ArtifactPreview })
  | (FileTab & { kind: 'project-file'; preview: ProjectFilePreview })

export type ChangeWorkbenchTab = WorkbenchTabBase & {
  kind: 'changes'
  messageId?: string
  path?: string
  revision: number
}

export function changeWorkbenchTab(tab: Omit<ChangeWorkbenchTab, 'kind' | 'key'>): ChangeWorkbenchTab {
  return { ...tab, kind: 'changes', key: `${tab.taskId}:changes` }
}

export type SideChatWorkbenchTab = WorkbenchTabBase & { kind: 'side-chat'; target: SideChatTarget }
export type BrowserWorkbenchTab = WorkbenchTabBase & { kind: 'browser' }
export type LocalWorkbenchTab = WorkbenchTab | ChangeWorkbenchTab | SideChatWorkbenchTab | BrowserWorkbenchTab

export const browserWorkbenchTabKey = 'browser'

export function browserWorkbenchTab(label: string, taskId = ''): BrowserWorkbenchTab {
  return { kind: 'browser', key: browserWorkbenchTabKey, taskId, label }
}

export interface WorkbenchState<Tab extends WorkbenchTabBase = WorkbenchTab> {
  hiddenByTask?: Record<string, boolean>
  tabs: Tab[]
  activeByTask: Record<string, string | undefined>
}

export function emptyWorkbenchState<Tab extends WorkbenchTabBase = WorkbenchTab>(): WorkbenchState<Tab> {
  return { tabs: [], activeByTask: {} }
}

export function projectFileTab(taskId: string, preview: ProjectFilePreview): WorkbenchTab {
  return {
    kind: 'project-file',
    key: `${taskId}:project-file:${preview.path}`,
    taskId,
    label: preview.name,
    preview,
  }
}

export function artifactTab(taskId: string, preview: ArtifactPreview): WorkbenchTab {
  return {
    kind: 'artifact',
    key: `${taskId}:artifact:${preview.path}`,
    taskId,
    label: preview.title ?? preview.name,
    preview,
  }
}

export function tabsForTask<Tab extends WorkbenchTabBase>(state: WorkbenchState<Tab>, taskId: string | null): Tab[] {
  return taskId ? state.tabs.filter(tab => tab.taskId === taskId) : []
}

export function selectedTabForTask<Tab extends WorkbenchTabBase>(
  state: WorkbenchState<Tab>,
  taskId: string | null,
): Tab | null {
  if (!taskId) return null
  const tabs = tabsForTask(state, taskId)
  const activeKey = state.activeByTask[taskId]
  return tabs.find(tab => tab.key === activeKey) ?? tabs.at(-1) ?? null
}

export function activeTabForTask<Tab extends WorkbenchTabBase>(
  state: WorkbenchState<Tab>,
  taskId: string | null,
): Tab | null {
  if (!taskId || state.hiddenByTask?.[taskId]) return null
  return selectedTabForTask(state, taskId)
}

export function setWorkbenchVisibility<Tab extends WorkbenchTabBase>(
  state: WorkbenchState<Tab>,
  taskId: string,
  visible: boolean,
): WorkbenchState<Tab> {
  return { ...state, hiddenByTask: { ...state.hiddenByTask, [taskId]: !visible } }
}

function isLocalFile(tab: WorkbenchTabBase): tab is WorkbenchTab {
  return 'kind' in tab && (tab.kind === 'artifact' || tab.kind === 'project-file')
}

// The preview URL resolves to a mutable path. Keep only one bounded, in-memory
// snapshot of the host's previous content while its task-owned tab is open.
function refreshTab<Tab extends WorkbenchTabBase>(current: Tab, next: Tab, activate: boolean): Tab {
  if (!isLocalFile(current) || !isLocalFile(next)) return next
  if (!activate) return current
  const before = current.preview
  if (before.content === next.preview.content && before.renderedHtml === next.preview.renderedHtml) {
    return { ...next, previous: current.previous }
  }
  if (before.renderedHtml && before.renderedHtml.length <= 1_048_576) {
    return { ...next, previous: { renderedHtml: before.renderedHtml } }
  }
  if (before.content !== null) {
    return { ...next, previous: { text: before.content, truncated: before.truncated } }
  }
  return next
}

export function openWorkbenchTab<Tab extends WorkbenchTabBase>(
  state: WorkbenchState<Tab>,
  tab: Tab,
  activate = true,
): WorkbenchState<Tab> {
  const index = state.tabs.findIndex((candidate) => candidate.key === tab.key)
  const tabs = index < 0
    ? [...state.tabs, tab]
    : state.tabs.map((candidate, candidateIndex) =>
        candidateIndex === index ? refreshTab(candidate, tab, activate) : candidate)
  return {
    hiddenByTask: activate ? { ...state.hiddenByTask, [tab.taskId]: false } : state.hiddenByTask,
    tabs,
    activeByTask: activate
      ? { ...state.activeByTask, [tab.taskId]: tab.key }
      : state.activeByTask,
  }
}

export function refreshOpenWorkbenchTab<Tab extends WorkbenchTabBase>(
  state: WorkbenchState<Tab>,
  original: Tab,
  updated: Tab,
): WorkbenchState<Tab> {
  const index = state.tabs.indexOf(original)
  if (index < 0) return state
  const tabs = state.tabs.slice()
  tabs[index] = refreshTab(original, { ...updated, key: original.key }, true)
  return { ...state, tabs }
}

export function activateWorkbenchTab<Tab extends WorkbenchTabBase>(state: WorkbenchState<Tab>, key: string): WorkbenchState<Tab> {
  const tab = state.tabs.find((candidate) => candidate.key === key)
  if (!tab) return state
  return {
    ...state,
    hiddenByTask: { ...state.hiddenByTask, [tab.taskId]: false },
    activeByTask: { ...state.activeByTask, [tab.taskId]: tab.key },
  }
}

export function closeWorkbenchTab<Tab extends WorkbenchTabBase>(state: WorkbenchState<Tab>, key: string): WorkbenchState<Tab> {
  const index = state.tabs.findIndex((candidate) => candidate.key === key)
  if (index < 0) return state
  const closing = state.tabs[index]
  const tabs = state.tabs.filter((tab) => tab.key !== key)
  if (state.activeByTask[closing.taskId] !== key) return { ...state, tabs }

  const taskTabs = tabsForTask({ ...state, tabs }, closing.taskId)
  const next = taskTabs.find((tab) => state.tabs.indexOf(tab) > index)
    ?? taskTabs.findLast((tab) => state.tabs.indexOf(tab) < index)
  const activeByTask = { ...state.activeByTask }
  if (next) activeByTask[closing.taskId] = next.key
  else delete activeByTask[closing.taskId]
  return { ...state, tabs, activeByTask }
}

export function removeTaskWorkbenchTabs<Tab extends WorkbenchTabBase>(
  state: WorkbenchState<Tab>, taskIds: ReadonlySet<string>,
): WorkbenchState<Tab> {
  const tabs = state.tabs.filter((tab) => !taskIds.has(tab.taskId))
  const activeByTask = Object.fromEntries(
    Object.entries(state.activeByTask).filter(([taskId]) => !taskIds.has(taskId)),
  )
  const hiddenByTask = Object.fromEntries(Object.entries(state.hiddenByTask ?? {}).filter(([taskId]) => !taskIds.has(taskId)))
  return { tabs, activeByTask, hiddenByTask }
}
