import { z } from 'zod'
import type { ProjectFileSearchResult } from './protocol'

export const mentionSpan = z.strictObject({ from: z.int().nonnegative(), to: z.int().positive() })
export type MentionSpan = z.infer<typeof mentionSpan>
export const sideChatMentionLimit = 20

// Drafts and messages keep the actual prompt. Only explicit picker choices become widgets.
export function validMentions(text: string, spans: readonly MentionSpan[]): MentionSpan[] {
  let end = 0
  return spans.filter(({ from, to }) => {
    if (from < end || to <= from + 1 || to > text.length ||
      !/^@[^/\s][^\n\r]*$/u.test(text.slice(from, to))) return false
    end = to
    return true
  })
}

const searchResultLimit = 50
export const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const ignored = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'target', 'cache', '__pycache__'])

// Apply the same exclusions to incoming paths as to the visible directory entries.
export function visible(name: string): boolean {
  return name.length > 0 && !name.startsWith('.') && !ignored.has(name.toLowerCase()) &&
    !/[\p{Cc}\p{Cf}\\/:"*?<>|]|[ .]$/u.test(name) &&
    !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/iu.test(name)
}

export function workspacePath(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096) return
  const path = value.replace(/^\$WORKSPACE\//u, '')
  const segments = path.split('/')
  if (segments.length <= 64 && segments.every(visible)) return path
}

const searchText = (value: string) => value.toLocaleLowerCase()

function searchRank(item: ProjectFileSearchResult, query: string, scoped: boolean): number {
  if (!query) return item.directory ? 1 : 2
  const name = searchText(item.name)
  const pathName = scoped ? name : searchText(item.path)
  if (pathName === query) return 0
  if (name === query) return 1
  if (pathName.startsWith(query)) return 2
  if (name.startsWith(query)) return 3
  if (name.includes(query)) return 4
  if (pathName.includes(query)) return 5
  let cursor = 0
  for (const character of query) {
    cursor = pathName.indexOf(character, cursor)
    if (cursor < 0) return Number.POSITIVE_INFINITY
    cursor += 1
  }
  return 6
}

export function matchingProjectFiles(entries: readonly ProjectFileSearchResult[], query: string): ProjectFileSearchResult[] {
  const prefix = query.slice(0, query.lastIndexOf('/') + 1)
  const scoped = !query || !!prefix
  const term = searchText(query.slice(prefix.length).trim())
  return entries.filter(item => !scoped || item.path === prefix + item.name)
    .map(item => ({ item, rank: searchRank(item, term, scoped) }))
    .filter(({ rank }) => Number.isFinite(rank))
    .sort((a, b) => a.rank - b.rank || names.compare(a.item.path, b.item.path))
    .slice(0, searchResultLimit)
    .map(({ item }) => item)
}
