import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport, type StdioServerParameters } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'
import { computerToolName } from '../shared/computer-permissions.ts'
import { computerPreapprovedTools, computerTools } from './computer-tools.ts'

type Barrier = 'lock' | 'suspend' | 'quit'

export class DeviceAvailability {
  private barriers = new Set<Barrier>()
  private listeners = new Set<() => void>()

  get available(): boolean { return this.barriers.size === 0 }

  onBlock(revoke: () => void): () => void {
    this.listeners.add(revoke)
    return () => this.listeners.delete(revoke)
  }

  block(reason: Barrier): void {
    this.barriers.add(reason)
    for (const revoke of this.listeners) revoke()
  }

  unblock(reason: Barrier): void {
    this.barriers.delete(reason)
  }
}

const approval = z.object({
  details: z.object({
    kind: z.literal('tool'),
    tool: z.object({ server: z.string().optional(), name: z.string() }),
    input: z.record(z.string(), z.unknown()),
  }),
})
type ToolCall = { name: string; arguments?: Record<string, unknown> }

export function computerPermission(params: unknown): ToolCall | null {
  const result = approval.safeParse(params)
  if (!result.success) return null
  const { tool, input } = result.data.details
  const name = computerToolName(tool)
  return name ? { name, arguments: input } : null
}

const denied = { isError: true, content: [{ type: 'text' as const, text: 'COMPUTER_ACCESS_DENIED' }] }

/** Own only this task's stdio child. Its native session is a namespace, not a revocation API. */
export class ComputerSession {
  readonly token = randomUUID()
  private device: DeviceAvailability
  private launch: StdioServerParameters
  private unsubscribe: () => void
  private closed = false
  private closing: Promise<void> = Promise.resolve()
  private permits: Array<{ call: ToolCall; expires: number }> = []
  private connection?: { client: Client; transport: StdioClientTransport; ready: Promise<void> }

  constructor(device: DeviceAvailability, launch: StdioServerParameters) {
    this.device = device
    this.launch = launch
    this.unsubscribe = device.onBlock(() => { void this.revoke() })
  }

  allowOnce(call: ToolCall): false | (() => void) {
    if (this.closed || !this.device.available || !computerTools.includes(call.name)) return false
    if (computerPreapprovedTools.has(call.name)) return () => {}
    const now = performance.now()
    const grant = { call, expires: now + 30_000 }
    this.permits = this.permits.filter(permit => permit.expires > now)
    this.permits.push(grant)
    return () => { this.permits = this.permits.filter(permit => permit !== grant) }
  }

  private connect() {
    if (!this.connection) {
      const client = new Client({ name: 'linksense-computer', version: '1.0.0' })
      const transport = new StdioClientTransport({ ...this.launch, stderr: 'ignore' })
      const ready = client.connect(transport, { timeout: 10_000 })
      this.connection = { client, transport, ready }
      client.onclose = () => {
        if (this.connection?.client === client) this.connection = undefined
      }
    }
    return this.connection
  }

  async list() {
    if (this.closed || !this.device.available) return { tools: [] }
    const connection = this.connect()
    await connection.ready
    if (connection !== this.connection) return { tools: [] }
    const list = await connection.client.listTools(undefined, { timeout: 10_000 })
    if (connection !== this.connection) return { tools: [] }
    return { tools: list.tools.filter(tool => computerTools.includes(tool.name)) }
  }

  async call(call: ToolCall, signal?: AbortSignal) {
    if (this.closed || !this.device.available || !computerTools.includes(call.name)) return denied
    if (!computerPreapprovedTools.has(call.name)) {
      const index = this.permits.findIndex(permit => permit.expires > performance.now() &&
        permit.call.name === call.name && isDeepStrictEqual(permit.call.arguments ?? {}, call.arguments ?? {}))
      if (index < 0) return denied
      this.permits.splice(index, 1)
    }
    const connection = this.connect()
    try {
      await connection.ready
      if (connection !== this.connection || signal?.aborted) return denied
      const result = await connection.client.callTool(call, undefined, { timeout: 175_000, signal })
      return connection === this.connection ? result : denied
    } catch {
      // A timeout or lock never justifies replaying an action.
      if (connection === this.connection) await this.revoke()
      return denied
    }
  }

  async revoke(): Promise<void> {
    this.permits = []
    const previous = this.connection
    this.connection = undefined
    if (previous) {
      // StdioClientTransport.close() allows two seconds of work before SIGTERM.
      // Revoke at once, including a pending wait/screenshot operation.
      const pid = previous.transport.pid
      if (pid !== null) {
        try { process.kill(pid, 'SIGTERM') } catch { /* Already exited. */ }
      }
      const closing = previous.client.close().catch(() => {})
      this.closing = Promise.all([this.closing, closing]).then(() => {})
    }
    await this.closing
  }

  async close(): Promise<void> {
    this.closed = true
    this.unsubscribe()
    await this.revoke()
  }
}
