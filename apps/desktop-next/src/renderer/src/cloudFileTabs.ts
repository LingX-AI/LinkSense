import type { LinkSenseCloudFile, LinkSenseCloudFileReference } from '../../shared/linksense'
import { formatDateTime } from './format.ts'
import {
  activateWorkbenchTab,
  closeWorkbenchTab,
  openWorkbenchTab,
  type WorkbenchState,
  type WorkbenchTabBase,
} from './workbenchTabs.ts'

export interface CloudFileTab extends WorkbenchTabBase {
  file: LinkSenseCloudFile
}

/** Two deliverables can have the same name without sharing a revision lineage. */
export function cloudPreviewTabs(tabs: CloudFileTab[], locale: string): WorkbenchTabBase[] {
  const count = new Map<string, number>()
  for (const tab of tabs) count.set(tab.label, (count.get(tab.label) ?? 0) + 1)
  const ordinal = new Map<string, number>()
  return tabs.map(tab => {
    if (count.get(tab.label) === 1) return tab
    const index = (ordinal.get(tab.label) ?? 0) + 1
    ordinal.set(tab.label, index)
    const label = `${index} · ${tab.label}`
    return { ...tab, label, title: `${label} · ${formatDateTime(tab.file.created_at, undefined, locale)}` }
  })
}

export function cloudFileReference(file: LinkSenseCloudFile): LinkSenseCloudFileReference | null {
  if (file.kind !== 'attachment' && file.kind !== 'artifact') return null
  return {
    conversationId: file.conversation_id,
    fileId: file.id,
    kind: file.kind,
    filename: file.filename,
    mimeType: file.mime_type,
    sizeBytes: file.size_bytes,
    downloadable: file.downloadable,
  }
}

export function cloudFileTab(file: LinkSenseCloudFile): CloudFileTab {
  return {
    taskId: file.conversation_id,
    key: file.id,
    label: file.filename,
    file,
  }
}

export function openCloudFileTab(
  state: WorkbenchState<CloudFileTab>,
  file: LinkSenseCloudFile,
  failedFile: LinkSenseCloudFile | null,
): WorkbenchState<CloudFileTab> {
  const existing = state.tabs.find(tab => tab.key === file.id)
  if (existing && existing.file !== failedFile) return activateWorkbenchTab(state, file.id)
  return openWorkbenchTab(state, cloudFileTab({ ...file }))
}

export function restoreCloudFileTabs(
  state: WorkbenchState<CloudFileTab>,
  conversationId: string,
  files: LinkSenseCloudFile[],
): WorkbenchState<CloudFileTab> {
  const current = new Map(files
    .filter(file => file.conversation_id === conversationId && cloudFileReference(file))
    .map(file => [file.id, cloudFileTab(file)]))
  let restored = state
  for (const tab of state.tabs) {
    if (tab.taskId !== conversationId || !current.has(tab.key)) {
      restored = closeWorkbenchTab(restored, tab.key)
    }
  }
  return { ...restored, tabs: restored.tabs.map(tab => current.get(tab.key) ?? tab) }
}
