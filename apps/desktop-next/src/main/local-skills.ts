import { createHash } from 'node:crypto'
import { lstat, mkdir, readdir, readlink, realpath, symlink, unlink } from 'node:fs/promises'
import path from 'node:path'
import { parse } from 'smol-toml'
import { z } from 'zod'
import type { AgentId } from '../shared/local-agents.ts'
import type { CapabilitySource, CodexSkillSummary } from '../shared/protocol'
import type { CodexHostClient } from './codex-host.ts'
import { codexHomePath, type CapabilityPaths } from './desktop-paths.ts'
import { isAutoSkillSource, skillSourcesForAgent } from './local-agent-sources.ts'
import { readLocalConfig } from './local-config.ts'

const manifest = 'SKILL.md'
const skillSchema = z.object({
  name: z.string().min(1), path: z.string().min(1), description: z.string(),
  scope: z.enum(['user', 'system', 'admin', 'repo']), enabled: z.boolean(),
  pluginId: z.string().nullish(),
})
const responseSchema = z.object({
  data: z.array(z.object({ skills: z.array(skillSchema), errors: z.array(z.unknown()).optional() })),
})
const identity = (folder: string) => createHash('sha256').update(folder).digest('hex')
type SkillPaths = Pick<CapabilityPaths, 'dataDir'>
const skillRoot = (paths: SkillPaths) => path.join(codexHomePath(paths.dataDir), 'skills')
const linkFile = (paths: SkillPaths, target: string) => path.join(skillRoot(paths), 'linksense-' + identity(target))

