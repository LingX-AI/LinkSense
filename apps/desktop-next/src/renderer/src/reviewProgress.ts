import type { ChangedFile } from './fileChanges.ts'

export type ReviewStorage = Pick<Storage, 'getItem' | 'setItem'>

const storagePrefix = 'linksense:change-review:'

function hash(value: string): string {
  let result = 2166136261
  for (let index = 0; index < value.length; index++) {
    result ^= value.charCodeAt(index)
    result = Math.imul(result, 16777619)
  }
  return (result >>> 0).toString(36)
}

/** Identity of a file's latest edit; any new edit produces a different id. */
export function reviewFileId(file: ChangedFile): string {
  const { latest, edits } = file
  const change = latest.diff
    ? latest.diff.hunks.map(hunk => [hunk.oldStart, hunk.oldLines, hunk.newStart, hunk.newLines, ...hunk.lines])
    : null
  const payload = [latest.path, latest.previousPath ?? '', latest.operation, edits.length, change]
  return `${file.path}:${hash(JSON.stringify(payload))}`
}

export function readReviewedFiles(storage: ReviewStorage, scope: string): Set<string> {
  try {
    const value: unknown = JSON.parse(storage.getItem(storagePrefix + scope) ?? '[]')
    return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])
  } catch {
    return new Set()
  }
}

export function writeReviewedFiles(storage: ReviewStorage, scope: string, ids: Iterable<string>): void {
  try {
    storage.setItem(storagePrefix + scope, JSON.stringify([...ids]))
  } catch {
    // Review progress is best-effort when storage is unavailable or full.
  }
}

/** Next file after the current one that still needs review, wrapping to the start. */
export function nextUnreviewedPath(
  files: readonly ChangedFile[],
  fileIds: ReadonlyMap<string, string>,
  currentPath: string,
  reviewed: ReadonlySet<string>,
): string | null {
  const current = files.findIndex(file => file.path === currentPath)
  if (current < 0) return null
  for (let step = 1; step < files.length; step++) {
    const file = files[(current + step) % files.length]
    if (!reviewed.has(fileIds.get(file.path) ?? '')) return file.path
  }
  return null
}

/** File before or after the current one, wrapping at both ends. */
export function adjacentPath(
  files: readonly ChangedFile[],
  currentPath: string,
  step: 1 | -1,
): string | null {
  if (files.length < 2) return null
  const current = files.findIndex(file => file.path === currentPath)
  if (current < 0) return null
  return files[(current + step + files.length) % files.length].path
}
