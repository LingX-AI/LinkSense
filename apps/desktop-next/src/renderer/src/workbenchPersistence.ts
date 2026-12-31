import type { ArtifactPreview, ProjectFilePreview } from '../../shared/protocol.ts'
import type { SideChatTarget } from '../../shared/side-chat.ts'
import {
  artifactTab,
  projectFileTab,
  type ChangeWorkbenchTab,
  type LocalWorkbenchTab,
  type SideChatWorkbenchTab,
  type WorkbenchState,
} from './workbenchTabs.ts'

/** Versioned, bounded localStorage key for open workbench tabs and selection. */
export const WORKBENCH_STORAGE_KEY = 'linksense.workbench.v1'
export const WORKBENCH_STORAGE_VERSION = 1
export const WORKBENCH_STORAGE_LIMIT = 2_000_000
export const WORKBENCH_MAX_TABS = 40

interface PersistedTabBase {
  key: string
  taskId: string
  label: string
  /** Position in the original flattened tab list, so async re-inspection restores order. */
  order: number
}

export type PersistedFileTab =
  | (PersistedTabBase & { kind: 'artifact'; path: string })
  | (PersistedTabBase & { kind: 'project-file'; path: string })

export type PersistedWorkbenchTab =
  | (PersistedTabBase & { kind: 'changes'; messageId?: string; path?: string; revision: number })
  | (PersistedTabBase & { kind: 'side-chat'; target: SideChatTarget })
  | PersistedFileTab

export interface PersistedWorkbench {
  version: typeof WORKBENCH_STORAGE_VERSION
  tabs: PersistedWorkbenchTab[]
  activeByTask: Record<string, string>
  hiddenByTask: Record<string, boolean>
}

export interface WorkbenchFileLoaders {
  artifact(taskId: string, path: string): Promise<ArtifactPreview>
  projectFile(taskId: string, path: string): Promise<ProjectFilePreview>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Persist layout and tab descriptors only — previews and never-saved snapshots are transient. */
export function serializeWorkbench(state: WorkbenchState<LocalWorkbenchTab>): string {
  const tabs: PersistedWorkbenchTab[] = []
  state.tabs.forEach((tab, order) => {
    const base = { key: tab.key, taskId: tab.taskId, label: tab.label, order }
    switch (tab.kind) {
      case 'changes':
        tabs.push({
          ...base, kind: 'changes', revision: tab.revision,
          ...(tab.messageId ? { messageId: tab.messageId } : {}),
          ...(tab.path ? { path: tab.path } : {}),
        })
        break
      case 'artifact':
        tabs.push({ ...base, kind: 'artifact', path: tab.preview.path })
        break
      case 'project-file':
        tabs.push({ ...base, kind: 'project-file', path: tab.preview.path })
        break
      case 'side-chat':
        tabs.push({ ...base, kind: 'side-chat', target: tab.target })
        break
    }
  })
  const taskIds = new Set(tabs.map(tab => tab.taskId))
  const activeByTask: Record<string, string> = {}
  for (const [taskId, key] of Object.entries(state.activeByTask)) {
    if (!taskId || !key || !taskIds.has(taskId)) continue
    if (tabs.some(tab => tab.taskId === taskId && tab.key === key)) activeByTask[taskId] = key
  }
  const hiddenByTask: Record<string, boolean> = {}
  for (const [taskId, hidden] of Object.entries(state.hiddenByTask ?? {})) {
    if (taskId && hidden && taskIds.has(taskId)) hiddenByTask[taskId] = true
  }
  return JSON.stringify({
    version: WORKBENCH_STORAGE_VERSION,
    tabs,
    activeByTask,
    hiddenByTask,
  } satisfies PersistedWorkbench)
}

function parseSideChatTarget(value: unknown): SideChatTarget | null {
  if (!isRecord(value) || typeof value.taskId !== 'string' || !value.taskId) return null
  if (!isRecord(value.source)) return null
  const { messageId, text } = value.source
  if (typeof messageId !== 'string' || !messageId || typeof text !== 'string' || !text) return null
  const source = { messageId, text }
  if (value.location === 'local') {
    if (value.agent !== 'codex' && value.agent !== 'claude') return null
    return {
      location: 'local',
      taskId: value.taskId,
      source,
      agent: value.agent,
      ...(typeof value.model === 'string' && value.model ? { model: value.model } : {}),
      ...(typeof value.effort === 'string' && value.effort ? { effort: value.effort } : {}),
    }
  }
  if (value.location === 'cloud') {
    if (typeof value.accountScope !== 'string' || !value.accountScope) return null
    return { location: 'cloud', taskId: value.taskId, source, accountScope: value.accountScope }
  }
  return null
}

function parseTab(value: unknown): PersistedWorkbenchTab | null {
  if (!isRecord(value)) return null
  const { key, taskId, label, kind, order } = value
  if (typeof key !== 'string' || !key) return null
  if (typeof taskId !== 'string' || !taskId) return null
  if (typeof label !== 'string' || !label) return null
  if (typeof order !== 'number' || !Number.isFinite(order)) return null
  const base = { key, taskId, label, order }
  switch (kind) {
    case 'changes': {
      const revision = typeof value.revision === 'number' && Number.isFinite(value.revision) ? value.revision : 0
      return {
        ...base, kind: 'changes', revision,
        ...(typeof value.messageId === 'string' && value.messageId ? { messageId: value.messageId } : {}),
        ...(typeof value.path === 'string' && value.path ? { path: value.path } : {}),
      }
    }
    case 'artifact':
    case 'project-file': {
      if (typeof value.path !== 'string' || !value.path) return null
      return { ...base, kind, path: value.path }
    }
    case 'side-chat': {
      const target = parseSideChatTarget(value.target)
      return target ? { ...base, kind: 'side-chat', target } : null
    }
    default:
      return null
  }
}

function parseStringMap(value: unknown): Record<string, string> {
  const result: Record<string, string> = {}
  if (!isRecord(value)) return result
  for (const [key, child] of Object.entries(value)) {
    if (key && typeof child === 'string' && child) result[key] = child
  }
  return result
}

function parseBooleanMap(value: unknown): Record<string, boolean> {
  const result: Record<string, boolean> = {}
  if (!isRecord(value)) return result
  for (const [key, child] of Object.entries(value)) {
    if (key && typeof child === 'boolean') result[key] = child
  }
  return result
}

/** Malformed, stale-version, or oversized payloads degrade to "nothing to restore". */
export function parsePersistedWorkbench(raw: string | null): PersistedWorkbench | null {
  if (!raw || raw.length > WORKBENCH_STORAGE_LIMIT) return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(value) || value.version !== WORKBENCH_STORAGE_VERSION || !Array.isArray(value.tabs)) return null
  const seen = new Set<string>()
  const tabs: PersistedWorkbenchTab[] = []
  for (const entry of value.tabs) {
    if (tabs.length >= WORKBENCH_MAX_TABS) break
    const tab = parseTab(entry)
    if (!tab || seen.has(tab.key)) continue
    seen.add(tab.key)
    tabs.push(tab)
  }
  tabs.sort((a, b) => a.order - b.order)
  return {
    version: WORKBENCH_STORAGE_VERSION,
    tabs,
    activeByTask: parseStringMap(value.activeByTask),
    hiddenByTask: parseBooleanMap(value.hiddenByTask),
  }
}

