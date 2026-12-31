import type { Attachment, Part } from '../../shared/protocol'
import type { TFunction } from 'i18next'

export type AttachmentDraft =
  | { id: string; type: 'image'; name: string; mime_type: string; data: string }
  | { id: string; type: 'file'; name: string; path: string }

export interface AttachmentBatch {
  drafts: AttachmentDraft[]
  notices: string[]
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024
let nextDraft = 1
const uid = () => String(nextDraft++)

function basename(path: string): string {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || path
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export async function draftsFromFiles(
  files: Iterable<File>,
  t: TFunction,
): Promise<AttachmentBatch> {
  const drafts: AttachmentDraft[] = []
  const notices: string[] = []
  for (const file of files) {
    const path = await window.linksense.pathForFile(file)
    if (file.type.startsWith('image/') && file.size <= MAX_IMAGE_BYTES) {
      try {
        drafts.push({
          id: uid(),
          type: 'image',
          name: file.name || t('chat.composer.imageFallback'),
          mime_type: file.type,
          data: await readBase64(file),
        })
      } catch {
        notices.push(
          t('chat.composer.attachmentNotice.readFailed', {
            name: file.name || t('chat.composer.imageFallback'),
          }),
        )
      }
    } else if (path) {
      drafts.push({ id: uid(), type: 'file', name: basename(path), path })
      if (file.type.startsWith('image/') && file.size > MAX_IMAGE_BYTES) {
        notices.push(
          t('chat.composer.attachmentNotice.tooLargeAsFile', {
            name: file.name || t('chat.composer.imageFallback'),
          }),
        )
      }
    } else if (file.type.startsWith('image/') && file.size > MAX_IMAGE_BYTES) {
      notices.push(
        t('chat.composer.attachmentNotice.tooLargeImage', {
          name: file.name || t('chat.composer.imageFallback'),
        }),
      )
    } else {
      notices.push(
        t('chat.composer.attachmentNotice.couldNotAttach', {
          name: file.name || t('chat.composer.fileFallback'),
        }),
      )
    }
  }
  return { drafts, notices }
}

export function draftsFromPaths(paths: string[]): AttachmentDraft[] {
  return paths.map((path) => ({ id: uid(), type: 'file', name: basename(path), path }))
}

export function draftsFromParts(parts: Part[], t: TFunction): AttachmentDraft[] {
  return parts.flatMap((part): AttachmentDraft[] => {
    if (part.type === 'image') {
      return [
        {
          id: uid(),
          type: 'image',
          name: t('chat.composer.attachedImage'),
          mime_type: part.mime_type,
          data: part.data,
        },
      ]
    }
    if (part.type === 'file') {
      return [{ id: uid(), type: 'file', name: part.name, path: part.path }]
    }
    return []
  })
}

export function toAttachment(draft: AttachmentDraft): Attachment {
  return draft.type === 'image'
    ? { type: 'image', mime_type: draft.mime_type, data: draft.data }
    : { type: 'file', path: draft.path }
}

export function mergeDrafts(
  current: AttachmentDraft[],
  incoming: AttachmentDraft[],
): { drafts: AttachmentDraft[]; duplicateNames: string[] } {
  // Reuse the original data strings. The header and length alone can match distinct screenshots.
  const paths = new Set<string>()
  const images = new Map<string, Set<string>>()
  const remember = (draft: AttachmentDraft) => {
    if (draft.type === 'file') {
      if (paths.has(draft.path)) return false
      paths.add(draft.path)
    } else {
      let data = images.get(draft.mime_type)
      if (!data) {
        data = new Set()
        images.set(draft.mime_type, data)
      }
      if (data.has(draft.data)) return false
      data.add(draft.data)
    }
    return true
  }
  current.forEach(remember)
  const drafts = [...current]
  const duplicateNames: string[] = []
  for (const draft of incoming) {
    if (remember(draft)) drafts.push(draft)
    else duplicateNames.push(draft.name)
  }
  return { drafts, duplicateNames }
}
