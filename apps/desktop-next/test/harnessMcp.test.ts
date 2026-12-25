import assert from 'node:assert/strict'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openSessionMcp, sessionMcpSources } from '../src/main/runtime/harness-mcp.ts'

test('a linked stdio MCP executes only an enabled tool after a matching one-shot approval', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'linksense-harness-mcp-'))
  const script = join(cwd, 'server.cjs')
  const marker = join(cwd, 'called')
  await writeFile(script, `
    const { createInterface } = require('node:readline')
    const { writeFileSync } = require('node:fs')
    createInterface({ input: process.stdin }).on('line', line => {
      const { method, id, params } = JSON.parse(line)
      if (id === undefined) return
      switch (method) {
        case 'initialize':
          return send(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } })
        case 'tools/list':
          return send(id, params?.cursor === 'next'
            ? { tools: [{ name: 'hello', inputSchema: { type: 'object' } }] }
            : { tools: [{ name: 'disabled', inputSchema: { type: 'object' } }], nextCursor: 'next' })
        case 'tools/call':
          writeFileSync(process.argv[2], 'called')
          return send(id, { content: [{ type: 'text', text: 'confirmed MCP reply' }] })
        default:
          console.log(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown request' } }))
      }
    })
    function send(id, result) {
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
    }
  `)
  const params = { cwd }
  const linked = async () => ({
    'mcp_servers.sample': { command: process.execPath, args: [script, marker], disabled_tools: ['disabled'] },
    'mcp_servers.LINKSENSE_COMPUTER': { command: 'do-not-start' },
  })
  const sources = await sessionMcpSources({ linked, params, restrict: false })
  assert.deepEqual(sources.map(([name]) => name), ['sample'])
  assert.deepEqual(await sessionMcpSources({ linked, params, restrict: true }), [])
  let accepted = false
  const mcp = await openSessionMcp({
    params, sources, sessionId: 'mcp-fixture', signal: AbortSignal.timeout(5_000),
    approve: async ({ toolName, toolCallId, input }) => {
      assert.equal(toolName, 'mcp__sample__hello')
      assert.equal(toolCallId, 'hello-call')
      assert.deepEqual(input, { who: 'test' })
      return accepted
    },
  })
  try {
    assert.deepEqual(Object.keys(mcp.tools), ['mcp__sample__hello'])
    const tool = mcp.tools['mcp__sample__hello']
    assert.equal(typeof tool.execute, 'function')
    const invoke = async () => tool.execute!({ who: 'test' }, { toolCallId: 'hello-call', messages: [], context: undefined })
    await assert.rejects(invoke(), /Tool use was declined/)
    await assert.rejects(access(marker), { code: 'ENOENT' })
    accepted = true
    assert.deepEqual(await invoke(), { content: [{ type: 'text', text: 'confirmed MCP reply' }] })
    await access(marker)
  } finally {
    await mcp.close()
    await rm(cwd, { recursive: true, force: true })
  }
})