export function persistedFileTabs(persisted: PersistedWorkbench): PersistedFileTab[] {
  return persisted.tabs.filter((tab): tab is PersistedFileTab => tab.kind === 'artifact' || tab.kind === 'project-file')
}

function restoredChangesTab(tab: Extract<PersistedWorkbenchTab, { kind: 'changes' }>): ChangeWorkbenchTab {
  return {
    kind: 'changes', key: tab.key, taskId: tab.taskId, label: tab.label, revision: tab.revision,
    ...(tab.messageId ? { messageId: tab.messageId } : {}),
    ...(tab.path ? { path: tab.path } : {}),
  }
}

function restoredSideChatTab(tab: Extract<PersistedWorkbenchTab, { kind: 'side-chat' }>): SideChatWorkbenchTab {
  return { kind: 'side-chat', key: tab.key, taskId: tab.taskId, label: tab.label, target: tab.target }
}

/** Rebuild a preview tab once the host has re-inspected its file; keep the persisted key stable. */
export function restoredFileTab(
  tab: PersistedFileTab,
  preview: ArtifactPreview | ProjectFilePreview,
): LocalWorkbenchTab {
  if (tab.kind === 'artifact') {
    return { ...artifactTab(tab.taskId, preview as ArtifactPreview), key: tab.key }
  }
  return { ...projectFileTab(tab.taskId, preview as ProjectFilePreview), key: tab.key }
}

/**
 * Interleave synchronous tabs (changes / side-chat) with whichever file tabs
 * the host successfully re-inspected, then drop selections that point at
 * tabs which no longer exist.
 */
export function buildRestoredWorkbench(
  persisted: PersistedWorkbench,
  loadedFiles: ReadonlyMap<string, LocalWorkbenchTab> = new Map(),
): WorkbenchState<LocalWorkbenchTab> {
  const tabs: LocalWorkbenchTab[] = []
  for (const tab of persisted.tabs) {
    if (tab.kind === 'changes') tabs.push(restoredChangesTab(tab))
    else if (tab.kind === 'side-chat') tabs.push(restoredSideChatTab(tab))
    else {
      const loaded = loadedFiles.get(tab.key)
      if (loaded) tabs.push(loaded)
    }
  }
  const taskIds = new Set(tabs.map(tab => tab.taskId))
  const keys = new Set(tabs.map(tab => tab.key))
  const activeByTask: Record<string, string | undefined> = {}
  for (const [taskId, key] of Object.entries(persisted.activeByTask)) {
    if (taskIds.has(taskId) && keys.has(key)) activeByTask[taskId] = key
  }
  const hiddenByTask: Record<string, boolean> = {}
  for (const [taskId, hidden] of Object.entries(persisted.hiddenByTask)) {
    if (taskIds.has(taskId)) hiddenByTask[taskId] = hidden
  }
  return { tabs, activeByTask, hiddenByTask }
}