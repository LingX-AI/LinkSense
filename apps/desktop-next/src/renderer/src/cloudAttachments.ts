import type {
  LinkSenseCloudFile,
  LinkSenseCloudPickedFile,
} from '../../shared/linksense'

export interface CloudAttachmentDraft {
  id: string
  path: string | null
  name: string
  size: number
  mimeType: string | null
  state: 'ready' | 'uploading' | 'uploaded' | 'error'
  fileId?: string
  pastedImage?: File
}

let nextId = 1
type AttachmentInput = Omit<LinkSenseCloudPickedFile, 'path'> & { path: string | null; pastedImage?: File }

export function cloudAttachmentDraft(
  file: AttachmentInput,
): CloudAttachmentDraft {
  return {
    ...file,
    id: `cloud-attachment-${nextId++}`,
    state: 'ready',
  }
}

export function mergeCloudAttachments(
  current: CloudAttachmentDraft[],
  incoming: AttachmentInput[],
): { attachments: CloudAttachmentDraft[]; duplicates: number } {
  const seen = new Set(current.map(file => file.path))
  const additions: CloudAttachmentDraft[] = []
  let duplicates = 0
  for (const file of incoming) {
    if (file.path && seen.has(file.path)) {
      duplicates += 1
      continue
    }
    if (file.path) seen.add(file.path)
    additions.push(cloudAttachmentDraft(file))
  }
  return { attachments: [...current, ...additions], duplicates }
}

export function stagedCloudAttachment(
  file: LinkSenseCloudFile,
): CloudAttachmentDraft | null {
  if (
    file.kind !== 'attachment' ||
    file.status !== 'staged' ||
    file.turn_id !== null
  ) {
    return null
  }
  return {
    id: `cloud-staged-${file.id}`,
    path: null,
    name: file.filename,
    size: file.size_bytes,
    mimeType: file.mime_type,
    state: 'uploaded',
    fileId: file.id,
  }
}

export function stagedCloudAttachments(
  files: LinkSenseCloudFile[],
): CloudAttachmentDraft[] {
  return files.flatMap((file): CloudAttachmentDraft[] => {
    const draft = stagedCloudAttachment(file)
    return draft ? [draft] : []
  })
}

export function cloudFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`
}
