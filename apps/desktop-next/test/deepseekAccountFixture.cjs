#!/usr/bin/env node
// Personal options must never be used, even when no shared provider is advertised.
const { createInterface } = require('node:readline')
const { readFileSync, writeFileSync, appendFileSync, existsSync } = require('node:fs')
const assert = require('node:assert/strict')
const { join } = require('node:path')

if (process.argv[2] === '--version') {
  console.log('0.2.2-rc.5')
  process.exit(0)
}
assert.deepEqual(process.argv.slice(2, 5), ['--profile', 'acp', '--patch'])
const patch = JSON.parse(readFileSync(process.argv[5], 'utf8'))
const { provider, model: requested } = patch.find(entry => entry.id === 'acp').config
assert.equal(provider, 'linksense-fixture')
assert.ok(process.env.LINKSENSE_SHARED_MODEL_KEY)
const wire = id => JSON.stringify([provider, id])
const file = join(__dirname, 'picked')
let model = 'billed'
const sessionId = 'fixture-id'
const options = () => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [
    { group: 'deepseek-official', name: 'API', options: [{ value: 'billed', name: 'Other' }] },
    { group: 'deepseek-account', name: 'Personal', options: [{ value: 'personal', name: 'Personal' }] },
    { group: provider, name: 'Fixture', options: [
      { value: wire(requested), name: requested === 'one' ? 'Shared One' : 'Shared Two' },
      { value: wire(requested === 'one' ? 'two' : 'one'), name: requested === 'one' ? 'Shared Two' : 'Shared One' },
    ] },
  ].filter(group => group.group !== provider || !existsSync(join(__dirname, 'unavailable'))) },
  { id: 'reasoning_effort', name: 'Reasoning', category: 'thought_level', type: 'select', currentValue: '',
    options: [{ value: '', name: 'Provider default' }, { value: 'high', name: 'High' }] },
]
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return
  appendFileSync(join(__dirname, 'calls'), method + '\n')
  switch (method) {
    case 'initialize':
      return send({ id, result: {
        protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } }, authMethods: [],
      } })
    case 'session/new':
      return send({ id, result: { sessionId, configOptions: options() } })
    case 'session/resume':
      assert.equal(params.sessionId, sessionId)
      model = readFileSync(file, 'utf-8')
      return send({ id, result: { configOptions: options() } })
    case 'session/set_config_option':
      assert.equal(params.sessionId, sessionId)
      assert.ok([wire('one'), wire('two')].includes(params.value))
      if (existsSync(join(__dirname, 'reject')))
        return send({ id, error: { code: -32000, message: 'private upstream diagnostics' } })
      model = params.value
      writeFileSync(file, model)
      return send({ id, result: { configOptions: options() } })
    case 'session/prompt':
      assert.equal(params.sessionId, sessionId)
      assert.equal(model, wire('two'))
      send({ method: 'session/update', params: { sessionId, update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'shared-reply' },
      } } })
      return send({ id, result: { stopReason: 'end_turn' } })
    default:
      return send({ id, error: { code: -32601, message: 'unsupported' } })
  }
})
