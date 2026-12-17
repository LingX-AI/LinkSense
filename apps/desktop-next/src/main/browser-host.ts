import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import type { Rectangle } from 'electron'
import type { Browser, BrowserContext } from 'playwright'
import type { createConnection } from '@playwright/mcp'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { StdioServerParameters } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema, ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { BrowserControl, browserUrl, taskBrowserTarget, taskBrowserWindowArgs } from './browser-control.ts'
import {
  callInAppBrowserTool, inAppBrowserAutomationToolNames, openInAppBrowserTool,
  type InAppBrowserAutomationHost,
} from './in-app-browser-automation.ts'
import { ComputerSession, DeviceAvailability } from './computer-mcp.ts'

/** One task owns one isolated, visible browser. Tool discovery never opens it. */
class TaskBrowser {
  readonly token = randomUUID()
  private readonly control: BrowserControl
  private readonly connections = new Map<string, StreamableHTTPServerTransport>()
  private readonly computerConnections = new Map<string, StreamableHTTPServerTransport>()
  private browser?: Browser
  private closing: Promise<void> = Promise.resolve()
  private activeCall?: AbortSignal
  private clientPromise?: Promise<Client>
  private official?: Awaited<ReturnType<typeof createConnection>>
  private readonly taskId: string
  private readonly cwd: string
  private readonly getWorkArea?: () => Rectangle
  private readonly getInApp?: (taskId: string) => InAppBrowserAutomationHost | null
  readonly computer: ComputerSession | null

  constructor(
    taskId: string,
    cwd: string,
    device: DeviceAvailability,
    computer: ComputerSession | null,
    getWorkArea?: () => Rectangle,
    getInApp?: (taskId: string) => InAppBrowserAutomationHost | null,
  ) {
    this.taskId = taskId
    this.cwd = cwd
    this.control = new BrowserControl(device)
    this.computer = computer
    this.getWorkArea = getWorkArea
    this.getInApp = getInApp
  }

  private closeWindow(): Promise<void> {
    const browser = this.browser
    if (browser) {
      this.browser = undefined
      this.closing = browser.close().catch(() => {
        if (browser.isConnected()) console.warn('[main] Unable to close task browser')
      })
    }
    return this.closing
  }

  private async context(): Promise<BrowserContext> {
    // Playwright MCP calls this factory lazily, on the first tool invocation.
    const signal = this.activeCall
    if (!signal) throw new Error('No active browser request')
    const { chromium } = await import('playwright')
    signal.throwIfAborted()
    const browser = await chromium.launch({
      ...taskBrowserTarget(),
      headless: false,
      chromiumSandbox: true,
      args: taskBrowserWindowArgs(this.getWorkArea?.()),
    })
    try {
      signal.throwIfAborted()
      this.browser = browser
      browser.once('disconnected', () => {
        if (this.browser === browser) this.browser = undefined
      })
      // A private context keeps the user's daily profile out of the task.
      // Let the native window control the viewport and display density.
      const context = await browser.newContext({ viewport: null, acceptDownloads: false, serviceWorkers: 'block' })
      await context.route('**/*', route => {
        const url = new URL(route.request().url())
        return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
          ? route.continue() : route.abort()
      })
      context.on('page', page => page.once('close', () => {
        if (this.browser === browser && !context.pages().length) void this.closeWindow()
      }))
      signal.throwIfAborted()
      return context
    } catch (error) {
      await browser.close().catch(() => {})
      throw error
    }
  }

