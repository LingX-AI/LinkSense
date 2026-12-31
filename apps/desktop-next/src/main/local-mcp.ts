import { createHash, randomUUID } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parse } from 'smol-toml'
import { z } from 'zod'
import type { AgentId } from '../shared/local-agents.ts'
import type { CodexMcpServerSummary } from '../shared/protocol'
import { codexHomePath, type CapabilityPaths } from './desktop-paths.ts'
import { isAutoMcpSource, mcpSourcesForAgent, type LocalMcpSource } from './local-agent-sources.ts'
import { readLocalConfig } from './local-config.ts'

// Only user-level sources. Never inherit project trust, hooks or OAuth caches.
const source = z.enum(['global', 'codex', 'claude', 'pi', 'cursor', 'gemini'])
type McpPaths = Pick<CapabilityPaths, 'home' | 'codex' | 'dataDir'>
function files({ home, codex }: McpPaths): Record<LocalMcpSource, string> {
  return {
    global: path.join(home, '.mcp.json'),
    codex: path.join(codex, 'config.toml'),
    claude: path.join(home, '.claude.json'),
    pi: path.join(home, '.pi', 'agent', 'mcp.json'),
    cursor: path.join(home, '.cursor', 'mcp.json'),
    gemini: path.join(home, '.gemini', 'settings.json'),
  }
}

const serverName = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
  .refine(name => !/^(linksense_|codex_apps$|__proto__$|constructor$|prototype$)/i.test(name))
const linkSchema = z.strictObject({
  source, name: serverName, digest: z.string().regex(/^[a-f0-9]{64}$/), enabled: z.boolean(),
})
type Link = z.infer<typeof linkSchema>
const dictionary = z.record(z.string(), z.unknown())
const text = z.string().max(65536).refine(value => !value.includes('\0') && !value.includes('${'))
const envName = z.string().regex(/^[a-zA-Z_][a-zA-Z_0-9]*$/).refine(key => !/^LINKSENSE_/i.test(key))
const headerName = z.string().regex(/^[\w-]+$/)
const headers = z.record(headerName, text.refine(value => !/[\r\n]/.test(value)))
const options = {
  enabled: z.literal(true).optional(),
  disabled: z.literal(false).optional(),
  required: z.literal(false).optional(),
  startup_timeout_sec: z.number().positive().max(300).optional(),
  tool_timeout_sec: z.number().positive().max(3600).optional(),
  enabled_tools: z.array(text).optional(),
  disabled_tools: z.array(text).optional(),
  default_tools_approval_mode: z.enum(['prompt', 'approve', 'auto']).optional(),
}
const stdio = z.strictObject({
  ...options, type: z.literal('stdio').optional(),
  command: text.refine(value => value.trim().length > 0),
  args: z.array(text).optional(),
  env: z.record(envName, text).optional(),
  env_vars: z.array(envName).optional(),
  cwd: text.refine(value => path.isAbsolute(value)).optional(),
})
const http = z.strictObject({
  ...options, type: z.enum(['http', 'streamable-http']).optional(),
  url: text.refine(value => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return !url.username && !url.password && (url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  }),
  headers: headers.optional(), http_headers: headers.optional(),
  bearer_token_env_var: envName.optional(), env_http_headers: z.record(headerName, envName).optional(),
})
const supported = z.union([stdio, http])
type ServerConfig = Record<string, unknown>

function normalize(value: unknown): { config: ServerConfig; detail: string } | null {
  const result = supported.safeParse(value)
  if (!result.success) return null
  const fields = result.data
  delete fields.type
  delete fields.disabled
  const policy = { default_tools_approval_mode: 'prompt', required: false }
  if ('command' in fields) {
    const command = path.basename(fields.command)
    return { config: { ...fields, ...policy }, detail: /^[\w.-]{1,100}$/.test(command) ? command : 'stdio' }
  }
  const { headers, http_headers, ...rest } = fields
  if (headers && http_headers) return null
  const config = { ...rest, ...policy, ...(headers || http_headers ? { http_headers: headers ?? http_headers } : {}) }
  return { config, detail: new URL(fields.url).host }
}

async function servers(file: string): Promise<Record<string, unknown>> {
  const content = await readLocalConfig(file)
  if (content === null) return {}
  const toml = file.endsWith('.toml')
  const settings = dictionary.parse(toml ? parse(content) : JSON.parse(content))
  return dictionary.parse(settings[toml ? 'mcp_servers' : 'mcpServers'] ?? {})
}

const fileFor = (paths: McpPaths) => path.join(paths.dataDir, 'mcp-links.json')
const privateConfig = (paths: McpPaths) => path.join(codexHomePath(paths.dataDir), 'config.toml')
const idOf = (ref: Pick<Link, 'source' | 'name'>) => 'mcp:' + ref.source + ':' + ref.name
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

