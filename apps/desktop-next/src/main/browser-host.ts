import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import type { StdioServerParameters } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { BrowserControl } from './browser-control.ts'
import { callInAppBrowserTool, type InAppBrowserAutomationHost } from './in-app-browser-automation.ts'
import { inAppBrowserTools } from './in-app-browser-tools.ts'
import { ComputerSession, DeviceAvailability } from './computer-mcp.ts'

const sessionRequest = z.strictObject({ taskId: z.string().min(1) })
type GetInAppBrowser = (taskId: string) => InAppBrowserAutomationHost | null

/** Route task-owned MCP connections into the Electron browser and computer sessions. */
class TaskBrowser {
  readonly token = randomUUID()
  private readonly control: BrowserControl
  private readonly connections = new Map<string, StreamableHTTPServerTransport>()
  private readonly computerConnections = new Map<string, StreamableHTTPServerTransport>()
  private readonly taskId: string
  private readonly getInApp: GetInAppBrowser
  readonly computer: ComputerSession | null

  constructor(taskId: string, device: DeviceAvailability, computer: ComputerSession | null, getInApp: GetInAppBrowser) {
    this.taskId = taskId
    this.control = new BrowserControl(device)
    this.computer = computer
    this.getInApp = getInApp
  }

  async connect(req: IncomingMessage, res: ServerResponse, computer: ComputerSession | null) {
    const connections = computer ? this.computerConnections : this.connections
    const sessionId = req.headers['mcp-session-id']
    let transport = typeof sessionId === 'string' ? connections.get(sessionId) : undefined
    if (!transport) {
      if (sessionId || req.method !== 'POST') { res.writeHead(404).end(); return }
      const proxy = new Server({ name: computer ? 'linksense-computer' : 'linksense-browser', version: '1.0.0' }, { capabilities: { tools: {} } })
      if (computer) {
        proxy.setRequestHandler(ListToolsRequestSchema, () => computer.list())
        proxy.setRequestHandler(CallToolRequestSchema, (request, extra) => computer.call(request.params, extra.signal))
      } else {
        this.registerBrowserTools(proxy)
      }
      const created: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID,
        onsessioninitialized: id => { connections.set(id, created) } })
      await proxy.connect(created)
      const onClose = created.onclose
      created.onclose = () => { onClose?.(); if (created.sessionId) connections.delete(created.sessionId) }
      transport = created
    }
    await transport.handleRequest(req, res)
  }

  private registerBrowserTools(proxy: Server) {
    proxy.setRequestHandler(ListToolsRequestSchema, () => ({ tools: inAppBrowserTools }))
    proxy.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      try {
        return await this.control.run(async signal => {
          const host = this.getInApp(this.taskId)
          if (!host) throw new Error('Built-in browser is unavailable.')
          return callInAppBrowserTool(host, request.params.name, request.params.arguments, signal)
        }, extra.signal)
      } catch (error) { return { isError: true, content: [{ type: 'text', text: String(error) }] } }
    })
  }

  async close() {
    this.control.close()
    await Promise.allSettled([
      this.computer?.close(),
      ...[...this.connections.values(), ...this.computerConnections.values()].map(transport => transport.close()),
    ])
  }
}

export class BrowserHost {
  readonly device = new DeviceAvailability()
  private tasks = new Map<string, TaskBrowser>()
  private readonly closingTasks = new Set<Promise<void>>()
  private secret = randomUUID()
  private server = createServer((req, res) => { void this.http(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end() }) })
  private origin = ''
  private readonly getInApp: GetInAppBrowser
  private readonly computerLaunch?: (taskId: string) => StdioServerParameters | null
  constructor(getInApp: GetInAppBrowser, computerLaunch?: (taskId: string) => StdioServerParameters | null) {
    this.getInApp = getInApp
    this.computerLaunch = computerLaunch
  }
  async start() {
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve))
    const address = this.server.address()
    if (!address || typeof address === 'string') throw new Error('Browser host failed to start')
    this.origin = `http://127.0.0.1:${address.port}`
  }
  environment() { return { LINKSENSE_BROWSER_HOST: this.origin, LINKSENSE_BROWSER_SECRET: this.secret } }
  private ensure(taskId: string) {
    let task = this.tasks.get(taskId)
    if (!task) {
      const launch = this.computerLaunch?.(taskId)
      task = new TaskBrowser(taskId, this.device, launch ? new ComputerSession(this.device, launch) : null, this.getInApp)
      this.tasks.set(taskId, task)
    }
    return task
  }
  computer(taskId: string) { return this.tasks.get(taskId)?.computer }
  revokeComputers() {
    for (const task of this.tasks.values()) void task.computer?.revoke()
  }
  private closeTask(task: TaskBrowser): Promise<void> {
    const closing = task.close().finally(() => { this.closingTasks.delete(closing) })
    this.closingTasks.add(closing)
    return closing
  }
  async forget(taskId: string) {
    const task = this.tasks.get(taskId)
    this.tasks.delete(taskId)
    if (task) await this.closeTask(task)
  }
  private async http(req: IncomingMessage, res: ServerResponse) {
    // No web origin is allowed, even localhost. Only authenticated native clients.
    if (req.headers.origin || req.headers.host !== new URL(this.origin).host) { res.writeHead(403).end(); return }
    const url = new URL(req.url ?? '/', this.origin)
    if (url.pathname === '/session' && req.method === 'POST') {
      if (req.headers.authorization !== `Bearer ${this.secret}`) { res.writeHead(403).end(); return }
      let body = ''
      for await (const chunk of req) { body += chunk; if (body.length > 8192) { res.writeHead(413).end(); return } }
      let value: unknown
      try { value = JSON.parse(body) } catch { res.writeHead(400).end(); return }
      const request = sessionRequest.safeParse(value)
      if (!request.success) { res.writeHead(400).end(); return }
      const task = this.ensure(request.data.taskId)
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({
        url: `${this.origin}/mcp/${task.token}`,
        ...(task.computer ? { computerUrl: `${this.origin}/computer/${task.computer.token}` } : {}),
      }))
      return
    }
    const computer = url.pathname.startsWith('/computer/')
    const task = [...this.tasks.values()].find(task => computer
      ? task.computer && url.pathname === `/computer/${task.computer.token}`
      : url.pathname === `/mcp/${task.token}`)
    if (!task) { res.writeHead(404).end(); return }
    await task.connect(req, res, computer ? task.computer : null)
  }
  async close() {
    this.device.block('quit')
    for (const task of this.tasks.values()) void this.closeTask(task)
    this.tasks.clear()
    this.server.close()
    this.server.closeAllConnections()
    await Promise.allSettled(this.closingTasks)
  }
}
