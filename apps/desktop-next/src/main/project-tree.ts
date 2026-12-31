import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { ProjectDirectory, ProjectFileSearchResult } from '../shared/protocol'
import { matchingProjectFiles, names, sideChatMentionLimit, visible } from '../shared/project-mentions.ts'
import type { SideChatLocalRequest, SideChatReference } from '../shared/side-chat.ts'
import { readFilePreview } from './project-file-host.ts'
import { taskFileRoot, type TaskContextRequest } from './task-file-context.ts'

const entryLimit = 200
const scanLimit = 1024
const searchScanLimit = 4000
const requestSchema = z.object({
  task: z.string().max(128).regex(/\S/u),
  directory: z.string().max(4096).transform(value => value ? value.split('/') : [])
    .pipe(z.array(z.string().refine(visible)).max(64)),
})

// Do not run Git, follow linked worktrees or search outside this project.
async function projectBranch(root: string): Promise<string | null> {
  try {
    const git = path.join(root, '.git')
    if (!(await lstat(git)).isDirectory()) return null
    const head = path.join(git, 'HEAD')
    const info = await lstat(head)
    if (!info.isFile() || info.nlink !== 1 || info.size > 1024) return null
    const { content } = await readFilePreview(root, head, info.size)
    return content?.match(/^ref: refs\/heads\/([^\s\p{C}]+)\r?\n?$/u)?.[1] ?? null
  } catch {
    return null
  }
}

export async function listProjectDirectory(
  task: unknown,
  directory: unknown,
  request: TaskContextRequest,
): Promise<ProjectDirectory> {
  try {
    const input = requestSchema.parse({ task, directory })
    const cwd = await taskFileRoot(input.task, request, { requireProject: true })
    if (!path.isAbsolute(cwd) || !(await lstat(cwd)).isDirectory()) throw new Error()
    const root = await realpath(cwd)
    return { ...await directoryEntries(root, input.directory), branch: await projectBranch(root) }
  } catch {
    throw new Error('PROJECT_DIRECTORY_UNAVAILABLE')
  }
}

async function checkedFolder(root: string, segments: string[]): Promise<string> {
  let folder = root
  // Reject links before following the next component, including Windows junctions.
  for (const name of segments) {
    folder = path.join(folder, name)
    if (!(await lstat(folder)).isDirectory()) throw new Error()
  }
  if (folder !== root && (await realpath(folder)) !== folder) throw new Error()
  return folder
}

async function directoryEntries(root: string, segments: string[]): Promise<Pick<ProjectDirectory, 'entries' | 'truncated'>> {
  const folder = await checkedFolder(root, segments)
  const entries: ProjectDirectory['entries'] = []
  let scanned = 0
  for await (const item of await opendir(folder)) {
    if (++scanned > scanLimit) break
    if (!visible(item.name) || (!item.isDirectory() && !item.isFile())) continue
    entries.push({ name: item.name, directory: item.isDirectory(), path: [...segments, item.name].join('/') })
  }
  entries.sort((a, b) => Number(b.directory) - Number(a.directory) || names.compare(a.name, b.name))
  return {
    entries: entries.slice(0, entryLimit),
    truncated: entries.length > entryLimit || scanned > scanLimit,
  }
}

const fileBytes = 12 * 1024
const referenceBytes = 48 * 1024

async function readReference(root: string, relative: string): Promise<SideChatReference> {
  const directory = relative.endsWith('/')
  const segments = requestSchema.shape.directory.parse(directory ? relative.slice(0, -1) : relative)
  if (!segments.length) throw new Error('INVALID_REFERENCE')
  if (directory) {
    const { entries, truncated } = await directoryEntries(root, segments)
    return { path: relative, entries: entries.map(entry => entry.name + (entry.directory ? '/' : '')), truncated }
  }

  const folder = await checkedFolder(root, segments.slice(0, -1))
  const file = path.join(folder, segments[segments.length - 1])
  const info = await lstat(file)
  if (!info.isFile() || info.nlink !== 1 || await realpath(file) !== file) throw new Error('INVALID_REFERENCE')
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const opened = await handle.stat()
    if (opened.dev !== info.dev || opened.ino !== info.ino || opened.nlink !== 1 || !opened.isFile() ||
      await realpath(file) !== file) throw new Error('INVALID_REFERENCE')
    const buffer = Buffer.alloc(Math.min(opened.size, fileBytes))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const truncated = bytesRead < opened.size
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead), { stream: truncated })
    if (/[\x00-\x08\x0e-\x1f]/u.test(text)) throw new Error('INVALID_REFERENCE')
    return { path: relative, text, truncated }
  } finally {
    await handle.close()
  }
}

