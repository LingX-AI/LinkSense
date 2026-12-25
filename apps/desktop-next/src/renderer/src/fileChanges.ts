import { parsePatch, structuredPatch, type StructuredPatchHunk } from 'diff'
import { z } from 'zod'
import { isSensitiveFileChangePath, MAX_FILE_CHANGE_PREVIEW_BYTES } from '@linksense/shared'
import type { Message, Part } from '../../shared/protocol'

const MAX_LINES = 24_000
const encoder = new TextEncoder()
const pathSchema = z.string().min(1).max(8192).refine(path => !path.includes('\0'))
const hunkSchema = z.object({
  oldStart: z.int().nonnegative(), oldLines: z.int().nonnegative(),
  newStart: z.int().nonnegative(), newLines: z.int().nonnegative(),
  lines: z.array(z.string()).max(MAX_LINES),
})
const fileSchema = z.object({
  path: pathSchema, previousPath: pathSchema.optional(),
  operation: z.enum(['add', 'update', 'delete', 'rename', 'write']),
  // Validate previews independently so a missing or oversized patch never hides the file.
  diff: z.unknown().optional(), hunks: z.unknown().optional(),
  before: z.unknown().optional(), after: z.unknown().optional(),
})
const eventSchema = z.object({
  schema_version: z.literal(1), tool_call_id: z.string().min(1), files: z.array(z.unknown()),
})

type ReportedChange = z.infer<typeof fileSchema>

interface FileDiff {
  added: number
  removed: number
  hunks: StructuredPatchHunk[]
}

export interface RecordedEdit {
  path: string
  previousPath?: string
  operation: ReportedChange['operation']
  diff: FileDiff | null
}

export interface ChangedFile {
  path: string
  latest: RecordedEdit
  edits: RecordedEdit[]
}

type DiffRow = { kind: 'context' | 'add' | 'delete' | 'note'; before: number | null; after: number | null; text: string }

function boundedText(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= MAX_FILE_CHANGE_PREVIEW_BYTES &&
    !value.includes('\0') ? value : undefined
}

function preview(file: ReportedChange): FileDiff | null {
  if (isSensitiveFileChangePath(file.path) ||
      (file.previousPath && isSensitiveFileChangePath(file.previousPath))) return null
  let hunks: StructuredPatchHunk[]
  const patch = boundedText(file.diff)
  if (patch !== undefined) {
    if (encoder.encode(patch).length > MAX_FILE_CHANGE_PREVIEW_BYTES) return null
    if (file.operation === 'rename' && !patch.trim()) return { added: 0, removed: 0, hunks: [] }
    try {
      const parsed = parsePatch(patch.replaceAll('\r\n', '\n'))
      if (parsed.length !== 1 || !parsed[0].hunks.length) return null
      hunks = parsed[0].hunks
    } catch {
      return null
    }
  } else if (Array.isArray(file.hunks)) {
    const parsed = z.array(hunkSchema).max(MAX_LINES).safeParse(file.hunks)
    if (!parsed.success || !parsed.data.length) return null
    hunks = parsed.data
  } else {
    const before = file.operation === 'add' ? '' : boundedText(file.before)
    const after = file.operation === 'delete' ? '' : boundedText(file.after)
    if (before === undefined || after === undefined ||
      encoder.encode(before).length + encoder.encode(after).length > MAX_FILE_CHANGE_PREVIEW_BYTES) return null
    // Reuse jsdiff for complete file versions. Bound adversarial or very large comparisons.
    const computed = structuredPatch('', '', before, after, '', '', { context: 3, timeout: 30, maxEditLength: MAX_LINES })
    if (!computed) return null
    hunks = computed.hunks
  }

  let added = 0
  let removed = 0
  let lines = 0
  let size = 0
  let oldEnd = 0
  let newEnd = 0
  for (const hunk of hunks) {
    lines += hunk.lines.length
    if (lines > MAX_LINES || hunk.oldStart < oldEnd || hunk.newStart < newEnd ||
      !Number.isSafeInteger(hunk.oldStart + hunk.oldLines) ||
      !Number.isSafeInteger(hunk.newStart + hunk.newLines) ||
      hunk.oldLines + hunk.newLines === 0 ||
      (hunk.oldLines > 0 && hunk.oldStart < 1) || (hunk.newLines > 0 && hunk.newStart < 1)) return null
    oldEnd = hunk.oldStart + hunk.oldLines
    newEnd = hunk.newStart + hunk.newLines
    let oldLines = 0
    let newLines = 0
    for (const row of hunk.lines) {
      if (row.length > MAX_FILE_CHANGE_PREVIEW_BYTES + 1 || row.includes('\0')) return null
      if (!row.startsWith('\\')) size += row.length ? encoder.encode(row).length - 1 : 0
      if (size > MAX_FILE_CHANGE_PREVIEW_BYTES) return null
      switch (row[0]) {
        case '+': newLines++; added++; break
        case '-': oldLines++; removed++; break
        case ' ':
        case undefined: oldLines++; newLines++; break
        case '\\':
          if (row.trimEnd() !== '\\ No newline at end of file') return null
          break
        default: return null
      }
    }
    if (oldLines !== hunk.oldLines || newLines !== hunk.newLines) return null
  }
  return { added, removed, hunks }
}

