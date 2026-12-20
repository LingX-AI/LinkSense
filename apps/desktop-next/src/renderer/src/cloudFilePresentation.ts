import type { LinkSenseCloudFile } from '../../shared/linksense'
import type { Message, Part, ProjectFileSearchResult } from '../../shared/protocol'
import { matchingProjectFiles, workspacePath } from '../../shared/project-mentions.ts'
import { messageFileEdits } from './fileChanges.ts'

export type CloudFilePartKind = 'cloud.attachment' | 'cloud.artifact'

export function cloudFilePart(
  kind: CloudFilePartKind,
  file: LinkSenseCloudFile,
): Part {
  return { type: 'event', kind, data: { file } }
}

export function cloudFilesFromParts(
  parts: Part[],
  kind: CloudFilePartKind,
): LinkSenseCloudFile[] {
  return parts.flatMap((part): LinkSenseCloudFile[] => {
    if (part.type !== 'event' || part.kind !== kind) return []
    const data =
      part.data && typeof part.data === 'object'
        ? part.data as { file?: unknown }
        : {}
    return isCloudFile(data.file) ? [data.file] : []
  })
}

function isCloudFile(value: unknown): value is LinkSenseCloudFile {
  if (!value || typeof value !== 'object') return false
  const file = value as Record<string, unknown>
  return (
    typeof file.id === 'string' &&
    typeof file.conversation_id === 'string' &&
    (file.kind === 'attachment' || file.kind === 'artifact') &&
    typeof file.filename === 'string' &&
    typeof file.size_bytes === 'number'
  )
}

export function cloudWorkspaceFiles(taskId: string, messages: readonly Message[]): Map<string, LinkSenseCloudFile | null> {
  const files = new Map<string, LinkSenseCloudFile | null>()
  for (const message of messages) {
    if (message.task_id !== taskId) continue
    for (const kind of ['cloud.attachment', 'cloud.artifact'] as const) {
      for (const file of cloudFilesFromParts(message.parts, kind)) {
        const path = workspacePath(file.workspacePath)
        if (path && file.conversation_id === taskId) files.set(path, file)
      }
    }
    for (const edit of messageFileEdits(message)) {
      const previous = workspacePath(edit.previousPath)
      if (previous && edit.operation === 'rename') files.delete(previous)
      const path = workspacePath(edit.path)
      if (!path) continue
      if (edit.operation === 'delete') files.delete(path)
      else if (!files.has(path)) files.set(path, null)
    }
  }
  return files
}

// Cloud transcripts expose known files, not a local working directory.
export function cloudMentionIndex(taskId: string, messages: readonly Message[]): ProjectFileSearchResult[] {
  const entries = new Map<string, ProjectFileSearchResult>()
  for (const file of cloudWorkspaceFiles(taskId, messages).keys()) {
    let path = ''
    for (const name of file.split('/')) {
      path = path ? `${path}/${name}` : name
      entries.set(path, { name, path, directory: path !== file })
    }
  }
  return [...entries.values()]
}

export function cloudMentionResultsFromIndex(
  index: readonly ProjectFileSearchResult[],
  query: string,
): ProjectFileSearchResult[] {
  return matchingProjectFiles(index, query)
}

export function cloudMentionResults(taskId: string, messages: readonly Message[], query: string): ProjectFileSearchResult[] {
  return cloudMentionResultsFromIndex(cloudMentionIndex(taskId, messages), query)
}
