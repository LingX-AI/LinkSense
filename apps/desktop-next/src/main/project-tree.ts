import { lstat, opendir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { ProjectDirectory } from '../shared/protocol'
import { readFilePreview } from './project-file-host.ts'
import { taskFileRoot, type TaskContextRequest } from './task-file-context.ts'

const entryLimit = 200
const scanLimit = 1024
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const ignored = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'target', 'cache', '__pycache__'])

// Apply the same exclusions to incoming paths as to the visible directory entries.
function visible(name: string): boolean {
  return name.length > 0 && !name.startsWith('.') && !ignored.has(name.toLowerCase()) &&
    !/[\p{Cc}\p{Cf}\\/:"*?<>|]|[ .]$/u.test(name) &&
    !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/iu.test(name)
}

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
    let folder = root
    // Reject links before following the next component, including Windows junctions.
    for (const name of input.directory) {
      folder = path.join(folder, name)
      if (!(await lstat(folder)).isDirectory()) throw new Error()
    }
    if (folder !== root && (await realpath(folder)) !== folder) throw new Error()

    const entries: ProjectDirectory['entries'] = []
    let scanned = 0
    for await (const item of await opendir(folder)) {
      if (++scanned > scanLimit) break
      if (!visible(item.name) || (!item.isDirectory() && !item.isFile())) continue
      entries.push({ name: item.name, directory: item.isDirectory(), path: [...input.directory, item.name].join('/') })
    }
    entries.sort((a, b) => Number(b.directory) - Number(a.directory) || names.compare(a.name, b.name))
    return {
      entries: entries.slice(0, entryLimit),
      truncated: entries.length > entryLimit || scanned > scanLimit,
      branch: await projectBranch(root),
    }
  } catch {
    throw new Error('PROJECT_DIRECTORY_UNAVAILABLE')
  }
}
