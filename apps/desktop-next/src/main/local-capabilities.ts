import { z } from 'zod'
import type { CodexHostCapabilities, CodexMcpServerSummary } from '../shared/protocol'
import type { CodexHostClient } from './codex-host.ts'
import type { CapabilityPaths } from './desktop-paths.ts'
import { changeMcpLink, listMcpSources } from './local-mcp.ts'
import { changeSkillLink, listLocalSkills, type SkillEntry } from './local-skills.ts'

const pageSchema = z.object({
  data: z.array(z.object({
    name: z.string(), pluginId: z.string().nullish(), tools: z.record(z.string(), z.unknown()),
    runtimeStatus: z.enum(['notStarted', 'starting', 'connected', 'authenticationRequired', 'failed', 'cancelled', 'disabled']).nullish(),
  })),
  nextCursor: z.string().nullish(),
})

async function nativeServers(host: CodexHostClient): Promise<CodexMcpServerSummary[]> {
  const servers: CodexMcpServerSummary[] = []
  const cursors = new Set<string>()
  let cursor: string | null = null
  do {
    const page = pageSchema.parse(await host.request('mcpServerStatus/list', { detail: 'toolsAndAuthOnly', cursor }))
    for (const item of page.data) servers.push({
      id: 'native:' + item.name, name: item.name, sources: ['local'], state: 'installed',
      detail: item.pluginId ?? '', toolCount: Object.keys(item.tools).length, status: item.runtimeStatus ?? 'notStarted',
    })
    cursor = page.nextCursor ?? null
    if (cursor && cursors.has(cursor)) throw new Error('Repeated MCP cursor')
    if (cursor) cursors.add(cursor)
  } while (cursor)
  return servers
}

/** Serialize inventory changes so temporary discovery roots can never be mistaken
 * for installed skills by a concurrent refresh. UI input is an opaque ID only. */
export class LocalCapabilities {
  private readonly paths: CapabilityPaths
  private readonly host: CodexHostClient
  private skills = new Map<string, SkillEntry>()
  private mcp: Awaited<ReturnType<typeof listMcpSources>> | undefined
  private queue = Promise.resolve()
  private inventoryGeneration = 0

  constructor(paths: CapabilityPaths, host: CodexHostClient) {
    this.paths = paths
    this.host = host
  }

  private serial<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(action)
    this.queue = result.then(() => {}, () => {})
    return result
  }

  list(project: string | null): Promise<CodexHostCapabilities> {
    const generation = ++this.inventoryGeneration
    return this.serial(async () => {
      if (generation !== this.inventoryGeneration) throw new Error('STALE_CAPABILITY_REQUEST')
      const codexAvailable = this.host.available
      const [skills, native, apps] = await Promise.allSettled([
        codexAvailable ? listLocalSkills(this.paths, this.host, project) : undefined,
        codexAvailable ? nativeServers(this.host) : [],
        codexAvailable ? this.host.request('app/installed', { forceRefresh: false }).then(value =>
          z.object({ apps: z.array(z.unknown()) }).parse(value).apps.length) : 0,
      ])
      const servers = native.status === 'fulfilled' ? native.value : []
      this.skills = (skills.status === 'fulfilled' ? skills.value?.items : undefined) ?? new Map()
      this.mcp = await listMcpSources(this.paths, new Set(servers.map(server => server.name))).catch(() => undefined)
      // Keep the row in place on import, even when Codex changes its native order.
      const skillsBySource = [...this.skills.values()].map(entry => entry.summary)
      const rank = (source: string) => source === 'global' ? 0 : source === 'builtin' ? 2 : 1
      skillsBySource.sort((a, b) => rank(a.sources[0]) - rank(b.sources[0]) || a.name.localeCompare(b.name))
      return {
        codexAvailable,
        skills: skillsBySource,
        mcpServers: [...servers, ...(this.mcp?.items ?? [])],
        appCount: apps.status === 'fulfilled' ? apps.value : 0,
        incomplete: skills.status === 'rejected' || skills.value?.incomplete === true || native.status === 'rejected' ||
          apps.status === 'rejected' || !this.mcp || this.mcp.incomplete,
      }
    })
  }

  setLinked(id: string, linked: boolean): Promise<void> {
    return this.serial(async () => {
      const skill = this.skills.get(id)
      const item = skill?.summary ?? this.mcp?.items.find(entry => entry.id === id)
      if (!item || (linked ? !['available', 'changed'].includes(item.state) : !['linked', 'missing', 'changed'].includes(item.state))) {
        throw new Error('Unavailable capability')
      }
      if (skill) {
        await changeSkillLink(this.paths, skill, linked)
        this.skills.clear()
      } else {
        if (linked) {
          const candidate = this.mcp?.candidates.get(id)
          if (!candidate) throw new Error('Unavailable MCP')
          await changeMcpLink(this.paths, id, {
            action: item.state === 'changed' ? 'reimport' : 'import', candidate,
          })
        } else await changeMcpLink(this.paths, id, { action: 'unlink' })
        this.mcp = undefined
      }
    })
  }

  setEnabled(id: string, enabled: boolean): Promise<void> {
    return this.serial(async () => {
      if (this.mcp?.items.some(item => item.id === id && item.state === 'linked')) {
        await changeMcpLink(this.paths, id, { action: 'toggle', enabled })
        return
      }
      const file = this.skills.get(id)?.nativePath
      if (!file) throw new Error('Unknown skill')
      const result = await this.host.request('skills/config/write', { path: file, enabled })
      if (z.object({ effectiveEnabled: z.boolean() }).parse(result).effectiveEnabled !== enabled) {
        throw new Error('Skill state not applied')
      }
    })
  }
}
