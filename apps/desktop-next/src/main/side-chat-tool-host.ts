import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { sideChatMainMessageLimit } from '../shared/side-chat.ts'

export const sideChatMcpServerName = 'linksense_side_chat'
export const sideChatMainToolName = 'send_to_main_chat'

const inputSchema = z.strictObject({
  message: z.string().trim().min(1).max(sideChatMainMessageLimit),
})

const tool: Tool = {
  name: sideChatMainToolName,
  description:
    'Send one message to the main conversation. Use only when the user explicitly asks you to send, tell, or relay a message to the main chat. Pass only the message to send, without commentary or a prefix. At most one message can be sent per side-chat turn.',
  inputSchema: {
    type: 'object',
    properties: {
      message: {
        type: 'string',
        minLength: 1,
        maxLength: sideChatMainMessageLimit,
        description: 'The exact message to send to the main chat.',
      },
    },
    required: ['message'],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
}

/** One ephemeral, loopback-only MCP server for one local side-chat turn. */
export class SideChatToolHost {
  private readonly token = randomUUID()
  private readonly connections = new Map<string, StreamableHTTPServerTransport>()
  private readonly server = createServer((request, response) => {
    void this.http(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500)
      response.end()
    })
  })
  private origin = ''
  private sent = false
  private readonly deliver: (message: string) => Promise<boolean>

  constructor(deliver: (message: string) => Promise<boolean>) {
    this.deliver = deliver
  }

  async start() {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => {
        this.server.off('error', reject)
        resolve()
      })
    })
    const address = this.server.address()
    if (!address || typeof address === 'string') throw new Error('Side-chat tool host failed to start')
    this.origin = `http://127.0.0.1:${address.port}`
  }

  url() {
    if (!this.origin) throw new Error('Side-chat tool host is not running')
    return `${this.origin}/mcp/${this.token}`
  }

  private async http(request: IncomingMessage, response: ServerResponse) {
    if (request.headers.origin || request.headers.host !== new URL(this.origin).host) {
      response.writeHead(403).end()
      return
    }
    const url = new URL(request.url ?? '/', this.origin)
    if (url.pathname !== `/mcp/${this.token}`) {
      response.writeHead(404).end()
      return
    }
    const sessionId = request.headers['mcp-session-id']
    let transport = typeof sessionId === 'string' ? this.connections.get(sessionId) : undefined
    if (!transport) {
      if (sessionId || request.method !== 'POST') {
        response.writeHead(404).end()
        return
      }
      const mcp = new Server(
        { name: sideChatMcpServerName, version: '1.0.0' },
        { capabilities: { tools: {} } },
      )
      mcp.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [tool] }))
      mcp.setRequestHandler(CallToolRequestSchema, request =>
        this.call(request.params.name, request.params.arguments))
      const created = new StreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID,
        onsessioninitialized: id => { this.connections.set(id, created) },
      })
      await mcp.connect(created)
      const onClose = created.onclose
      created.onclose = () => {
        onClose?.()
        if (created.sessionId) this.connections.delete(created.sessionId)
      }
      transport = created
    }
    await transport.handleRequest(request, response)
  }

  private async call(name: unknown, value: unknown) {
    if (name !== sideChatMainToolName) {
      return { isError: true, content: [{ type: 'text' as const, text: 'Unknown side-chat tool.' }] }
    }
    const parsed = inputSchema.safeParse(value)
    if (!parsed.success) {
      return {
        isError: true,
        content: [{ type: 'text' as const, text: 'Provide one non-empty message.' }],
      }
    }
    if (this.sent) {
      return {
        isError: true,
        content: [{ type: 'text' as const, text: 'A message was already sent to the main chat in this turn.' }],
      }
    }
    let delivered = false
    try {
      delivered = await this.deliver(parsed.data.message)
    } catch {
      delivered = false
    }
    if (!delivered) {
      return {
        isError: true,
        content: [{
          type: 'text' as const,
          text: 'The message could not be sent to the main chat. Tell the user it was not sent.',
        }],
      }
    }
    this.sent = true
    return { content: [{ type: 'text' as const, text: 'Message sent to the main chat.' }] }
  }

  async close() {
    const connections = [...this.connections.values()]
    this.connections.clear()
    await Promise.allSettled(connections.map(transport => transport.close()))
    this.server.close()
    this.server.closeAllConnections()
  }
}