// Only explicit editor selections authorize reading. No path inference from plain text.
export async function sideChatReferences(
  { taskId, question, mentions }: Pick<SideChatLocalRequest, 'taskId' | 'question' | 'mentions'>,
  request: TaskContextRequest,
): Promise<SideChatReference[]> {
  if (!mentions?.length) return []
  const root = await workspaceRoot(taskId, request)
  const paths = new Set(mentions.slice(0, sideChatMentionLimit)
    .filter(({ from, to }) => question[from] === '@' && to > from + 1 && to <= question.length)
    .map(({ from, to }) => question.slice(from + 1, to)))
  const results: SideChatReference[] = []
  // Reserve every path first so a large file cannot crowd out later selections.
  const size = (item: SideChatReference) => Buffer.byteLength(JSON.stringify(item))
  let remaining = referenceBytes - 2
  for (const path of paths) remaining -= size({ path, unavailable: true }) + 1
  for (const relative of paths) {
    let item: SideChatReference
    try {
      item = await readReference(root, relative)
    } catch {
      item = { path: relative, unavailable: true }
    }
    const fallback = { path: relative, unavailable: true } as const
    const allowance = size(fallback) + Math.floor(remaining / (paths.size - results.length))
    // Budget serialized bytes including escapes, and never split a Unicode code point.
    while (size(item) > allowance) {
      if ('text' in item && item.text.length > 1) {
        const chars = Array.from(item.text)
        item.text = chars.slice(0, Math.floor(chars.length / 2)).join('')
      } else if ('entries' in item && item.entries.length) {
        item.entries.length = Math.floor(item.entries.length / 2)
      } else {
        item = fallback
        break
      }
      item.truncated = true
    }
    remaining -= size(item) - size(fallback)
    results.push(item)
  }
  return results
}

async function workspaceRoot(taskId: string, request: TaskContextRequest): Promise<string> {
  const cwd = await taskFileRoot(taskId, request, { requireProject: false })
  if (!path.isAbsolute(cwd) || !(await lstat(cwd)).isDirectory()) throw new Error('PROJECT_FILES_UNAVAILABLE')
  return realpath(cwd)
}

export async function searchProjectFiles(
  task: unknown,
  query: unknown,
  request: TaskContextRequest,
  cancelled: () => boolean = () => false,
): Promise<ProjectFileSearchResult[]> {
  try {
    const taskId = z.string().max(128).regex(/\S/u).parse(task)
    const term = z.string().max(4096).parse(query)
    if (cancelled()) return []
    const segments = term.split('/').slice(0, -1)
    if (segments.length >= 64 || !segments.every(visible)) return []
    const root = await workspaceRoot(taskId, request)
    if (cancelled()) return []
    const folder = await checkedFolder(root, segments)
    if (cancelled()) return []
    const recursive = term !== '' && !segments.length
    const results: ProjectFileSearchResult[] = []
    const pending = [{ directory: folder, relative: segments.join('/'), depth: 0 }]
    let scanned = 0
    while (pending.length && scanned < searchScanLimit) {
      if (cancelled()) return []
      const current = pending.shift()!
      for await (const item of await opendir(current.directory)) {
        if (cancelled()) return []
        if (++scanned > searchScanLimit) break
        if (!visible(item.name)) continue
        const relative = current.relative ? `${current.relative}/${item.name}` : item.name
        if (item.isFile() || item.isDirectory()) results.push({ name: item.name, path: relative, directory: item.isDirectory() })
        if (recursive && item.isDirectory() && current.depth < 8) {
          pending.push({ directory: path.join(current.directory, item.name), relative, depth: current.depth + 1 })
        }
      }
    }
    return matchingProjectFiles(results, term)
  } catch {
    throw new Error('PROJECT_FILES_UNAVAILABLE')
  }
}
