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

const maxScreenshotDimension = 1600
const screenshotResizeThreshold = 1_200_000

export type ScreenshotResizeResult = {
  data: Buffer
  mimeType: string
  width: number
  height: number
}
export type ScreenshotResizer = (
  image: Buffer,
  maxDimension: number,
) => Promise<ScreenshotResizeResult | null>

type ToolResultShape = {
  content?: Array<{ type: string; [key: string]: unknown }>
  structuredContent?: unknown
  isError?: boolean
}

async function resizeScreenshot(image: Buffer, maxDimension: number): Promise<ScreenshotResizeResult | null> {
  if (!process.versions.electron) return null
  const { nativeImage } = await import('electron')
  const source = nativeImage.createFromBuffer(image)
  if (source.isEmpty()) return null
  const size = source.getSize()
  const scale = Math.min(1, maxDimension / Math.max(size.width, size.height))
  const resized = scale < 1
    ? source.resize({
        width: Math.max(1, Math.round(size.width * scale)),
        height: Math.max(1, Math.round(size.height * scale)),
        quality: 'good',
      })
    : source
  const data = resized.toJPEG(80)
  const next = resized.getSize()
  return { data, mimeType: 'image/jpeg', width: next.width, height: next.height }
}

/**
 * Full-screen captures can exceed the image/request limits of model providers
 * once encoded as base64. Keep Computer Use screenshots bounded and consistent
 * across harnesses so a capture cannot terminate the following model request.
 */
export async function shrinkScreenshotResult<T extends object>(
  input: T,
  resize: ScreenshotResizer = resizeScreenshot,
): Promise<T> {
  const result = input as T & ToolResultShape
  const image = result.content?.find(item => item.type === 'image' && typeof item.data === 'string')
  if (result.isError || !image || typeof image.data !== 'string') return input
  const raw = Buffer.from(image.data, 'base64')
  const structured = result.structuredContent && typeof result.structuredContent === 'object'
    ? result.structuredContent as Record<string, unknown>
    : undefined
  const meta = structured?.data && typeof structured.data === 'object'
    ? structured.data as Record<string, unknown>
    : undefined
  const width = typeof meta?.width === 'number' ? meta.width : 0
  const height = typeof meta?.height === 'number' ? meta.height : 0
  if (raw.length <= screenshotResizeThreshold && width <= maxScreenshotDimension && height <= maxScreenshotDimension)
    return input
  let resized: ScreenshotResizeResult | null
  try { resized = await resize(raw, maxScreenshotDimension) } catch { return input }
  if (!resized) return input

  const format = resized.mimeType === 'image/jpeg' ? 'jpeg' : 'png'
  const nextMeta = meta
    ? { ...meta, format, width: resized.width, height: resized.height }
    : undefined
  const nextContent = result.content!.map(item => {
    if (item !== image) {
      if (item.type !== 'text' || typeof item.text !== 'string' || !meta) return item
      try {
        const text = JSON.parse(item.text) as Record<string, unknown>
        if (!text.data || typeof text.data !== 'object') return item
        return { ...item, text: JSON.stringify({ ...text, data: { ...(text.data as Record<string, unknown>), format, width: resized.width, height: resized.height } }) }
      } catch { return item }
    }
    return { ...item, data: resized.data.toString('base64'), mimeType: resized.mimeType }
  })
  return {
    ...result,
    content: nextContent,
    ...(structured && nextMeta ? { structuredContent: { ...structured, data: nextMeta } } : {}),
  } as T
}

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
  private resizeScreenshotResult: ScreenshotResizer

  constructor(
    device: DeviceAvailability,
    launch: StdioServerParameters,
    resizeScreenshotResult: ScreenshotResizer = resizeScreenshot,
  ) {
    this.device = device
    this.launch = launch
    this.resizeScreenshotResult = resizeScreenshotResult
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
      const normalized = call.name === 'desktop_screenshot'
        ? await shrinkScreenshotResult(result, this.resizeScreenshotResult)
        : result
      return connection === this.connection ? normalized : denied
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
