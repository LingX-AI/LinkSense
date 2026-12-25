// A local, network-free server for the native Codex inventory and desktop smoke tests.
import { createInterface } from 'node:readline'
import { writeFileSync } from 'node:fs'
import process from 'node:process'
import console from 'node:console'

createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (id == null) return
  if (method === 'server/discover') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }))
    return
  }
  if (method === 'tools/list' && process.env.FIXTURE_READY) writeFileSync(process.env.FIXTURE_READY, 'ready')
  const result = method === 'initialize'
    ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'local', version: '1.0' } }
    : method === 'tools/list' ? { tools: [{ name: 'hello', inputSchema: { type: 'object' } }] }
    : method === 'resources/list' ? { resources: [] } : { resourceTemplates: [] }
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
})
