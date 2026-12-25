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

function storedIds(storage: ReviewStorage, scope: string): Set<string> {
  const value: unknown = JSON.parse(storage.getItem(storagePrefix + scope) ?? '[]')
  return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])
}

export function readReviewedFiles(storage: ReviewStorage, scope: string): Set<string> {
  try {
    return storedIds(storage, scope)
  } catch {
    return new Set()
  }
}

export function setFileReviewed(
  storage: ReviewStorage | null, scope: string | undefined, id: string, reviewed: boolean,
  previous: ReadonlySet<string> = new Set(),
): Set<string> {
  function update(ids: Set<string>) {
    if (reviewed) ids.add(id)
    else ids.delete(id)
    return ids
  }

  if (storage && scope) {
    try {
      // A message view may contain only a subset of the files in this session.
      const ids = update(storedIds(storage, scope))
      storage.setItem(storagePrefix + scope, JSON.stringify([...ids]))
      return ids
    } catch { /* Keep the current dialog usable when storage is unavailable or full. */ }
  }
  return update(new Set(previous))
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
