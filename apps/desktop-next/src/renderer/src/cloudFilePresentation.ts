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

type WorkspaceFileEntry = { path: string; file: LinkSenseCloudFile }
type WorkspaceEditEntry = { path?: string; previousPath?: string; operation: string }
type WorkspaceContribution = { files: WorkspaceFileEntry[]; edits: WorkspaceEditEntry[] }

const EMPTY_CONTRIBUTION: WorkspaceContribution = { files: [], edits: [] }
const workspaceContributionCache = new WeakMap<Message, WorkspaceContribution>()

function workspaceContribution(message: Message): WorkspaceContribution {
  const cached = workspaceContributionCache.get(message)
  if (cached) return cached
  const files: WorkspaceFileEntry[] = []
  for (const kind of ['cloud.attachment', 'cloud.artifact'] as const) {
    for (const file of cloudFilesFromParts(message.parts, kind)) {
      const path = workspacePath(file.workspacePath)
      if (path) files.push({ path, file })
    }
  }
  const edits = messageFileEdits(message).map(edit => ({
    path: edit.path,
    previousPath: edit.previousPath,
    operation: edit.operation,
  }))
  const contribution = files.length || edits.length ? { files, edits } : EMPTY_CONTRIBUTION
  workspaceContributionCache.set(message, contribution)
  return contribution
}

function buildCloudWorkspaceFiles(taskId: string, messages: readonly Message[]): Map<string, LinkSenseCloudFile | null> {
  const files = new Map<string, LinkSenseCloudFile | null>()
  for (const message of messages) {
    if (message.task_id !== taskId) continue
    const contribution = workspaceContribution(message)
    for (const { path, file } of contribution.files) {
      if (file.conversation_id === taskId) files.set(path, file)
    }
    for (const edit of contribution.edits) {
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

export function cloudWorkspaceFiles(taskId: string, messages: readonly Message[]): Map<string, LinkSenseCloudFile | null> {
  return buildCloudWorkspaceFiles(taskId, messages)
}

export interface CloudWorkspaceFilesCache {
  files(taskId: string, messages: readonly Message[]): Map<string, LinkSenseCloudFile | null>
}

/**
 * Reuse the derived workspace file map while streaming clones only text-only
 * messages. Messages with file parts or edits invalidate the cache on identity change.
 */
export function createCloudWorkspaceFilesCache(): CloudWorkspaceFilesCache {
  let previousTaskId: string | null = null
  let previousContributions: readonly WorkspaceContribution[] = []
  let previousFiles: Map<string, LinkSenseCloudFile | null> = new Map()
  return {
    files(taskId, messages) {
      const contributions = messages.map(message =>
        message.task_id === taskId ? workspaceContribution(message) : EMPTY_CONTRIBUTION)
      const unchanged = taskId === previousTaskId &&
        contributions.length === previousContributions.length &&
        contributions.every((entry, index) => entry === previousContributions[index])
      if (!unchanged) {
        previousFiles = buildCloudWorkspaceFiles(taskId, messages)
        previousTaskId = taskId
        previousContributions = contributions
      }
      return previousFiles
    },
  }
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