// A streaming message is replaced for every text delta, but its settled parts retain identity.
const editCache = new WeakMap<Part, { id: string; edits: RecordedEdit[] }>()

export function messageFileEdits(message: Message): RecordedEdit[] {
  if (message.role !== 'assistant') return []
  const byTool = new Map<string, RecordedEdit[]>()
  for (const part of message.parts) {
    if (part?.type !== 'event' || part.kind !== 'file.change') continue
    let entry = editCache.get(part)
    if (!entry) {
      const parsed = eventSchema.safeParse(part.data)
      if (!parsed.success) continue
      const edits = new Map<string, RecordedEdit>()
      for (const raw of parsed.data.files) {
        const file = fileSchema.safeParse(raw)
        if (!file.success) continue
        const { path, previousPath, operation } = file.data
        edits.set(path, { path, previousPath, operation, diff: preview(file.data) })
      }
      entry = { id: parsed.data.tool_call_id, edits: [...edits.values()] }
      editCache.set(part, entry)
    }
    byTool.set(entry.id, entry.edits)
  }
  return [...byTool.values()].flat()
}

export function changeGroups(edits: Iterable<RecordedEdit>): ChangedFile[] {
  const byPath = new Map<string, ChangedFile>()
  for (const edit of edits) {
    const { path, previousPath } = edit
    const previous = byPath.get(path) ?? (previousPath ? byPath.get(previousPath) : undefined)
    const history = previous?.edits ?? []
    history.push(edit)
    if (previousPath) byPath.delete(previousPath)
    byPath.delete(path)
    byPath.set(path, { path, latest: edit, edits: history })
  }
  return [...byPath.values()].reverse()
}

export function changeStats(files: readonly ChangedFile[]) {
  let added = 0
  let removed = 0
  let known = false
  let partial = false
  for (const { edits } of files) {
    for (const edit of edits) {
      if (edit.diff) {
        added += edit.diff.added
        removed += edit.diff.removed
        known = true
      } else partial = true
    }
  }
  return { added, removed, known, partial }
}

export function reviewDiffRows(hunk: StructuredPatchHunk, limit: number): DiffRow[] {
  let before = hunk.oldStart
  let after = hunk.newStart
  return hunk.lines.slice(0, limit).map(line => {
    const text = line.slice(1).replace(/\r$/, '')
    if (line.startsWith('+')) return { kind: 'add', before: null, after: after++, text }
    if (line.startsWith('-')) return { kind: 'delete', before: before++, after: null, text }
    if (line.startsWith('\\')) return { kind: 'note', before: null, after: null, text }
    return { kind: 'context', before: before++, after: after++, text }
  })
}

export interface ReviewDiffHunk {
  hunk: StructuredPatchHunk
  rows: DiffRow[]
}

/** Keep at most `limit` rendered diff rows across every hunk of one edit. */
export function visibleReviewDiffHunks(
  hunks: readonly StructuredPatchHunk[],
  limit: number,
): ReviewDiffHunk[] {
  let remaining = Math.max(0, limit)
  const visible: ReviewDiffHunk[] = []
  for (const hunk of hunks) {
    if (!remaining) break
    const rows = reviewDiffRows(hunk, remaining)
    if (rows.length) visible.push({ hunk, rows })
    remaining -= rows.length
  }
  return visible
}