async function references(paths: McpPaths): Promise<Link[]> {
  const content = await readLocalConfig(fileFor(paths))
  return content === null ? [] : z.array(linkSchema).parse(JSON.parse(content))
}

export async function listMcpSources(paths: CapabilityPaths, native: Set<string>) {
  const links = await references(paths)
  const local = await servers(privateConfig(paths)).catch(() => null)
  const reserved = new Set([...native, ...Object.keys(local ?? {})])
  const previous = new Map(links.map(link => [idOf(link), link]))
  const claimed = new Set([...reserved, ...links.map(link => link.name)])
  const candidates = new Map<string, Link>()
  const items: CodexMcpServerSummary[] = []
  let incomplete = local === null
  const locations = files(paths)
  const results = await Promise.allSettled(source.options.map(key => servers(locations[key])))
  for (const [index, result] of results.entries()) {
    if (result.status === 'rejected') { incomplete = true; continue }
    const origin = source.options[index]
    for (const [name, value] of Object.entries(result.value)) {
      if (!serverName.safeParse(name).success) continue
      const entry = { source: origin, name, digest: digest(value), enabled: true }
      const id = idOf(entry)
      const current = previous.get(id)
      previous.delete(id)
      const server = normalize(value)
      const state = current
        ? current.digest === entry.digest && server && !reserved.has(name) ? 'linked' : 'changed'
        : !server ? 'unsupported' : claimed.has(name) ? 'conflict' : 'available'
      if (state === 'available' || state === 'changed') candidates.set(id, entry)
      items.push({
        id, name, sources: [origin], state, toolCount: null, detail: server?.detail ?? '',
        enabled: state === 'linked' ? current?.enabled : undefined,
        ...(state === 'available' && isAutoMcpSource(origin) && { auto: true }),
      })
    }
  }
  for (const [id, link] of previous) {
    items.push({ id, name: link.name, sources: [link.source], state: 'missing', toolCount: null, detail: '' })
  }
  return { items, candidates, incomplete }
}

type LinkChange =
  | { action: 'import'; candidate: Link }
  | { action: 'reimport'; candidate: Link }
  | { action: 'toggle'; enabled: boolean }
  | { action: 'unlink' }

export async function changeMcpLink(paths: CapabilityPaths, id: string, change: LinkChange): Promise<void> {
  const links = await references(paths)
  const next = links.filter(link => idOf(link) !== id)
  if (change.action === 'toggle') {
    const existing = links.find(link => idOf(link) === id)
    if (!existing) throw new Error('Missing link')
    next.push({ ...existing, enabled: change.enabled })
  } else if (change.action === 'import' || change.action === 'reimport') {
    const { candidate } = change
    const { name, source } = candidate
    const current = (await servers(files(paths)[source]))[name]
    const local = await servers(privateConfig(paths))
    const sameId = links.some(link => idOf(link) === id)
    const nameConflict = links.some(link => link.name === name && idOf(link) !== id)
    if (!normalize(current) || candidate.digest !== digest(current) || idOf(candidate) !== id ||
        nameConflict || Object.hasOwn(local, name) || (change.action === 'reimport' && !sameId)) {
      throw new Error('MCP conflict')
    }
    next.push(candidate)
  } else if (next.length === links.length) throw new Error('Missing link')
  const file = fileFor(paths)
  const temporary = file + '.' + randomUUID()
  try {
    await writeFile(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600 })
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}

/** Resolve references only in the native worker. No config values in renderer IPC,
 * Core, shell arguments or the saved LinkSense profile. */
export async function mcpConfigForSession(paths: McpPaths, agent?: AgentId): Promise<Record<string, ServerConfig>> {
  const allLinks = await references(paths).catch(() => [])
  const links = allLinks.filter(link => link.enabled)
  const disabledNames = new Set(allLinks.filter(link => !link.enabled).map(link => link.name))
  const local = await servers(privateConfig(paths)).catch(() => null)
  if (!local) return {}
  const config: Record<string, ServerConfig> = {}
  const locations = files(paths)
  for (const key of new Set(links.map(link => link.source))) {
    const entries = await servers(locations[key]).catch(() => null)
    if (!entries) continue
    for (const link of links) {
      if (key !== link.source || Object.hasOwn(local, link.name)) continue
      const value = entries[link.name]
      if (value === undefined || digest(value) !== link.digest) continue
      const server = normalize(value)
      if (server) config['mcp_servers.' + link.name] = server.config
    }
  }
  if (agent) {
    for (const key of mcpSourcesForAgent(agent)) {
      const entries = await servers(locations[key]).catch(() => null)
      if (!entries) continue
      for (const [name, value] of Object.entries(entries)) {
        if (disabledNames.has(name) || Object.hasOwn(local, name) || !serverName.safeParse(name).success) continue
        if (Object.hasOwn(config, 'mcp_servers.' + name)) continue
        const server = normalize(value)
        if (server) config['mcp_servers.' + name] = server.config
      }
    }
  }
  return config
}
