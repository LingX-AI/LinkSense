import {
  open,
  readdir,
  rm,
  stat,
} from 'node:fs/promises'
import path from 'node:path'

export const MAXIMUM_PREVIEW_BYTES = 64 * 1024 * 1024
export const MAXIMUM_DOWNLOAD_BYTES = 200 * 1024 * 1024

const PREVIEW_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const PREVIEW_CACHE_MAX_ENTRIES = 100

function declaredLength(response: Response): number {
  const value = Number(response.headers.get('content-length') ?? '0')
  return Number.isFinite(value) && value > 0 ? value : 0
}

export async function copyResponseToFile(
  response: Response,
  destination: string,
  maximumBytes: number,
): Promise<void> {
  const length = declaredLength(response)
  if (length > maximumBytes) {
    throw new Error('This file is too large for the desktop app')
  }
  if (!response.body) throw new Error('LinkSense returned an empty file')

  const handle = await open(destination, 'wx', 0o600)
  const reader = response.body.getReader()
  let total = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      total += chunk.value.byteLength
      if (total > maximumBytes) {
        throw new Error('This file is too large for the desktop app')
      }
      await handle.write(chunk.value)
    }
    if (total === 0) throw new Error('LinkSense returned an empty file')
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    // Windows refuses to unlink a file that still has an open handle.
    await handle.close().catch(() => undefined)
    await rm(destination, { force: true }).catch(() => undefined)
    throw error
  } finally {
    await handle.close().catch(() => undefined)
  }
}

export async function pruneCloudPreviewCache(
  cacheRoot: string,
  options: {
    maxAgeMs?: number
    maxEntries?: number
    now?: number
  } = {},
): Promise<void> {
  const maxAgeMs = options.maxAgeMs ?? PREVIEW_CACHE_MAX_AGE_MS
  const maxEntries = options.maxEntries ?? PREVIEW_CACHE_MAX_ENTRIES
  const now = options.now ?? Date.now()
  const entries = await readdir(cacheRoot, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    },
  )
  const directories = await Promise.all(
    entries
      .filter(entry => entry.isDirectory() && entry.name.startsWith('preview-'))
      .map(async entry => {
        const value = path.join(cacheRoot, entry.name)
        const info = await stat(value).catch(() => null)
        return info
          ? { path: value, mtimeMs: info.mtimeMs }
          : null
      }),
  )
  const ordered = directories
    .filter((entry): entry is { path: string; mtimeMs: number } => entry !== null)
    .sort((left, right) => right.mtimeMs - left.mtimeMs)
  await Promise.all(
    ordered
      .filter(
        (entry, index) =>
          index >= maxEntries || now - entry.mtimeMs > maxAgeMs,
      )
      .map(entry => rm(entry.path, { recursive: true, force: true })),
  )
}
