import type { HarnessMcpServer, HarnessToolApproval, SessionInput } from '@linksense/ai-adapter'
import { z } from 'zod'
import { computerPreapprovedTools } from '../computer-tools.ts'
import { sideChatMainToolName, sideChatMcpServerName } from '../side-chat-tool-host.ts'
import type { ObjectValue, OpenParams } from './protocol.ts'

export type SessionMcpOptions = {
  linked?: () => Promise<Record<string, ObjectValue>>
  sideChatUrl?: string
}

const linkedSchema = z.object({
  command: z.string().optional(), cwd: z.string().optional(),
  args: z.array(z.string()).optional(), env: z.record(z.string(), z.string()).optional(),
  env_vars: z.array(z.string()).optional(), url: z.url().optional(),
  http_headers: z.record(z.string(), z.string()).optional(),
  env_http_headers: z.record(z.string(), z.string()).optional(),
  bearer_token_env_var: z.string().optional(), enabled_tools: z.array(z.string()).optional(),
  disabled_tools: z.array(z.string()).optional(),
})

function linkedEnvironment(entries: [string, string][]) {
  return Object.fromEntries(entries.flatMap(([key, source]) => {
    const value = process.env[source]
    return value === undefined ? [] : [[key, value]]
  }))
}

export async function sessionMcpSources(options: SessionMcpOptions & { params: OpenParams; restrict: boolean }) {
  const { params } = options
  const sources: [string, HarnessMcpServer][] = []
  if (options.sideChatUrl) {
    sources.push([sideChatMcpServerName, { url: options.sideChatUrl, enabledTools: [sideChatMainToolName] }])
  } else if (!options.restrict) {
    if (params.browserMcpUrl) sources.push(['linksense_browser', { url: params.browserMcpUrl }])
    if (params.computerMcpUrl) sources.push(['linksense_computer', { url: params.computerMcpUrl }])
    for (const [key, value] of Object.entries(await options.linked?.() ?? {})) {
      const parsed = linkedSchema.safeParse(value)
      if (!key.startsWith('mcp_servers.') || !parsed.success) continue
      const config = parsed.data
      const name = key.slice('mcp_servers.'.length)
      if (/^linksense_/i.test(name) || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) continue
      const filters = { enabledTools: config.enabled_tools, disabledTools: config.disabled_tools }
      if (config.url) {
        const bearer = config.bearer_token_env_var && process.env[config.bearer_token_env_var]
        sources.push([name, { url: config.url, ...filters, headers: {
          ...config.http_headers, ...linkedEnvironment(Object.entries(config.env_http_headers ?? {})),
          ...(bearer && { Authorization: `Bearer ${bearer}` }),
        } }])
      } else if (config.command) {
        sources.push([name, {
          command: config.command, args: config.args ?? [], cwd: config.cwd, ...filters,
          env: { ...linkedEnvironment((config.env_vars ?? []).map(key => [key, key])), ...config.env },
        }])
      }
    }
  }
  return sources
}

export async function openSessionMcp(options: {
  sources: Awaited<ReturnType<typeof sessionMcpSources>>
  params: OpenParams
  sessionId: string
  signal: AbortSignal
  approve: (tool: HarnessToolApproval, signal: AbortSignal) => Promise<boolean>
}) {
  const { params, sessionId, signal, sources } = options
  const tools: NonNullable<SessionInput['host']>['tools'] = {}
  if (!sources.length) return { tools, close: async () => {} }
  const { connectHarnessMcpTools } = await import('@linksense/ai-adapter')
  // A linked service or a temporarily locked device must not block the model.
  const results = await Promise.allSettled(sources.map(([name, server]) => connectHarnessMcpTools({
    name, server, sessionId, workspace: params.cwd, signal,
    ...(name !== sideChatMcpServerName && {
      approve: (tool, approveSignal) => name === 'linksense_computer' &&
        computerPreapprovedTools.has(tool.toolName.slice('mcp__linksense_computer__'.length))
        ? Promise.resolve(true)
        : options.approve(tool, approveSignal),
    }),
  })))
  const connections = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
  for (const connection of connections) Object.assign(tools, connection.tools)
  return { tools, close: async () => { await Promise.allSettled(connections.map(connection => connection.close())) } }
}
