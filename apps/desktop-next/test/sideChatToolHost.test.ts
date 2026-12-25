import assert from 'node:assert/strict'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { sideChatMainToolName, SideChatToolHost } from '../src/main/side-chat-tool-host.ts'

test('a side chat can deliver one message to the main chat through its MCP tool', async t => {
  const delivered: string[] = []
  const host = new SideChatToolHost(async message => {
    delivered.push(message)
    return true
  })
  await host.start()
  const client = new Client({ name: 'side-chat-test', version: '1.0.0' })
  t.after(async () => {
    await client.close().catch(() => undefined)
    await host.close()
  })
  await client.connect(new StreamableHTTPClientTransport(new URL(host.url())))

  const tools = await client.listTools()
  assert.deepEqual(tools.tools.map(tool => tool.name), [sideChatMainToolName])

  const first = await client.callTool({
    name: sideChatMainToolName,
    arguments: { message: "I'm good." },
  })
  assert.ok(!first.isError)
  assert.deepEqual(delivered, ["I'm good."])

  const duplicate = await client.callTool({
    name: sideChatMainToolName,
    arguments: { message: 'Again' },
  })
  assert.equal(duplicate.isError, true)
  assert.match(JSON.stringify(duplicate.content), /already sent/)
})

test('a rejected main-chat delivery is surfaced as a tool error', async t => {
  const host = new SideChatToolHost(async () => false)
  await host.start()
  const client = new Client({ name: 'side-chat-test', version: '1.0.0' })
  t.after(async () => {
    await client.close().catch(() => undefined)
    await host.close()
  })
  await client.connect(new StreamableHTTPClientTransport(new URL(host.url())))

  const result = await client.callTool({
    name: sideChatMainToolName,
    arguments: { message: 'Not delivered' },
  })
  assert.equal(result.isError, true)
  assert.match(JSON.stringify(result.content), /not sent/)
})