  private async client(): Promise<Client> {
    this.clientPromise ??= (async () => {
      const { createConnection } = await import('@playwright/mcp')
      this.official = await createConnection({
        outputDir: join(this.cwd, '.playwright-mcp'),
        capabilities: ['core', 'vision'], sharedBrowserContext: true }, () => this.context())
      const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
      const client = new Client({ name: 'linksense-browser-host', version: '1.0.0' }, { capabilities: { roots: {} } })
      client.setRequestHandler(ListRootsRequestSchema, async () => ({ roots: [{ uri: pathToFileURL(this.cwd).href, name: 'Task workspace' }] }))
      await this.official.connect(serverTransport)
      await client.connect(clientTransport)
      return client
    })()
    return this.clientPromise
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
        await this.registerBrowserTools(proxy)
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

  private async registerBrowserTools(proxy: Server) {
    const client = await this.client()
    if (this.getInApp) {
      proxy.setRequestHandler(ListToolsRequestSchema, async () => {
        const { tools } = await client.listTools()
        return {
          tools: [
            openInAppBrowserTool,
            ...tools
              .filter(tool => inAppBrowserAutomationToolNames.has(tool.name))
              .map(tool => tool.name === 'browser_navigate'
                ? { ...tool, description: 'Navigate the current LinkSense built-in browser tab to a URL.' }
                : tool.name === 'browser_tabs'
                  ? { ...tool, description: 'List, create, close, or select tabs in the LinkSense built-in browser.' }
                  : tool.name === 'browser_snapshot'
                    ? { ...tool, description: 'Capture an accessibility snapshot of the current LinkSense built-in browser page.' }
                    : tool),
          ],
        }
      })
      proxy.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
        const host = this.getInApp?.(this.taskId)
        if (!host) return { isError: true, content: [{ type: 'text', text: 'Built-in browser is unavailable.' }] }
        return callInAppBrowserTool(host, request.params.name, request.params.arguments, extra.signal)
      })
      return
    }
    proxy.setRequestHandler(ListToolsRequestSchema, () => client.listTools())
    proxy.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      try {
        const { name, arguments: args } = request.params
        const url = args?.url
        if (name === 'browser_navigate' || (name === 'browser_tabs' && args?.action === 'new' && url !== undefined)) {
          if (typeof url !== 'string') throw new Error('Missing browser URL')
          browserUrl(url)
        }
        return await this.control.run(async signal => {
          // The final native tab can disappear before MCP has disposed its
          // backend. Wait for disconnection instead of replaying a navigation.
          await this.closing
          signal.throwIfAborted()
          this.activeCall = signal
          try {
            const result = await client.callTool(request.params, undefined, { timeout: 120_000, signal })
            // The MCP factory delegates disposal of a supplied context to its owner.
            if (name === 'browser_close' && !result.isError) await this.closeWindow()
            return result
          } catch (error) {
            // A transport timeout or cancellation is not proof the browser stopped.
            await this.closeWindow()
            throw error
          } finally {
            this.activeCall = undefined
          }
        }, extra.signal)
      } catch (error) { return { isError: true, content: [{ type: 'text', text: String(error) }] } }
    })
  }

  async close() {
    this.control.close()
    await Promise.allSettled([
      this.computer?.close(),
      this.official?.close(),
      this.closeWindow(),
      ...[...this.connections.values(), ...this.computerConnections.values()].map(transport => transport.close()),
    ])
  }
}

export class BrowserHost {
  readonly device = new DeviceAvailability()
  private tasks = new Map<string, TaskBrowser>()
  private secret = randomUUID()
  private server = createServer((req, res) => { void this.http(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end() }) })
  private origin = ''
  private readonly computerLaunch?: (taskId: string) => StdioServerParameters | null
  private readonly getWorkArea?: () => Rectangle
  private readonly getInApp?: (taskId: string) => InAppBrowserAutomationHost | null
  constructor(
    computerLaunch?: (taskId: string) => StdioServerParameters | null,
    getWorkArea?: () => Rectangle,
    getInApp?: (taskId: string) => InAppBrowserAutomationHost | null,
  ) {
    this.computerLaunch = computerLaunch
    this.getWorkArea = getWorkArea
    this.getInApp = getInApp
  }
  async start() {
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve))
    const address = this.server.address()
    if (!address || typeof address === 'string') throw new Error('Browser host failed to start')
    this.origin = `http://127.0.0.1:${address.port}`
  }
  environment() { return { LINKSENSE_BROWSER_HOST: this.origin, LINKSENSE_BROWSER_SECRET: this.secret } }
  private ensure(taskId: string, cwd: string) {
    let task = this.tasks.get(taskId)
    if (!task) {
      const launch = this.computerLaunch?.(taskId)
      task = new TaskBrowser(
        taskId, cwd, this.device, launch ? new ComputerSession(this.device, launch) : null,
        this.getWorkArea, this.getInApp,
      )
      this.tasks.set(taskId, task)
    }
    return task
  }
  computer(taskId: string) { return this.tasks.get(taskId)?.computer }
  revokeComputers() {
    for (const task of this.tasks.values()) void task.computer?.revoke()
  }
  async forget(taskId: string) { const task = this.tasks.get(taskId); this.tasks.delete(taskId); await task?.close() }
  private async http(req: IncomingMessage, res: ServerResponse) {
    // No web origin is allowed, even localhost. Only authenticated native clients.
    if (req.headers.origin || req.headers.host !== new URL(this.origin).host) { res.writeHead(403).end(); return }
    const url = new URL(req.url ?? '/', this.origin)
    if (url.pathname === '/session' && req.method === 'POST') {
      if (req.headers.authorization !== `Bearer ${this.secret}`) { res.writeHead(403).end(); return }
      let body = ''
      for await (const chunk of req) { body += chunk; if (body.length > 8192) { res.writeHead(413).end(); return } }
      const { taskId, cwd } = JSON.parse(body)
      if (typeof taskId !== 'string' || !taskId || typeof cwd !== 'string') { res.writeHead(400).end(); return }
      const task = this.ensure(taskId, cwd)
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
    const closing = [...this.tasks.values()].map(task => task.close())
    this.tasks.clear()
    this.server.close()
    this.server.closeAllConnections()
    await Promise.allSettled(closing)
  }
}
