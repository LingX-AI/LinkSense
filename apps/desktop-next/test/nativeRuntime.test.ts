import test from 'node:test'
import assert from 'node:assert/strict'
import { JsonRpcProcess } from '../src/main/runtime/json-rpc.ts'
import { childAgents } from '../src/renderer/src/runtimePresentation.ts'
import { questionForm } from '../src/main/runtime/protocol.ts'

test('full duplex RPC dispatches server requests even when their IDs collide with client requests', async () => {
  const received: unknown[] = []
  const source = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.method){console.log(JSON.stringify({id:m.id,method:'approval',params:{}}));console.log(JSON.stringify({method:'progress',params:{}}));console.log(JSON.stringify({id:m.id,result:{ok:true}}))}})`
  const rpc = new JsonRpcProcess(
    process.execPath,
    ['-e', source],
    (m) => received.push(m),
    () => {},
  )
  try {
    assert.deepEqual(await rpc.request('go'), { ok: true })
    assert.equal(received.length, 2)
  } finally {
    rpc.close()
  }
})

test('the side-chat deadline rejects a pending RPC with its original reason', async t => {
  const rpc = new JsonRpcProcess(process.execPath, ['-e', 'process.stdin.resume()'], () => {}, () => {})
  t.after(() => rpc.close())
  const controller = new AbortController()
  const pending = rpc.request('turn.start', {}, controller.signal)
  const timeout = new DOMException('Side chat timed out', 'TimeoutError')
  controller.abort(timeout)
  await assert.rejects(pending, error => error === timeout)
  await assert.rejects(rpc.request('session.open', {}, controller.signal), error => error === timeout)
})

test('provider process exit rejects subsequent requests instead of hanging', async () => {
  let finish!: () => void
  const exited = new Promise<void>((resolve) => {
    finish = resolve
  })
  const rpc = new JsonRpcProcess(
    process.execPath,
    ['-e', 'process.exit(7)'],
    () => {},
    () => finish(),
  )
  await exited
  await assert.rejects(rpc.request('next'), /Provider exited/)
  rpc.close()
})

test('questions preserve provider IDs, choices, descriptions and multi-select constraints', () => {
  const form = questionForm([
    {
      id: 'q',
      question: 'Choose',
      options: [{ label: 'A', description: 'First' }],
    },
    {
      question: 'Languages',
      multiSelect: true,
      options: [{ label: 'Rust' }, { label: 'TS' }],
    },
  ])
  assert.equal(form.presentation, 'linksense')
  assert.deepEqual(form.requestedSchema.required, ['q', 'Languages'])
  assert.match(form.requestedSchema.properties.q.description, /A: First/)
  assert.equal(form.requestedSchema.properties.Languages.type, 'array')
})

test('subagent status updates preserve history and never create duplicate cards', () => {
  const agents = childAgents([
    {
      type: 'event',
      kind: 'agent.updated',
      data: {
        id: 'child',
        name: 'Research',
        parentId: 'root',
        status: 'running',
        activity: { text: 'a' },
      },
    },
    {
      type: 'event',
      kind: 'agent.updated',
      data: { id: 'child', status: 'completed' },
    },
    {
      type: 'event',
      kind: 'other',
      data: { id: 'invented', status: 'running' },
    },
  ])
  assert.deepEqual(agents, [
    {
      id: 'child',
      name: 'Research',
      parentId: 'root',
      status: 'completed',
      model: undefined,
      activities: [{ text: 'a' }],
    },
  ])
})
