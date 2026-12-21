import { randomUUID } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  rename,
  rm,
  stat,
} from 'node:fs/promises'
import path from 'node:path'

import type {
  LinkSenseCloudFile,
  LinkSenseCloudFileReference,
  LinkSenseCloudPickedFile,
} from '../shared/linksense'
import type { ArtifactPreview } from '../shared/protocol'
import { inspectArtifact } from './artifact-host'
import {
  copyResponseToFile,
  MAXIMUM_DOWNLOAD_BYTES,
  MAXIMUM_PREVIEW_BYTES,
  pruneCloudPreviewCache,
} from './cloud-file-transfer.ts'
import type { LinkSenseCloudClient } from './linksense-cloud'
import { inspectProjectFilePreview } from './project-file-preview'

const MAXIMUM_UPLOAD_BYTES = 200 * 1024 * 1024

function safeName(value: string): string {
  const name = path.basename(value).replace(/[\u0000-\u001f\u007f]/gu, '').trim()
  return name && name !== '.' && name !== '..' ? name : 'file'
}

export async function cloudFileMetadata(
  value: unknown,
): Promise<LinkSenseCloudPickedFile> {
  if (typeof value !== 'string' || !path.isAbsolute(value)) {
    throw new Error('Choose a valid local file')
  }
  const info = await stat(value)
  if (!info.isFile()) throw new Error('Only files can be attached')
  if (info.size <= 0) throw new Error('Empty files cannot be attached')
  if (info.size > MAXIMUM_UPLOAD_BYTES) {
    throw new Error('The file is too large to attach')
  }
  return {
    path: value,
    name: path.basename(value),
    size: info.size,
    mimeType: null,
  }
}

export async function uploadCloudFile(
  client: LinkSenseCloudClient,
  conversationId: string,
  filePath: unknown,
  accountScope: string,
): Promise<LinkSenseCloudFile> {
  const metadata = await cloudFileMetadata(filePath)
  return client.uploadAttachment(
    conversationId,
    metadata.name,
    await openAsBlob(metadata.path),
    accountScope,
  )
}

export async function inspectCloudFile(
  client: LinkSenseCloudClient,
  cacheRoot: string,
  value: unknown,
): Promise<ArtifactPreview> {
  const file = parseFileReference(value)
  await mkdir(cacheRoot, { recursive: true, mode: 0o700 })
  await pruneCloudPreviewCache(cacheRoot)
  const directory = await mkdtemp(path.join(cacheRoot, 'preview-'))
  try {
    const name = safeName(file.filename)
    let response = await client.fileContent(
      file.conversationId,
      file.fileId,
      file.kind,
    )
    if (!response.ok && file.kind === 'artifact' && file.downloadable) {
      response = await client.fileDownload(
        file.conversationId,
        file.fileId,
        file.kind,
      )
    }
    if (!response.ok) {
      throw new Error(`File preview failed (HTTP ${response.status})`)
    }
    const cached = path.join(directory, name)
    await copyResponseToFile(response, cached, MAXIMUM_PREVIEW_BYTES)
    return file.kind === 'artifact'
      ? inspectArtifact('cloud-preview', directory, {
          path: name,
          title: file.filename,
          id: file.fileId,
        })
      : inspectProjectFilePreview(directory, { path: name })
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

export async function downloadCloudFile(
  client: LinkSenseCloudClient,
  value: unknown,
  destination: string,
): Promise<void> {
  const file = parseFileReference(value)
  const response = await client.fileDownload(
    file.conversationId,
    file.fileId,
    file.kind,
  )
  if (!response.ok) {
    throw new Error(`File download failed (HTTP ${response.status})`)
  }
  const temporary = path.join(
    path.dirname(destination),
    `.${path.basename(destination)}.${randomUUID()}.tmp`,
  )
  try {
    await copyResponseToFile(response, temporary, MAXIMUM_DOWNLOAD_BYTES)
    await rename(temporary, destination)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

export function parseFileReference(value: unknown): LinkSenseCloudFileReference {
  if (!value || typeof value !== 'object') {
    throw new Error('Invalid cloud file')
  }
  const record = value as Record<string, unknown>
  if (
    typeof record.conversationId !== 'string' ||
    typeof record.fileId !== 'string' ||
    (record.kind !== 'attachment' && record.kind !== 'artifact') ||
    typeof record.filename !== 'string' ||
    record.filename.length === 0 ||
    typeof record.sizeBytes !== 'number' ||
    !Number.isFinite(record.sizeBytes) ||
    record.sizeBytes < 0 ||
    typeof record.downloadable !== 'boolean' ||
    (record.mimeType !== null && typeof record.mimeType !== 'string')
  ) {
    throw new Error('Invalid cloud file')
  }
  return {
    conversationId: record.conversationId,
    fileId: record.fileId,
    kind: record.kind,
    filename: record.filename,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    downloadable: record.downloadable,
  }
}