async function folders(root: string) {
  try {
    const files = await readdir(root, { withFileTypes: true })
    return files.filter(file => !file.name.startsWith('.') && (file.isDirectory() || file.isSymbolicLink()))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function findSources({ home, codex, claude }: CapabilityPaths) {
  const roots: [CapabilitySource, string][] = [
    ['global', path.join(home, '.agents')], ['codex', codex], ['claude', claude],
    ['cursor', path.join(home, '.cursor')], ['gemini', path.join(home, '.gemini')],
    ['pi', path.join(home, '.pi', 'agent')], ['opencode', path.join(home, '.config', 'opencode')],
    ['trae', path.join(home, '.trae')],
  ]
  const sources = new Map<string, CapabilitySource[]>()
  let incomplete = false
  for (const [source, base] of roots) {
    const root = path.join(base, 'skills')
    const entries = await folders(root).catch(() => { incomplete = true; return [] })
    // Do not give the scanner an arbitrary directory tree through a broken/stray link.
    for (let offset = 0; offset < entries.length; offset += 32) {
      const targets = await Promise.all(entries.slice(offset, offset + 32).map(async entry => {
        try {
          const target = await realpath(path.join(root, entry.name))
          return (await lstat(path.join(target, manifest))).isFile() ? target : null
        } catch (error) {
          // Ignore stale links and cycles, just like folders without a manifest.
          if (!['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) incomplete = true
          return null
        }
      }))
      for (const target of targets) {
        if (!target) continue
        const tags = sources.get(target) ?? []
        if (!tags.includes(source)) tags.push(source)
        sources.set(target, tags)
      }
    }
  }
  return { sources, incomplete }
}

async function ownedLinks(paths: SkillPaths): Promise<Map<string, string>> {
  const root = skillRoot(paths)
  const links = new Map<string, string>()
  for (const file of await folders(root)) {
    if (!file.isSymbolicLink() || !/^linksense-[a-f0-9]{64}$/.test(file.name)) continue
    const link = path.join(root, file.name)
    const target = await readlink(link)
    if (path.isAbsolute(target) && linkFile(paths, target) === link) links.set(target, link)
  }
  return links
}

const skillConfigSchema = z.object({
  skills: z.object({
    config: z.array(z.object({ path: z.string(), enabled: z.boolean() })).optional(),
  }).optional(),
})

async function disabledSkillPaths(dataDir: string): Promise<Set<string>> {
  const config = await readLocalConfig(path.join(codexHomePath(dataDir), 'config.toml'))
  const settings = skillConfigSchema.parse(config ? parse(config) : {})
  return new Set(await Promise.all(
    (settings.skills?.config ?? []).filter(entry => !entry.enabled)
      .filter(entry => path.isAbsolute(entry.path))
      .map(entry => realpath(entry.path).catch(() => entry.path)),
  ))
}

/** Open only explicit LinkSense-owned links, with the same native enable/disable state as Settings. */
export async function enabledLinkedSkillFolders(dataDir: string): Promise<string[]> {
  try {
    const links = await ownedLinks({ dataDir })
    if (!links.size) return []
    const disabled = await disabledSkillPaths(dataDir)
    const enabled = await Promise.all([...links.keys()].sort().map(async folder => {
      try {
        const file = path.join(folder, manifest)
        if (disabled.has(file) || await realpath(folder) !== folder || !(await lstat(file)).isFile()) return null
        return folder
      } catch {
        return null
      }
    }))
    return enabled.filter(folder => folder !== null)
  } catch {
    // Ambiguous local settings must not reactivate a disabled skill.
    return []
  }
}

/** Enabled links plus the native skill sources the selected agent already uses. */
export async function agentSkillFolders(paths: CapabilityPaths, agent: AgentId): Promise<string[]> {
  const explicit = await enabledLinkedSkillFolders(paths.dataDir)
  let disabled: Set<string>
  try {
    disabled = await disabledSkillPaths(paths.dataDir)
  } catch {
    // Ambiguous local settings must not reactivate a disabled skill.
    return []
  }
  const allowed = new Set(skillSourcesForAgent(agent))
  const { sources } = await findSources(paths)
  const selected = new Set(explicit)
  const native: string[] = []
  for (const folder of [...sources.keys()].sort()) {
    if (selected.has(folder) || !sources.get(folder)?.some(source => allowed.has(source))) continue
    const file = path.join(folder, manifest)
    if (disabled.has(file)) continue
    try {
      if (await realpath(folder) !== folder || !(await lstat(file)).isFile()) continue
    } catch {
      continue
    }
    selected.add(folder)
    native.push(folder)
  }
  return [...explicit, ...native]
}

export interface SkillEntry {
  summary: CodexSkillSummary
  folder: string
  nativePath?: string
}

export async function listLocalSkills(paths: CapabilityPaths, host: CodexHostClient, project: string | null) {
  const list = async () => responseSchema.parse(await host.request('skills/list', {
    cwds: project ? [project] : [], forceReload: true,
  })).data
  const [active, discovery, links] = await Promise.all([list(), findSources(paths), ownedLinks(paths)])
  const { sources } = discovery
  const items = new Map<string, SkillEntry>()
  const installed = new Set<string>()
  const add = (skill: z.infer<typeof skillSchema>, native: boolean) => {
    const folder = path.dirname(skill.path)
    const id = 'skill:' + identity(folder)
    if (items.has(id)) return
    const tags = sources.get(folder)
    if (!native && !tags) return
    const system = skill.scope === 'system' || skill.scope === 'admin'
    const source = skill.scope === 'repo' ? 'project' : system ? 'builtin' : 'local'
    if (native) installed.add(skill.name)
    const state = native ? links.has(folder) ? 'linked' : 'installed' : installed.has(skill.name) ? 'conflict' : 'available'
    const auto = !native && state === 'available' && tags?.some(isAutoSkillSource) === true
    items.set(id, {
      folder, nativePath: native ? skill.path : undefined,
      summary: {
        id, name: skill.name, description: [skill.description, skill.pluginId].filter(Boolean).join(' · '),
        sources: tags ?? [source], enabled: native ? skill.enabled : null,
        state, ...(auto && { auto: true }),
      },
    })
  }
  for (const group of active) for (const skill of group.skills) add(skill, true)
  // Only the inventory host sees extra roots. Workers see real links only.
  const extraRoots = [...sources.keys()].filter(folder => !items.has('skill:' + identity(folder)))
  let incomplete = discovery.incomplete || active.some(group => group.errors?.length)
  if (extraRoots.length) {
    try {
      await host.request('skills/extraRoots/set', { extraRoots })
      for (const group of await list()) {
        if (group.errors?.length) incomplete = true
        for (const skill of group.skills) add(skill, false)
      }
    } catch {
      incomplete = true
    } finally {
      await host.request('skills/extraRoots/set', { extraRoots: [] }).catch(() => host.kill())
    }
  }
  for (const folder of links.keys()) {
    const id = 'skill:' + identity(folder)
    if (!items.has(id)) items.set(id, {
      folder, summary: { id, name: path.basename(folder), sources: ['local'], description: '', enabled: null, state: 'missing' },
    })
  }
  return { items, incomplete }
}

export async function changeSkillLink(paths: CapabilityPaths, entry: SkillEntry, linked: boolean): Promise<void> {
  const { folder } = entry
  const root = skillRoot(paths)
  await mkdir(root, { recursive: true })
  const data = await realpath(paths.dataDir)
  if (await realpath(root) !== skillRoot({ ...paths, dataDir: data })) throw new Error('Unsafe skill destination')
  const link = linkFile(paths, folder)
  if (linked) {
    if (await realpath(folder) !== folder || !(await lstat(path.join(folder, manifest))).isFile()) {
      throw new Error('Skill source changed')
    }
    await symlink(folder, link, process.platform === 'win32' ? 'junction' : 'dir')
  } else {
    if (await readlink(link) !== folder) throw new Error('Skill link changed')
    await unlink(link)
  }
}
