import type { LinkSenseCloudFile } from '../../shared/linksense'
import type { Part } from '../../shared/protocol'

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
