// Opt-in integration check against the pinned DSH bootstrap and a loopback model.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openDshTurn } from '@linksense/ai-adapter/dsh-session'
import { responsesToolReply, sseResponse } from './responsesFixture.ts'

assert.ok(process.argv[2], 'Pass the installed DSH bootstrap directory')
const bootstrapDir = resolve(process.argv[2])
const root = await realpath(await mkdtemp(join(tmpdir(), 'linksense-dsh-context-')))
const workspace = join(root, 'workspace')
const model = 'fixture-model'
const modelContextWindow = 200_000
const gatewayToken = randomBytes(32).toString('base64url')
const marker = 'fixture-tool-output'
const inputFile = 'fixture.txt'
const sessionId = randomUUID()
let calls = 0
let providerError
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.url, '/v1/responses')
    assert.ok(request.headers.authorization === 'Bearer ' + gatewayToken)
    const body = JSON.parse(await new Response(request).text())
    assert.equal(body.model, model)
    calls += 1
    if (calls === 2) assert.ok(body.tools.some(tool => tool.name === 'read'))
    if (calls === 3) assert.ok(body.input.some(item =>
      item.type === 'function_call_output' && String(item.output).includes(marker)))
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(calls === 2
      ? responsesToolReply('read', { file_path: inputFile }, undefined, model)
      : sseResponse(calls === 1 ? 'Previous response' : 'Verified response', model))
  } catch (error) {
    providerError = error
    response.writeHead(400).end()
  }
})

try {
  await mkdir(workspace)
  await writeFile(join(workspace, inputFile), marker)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const gatewayBaseUrl = 'http://127.0.0.1:' + server.address().port + '/v1'
  const options = async name => {
    const runtimeHome = join(root, name)
    await mkdir(runtimeHome, { mode: 0o700 })
    return { bootstrapDir, runtimeHome, workspace, sessionId, gatewayBaseUrl, gatewayToken, model,
      contextWindow: modelContextWindow, signal: AbortSignal.timeout(20_000) }
  }
  const stream = async (turn, prompt) => {
    const parts = []
    try {
      await turn.session.stream({ prompt, emit: part => parts.push(part) })
      return { parts, checkpoint: await turn.session.exportCheckpoint() }
    } finally {
      await turn.session.close()
      assert.ifError(providerError)
    }
  }

  // This is the same adapter entry point used by the Runner, which owns its own usage reporting.
  const legacy = await stream(await openDshTurn(await options('legacy')), 'Begin a conversation')
  assert.equal(legacy.parts.some(part => part.type === 'context-usage'), false)
  const approvals = []
  const desktop = await stream(await openDshTurn({
    ...await options('desktop'),
    resumeFrom: legacy.checkpoint,
    approveTool: async tool => { approvals.push(tool.toolName); return true },
  }), 'Read the fixture file and continue')
  assert.equal(calls, 3)
  assert.deepEqual(approvals, ['read'])
  assert.ok(desktop.parts.some(part => part.type === 'text-delta' && part.delta.includes('Verified response')))
  const measurements = desktop.parts.filter(part => part.type === 'context-usage')
  assert.equal(measurements.length, 2, 'Only the two current desktop steps should report context')
  for (const reading of measurements) {
    assert.deepEqual(Object.keys(reading).sort(), ['modelContextWindow', 'type', 'usedTokens'])
    assert.equal(reading.modelContextWindow, modelContextWindow)
    assert.ok(Number.isSafeInteger(reading.usedTokens) && reading.usedTokens > 0)
  }
  assert.equal(desktop.parts.some(part => part.type === 'usage' && (
    part.inputTokens !== undefined || part.outputTokens !== undefined)), false)
  assert.ok(!JSON.stringify(measurements).includes(gatewayToken))
  console.log('DSH cold resume and tool turn reported two native context measurements')
} finally {
  server.closeAllConnections()
  await new Promise(resolveClose => server.close(resolveClose))
  await rm(root, { recursive: true, force: true })
}
