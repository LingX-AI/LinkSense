import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { prepareDshSharedModel } from '../src/main/dsh-shared-model.ts'

test('a provider with mixed reasoning levels produces a valid DSH catalog for every model', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'linksense-dsh-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { patchPath } = await prepareDshSharedModel(dir, 'task', {
    providerId: 'team', name: 'Team', protocol: 'responses', baseUrl: 'http://127.0.0.1:4321/v1',
    apiKey: 'test-only', defaultModel: 'first',
    models: [
      { id: 'first', name: 'First', reasoning: { levels: ['high'] } },
      { id: 'second', name: 'Second', reasoning: { levels: ['none', 'low', 'high', 'max'] } },
      { id: 'native', name: 'Native', reasoning: { levels: ['off', 'minimal', 'medium', 'xhigh', 'persistent'] } },
      { id: 'off', name: 'Off', reasoning: { levels: ['off'] } },
      { id: 'unknown', name: 'Unknown', reasoning: { levels: ['persistent'] } },
    ],
  })
  const [adapter] = JSON.parse(await readFile(patchPath, 'utf8'))
  const models = adapter.config.providers['linksense-team'].models
  assert.deepEqual(models[0].reasoningEfforts, { high: 'high' })
  assert.deepEqual(models[1].reasoningEfforts, { off: 'none', low: 'low', high: 'high', max: 'max' })
  assert.deepEqual(models[2].reasoningEfforts, { off: 'off', minimal: 'minimal', medium: 'medium', xhigh: 'xhigh' })
  assert.equal(models[3].reasoningEfforts, false)
  assert.equal(models[4].reasoningEfforts, false)
})

test('DSH rejects a missing gateway token before preparing a runtime home', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'linksense-dsh-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await assert.rejects(prepareDshSharedModel(dir, 'task', {
    providerId: 'team', name: 'Team', protocol: 'responses', baseUrl: 'http://127.0.0.1:4321/v1',
    apiKey: '', defaultModel: 'first', models: [{ id: 'first', name: 'First' }],
  }), /MODEL_PROVIDER_INCOMPATIBLE/)
})
