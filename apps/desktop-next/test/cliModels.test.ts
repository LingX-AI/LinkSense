import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { localAgentList } from '../src/main/cli-models.ts'
import { HarnessDriver } from '../src/main/runtime/harness-driver.ts'

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'linksense-cli-models-'))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }))
  return { codex: home, claude: home, dataDir: join(home, 'app'), home }
}

test('a stale core inventory cannot advertise an incompatible or unscanned CLI', () => {
  const list = localAgentList(['codex', 'claude', 'pi'].map(id =>
    ({ id, name: id, command: id, available: true })), new Map([
    ['codex', { source: 'managed', version: '0.177.4', downloadBytes: 100 }],
    ['claude', { source: 'incompatible', version: '1.0.0', downloadBytes: 100 }],
  ]))
  assert.deepEqual(list.map(item => item.available), [true, false, false])
})

test('Built-in Pi availability follows Core and never borrows Codex model names', async t => {
  const paths = await fixture(t)
  await writeFile(join(paths.codex, 'config.toml'), 'model="private-model"')
  for (const available of [true, false]) {
    const [pi] = localAgentList([{ id: 'pi', name: 'Pi', command: '', available }], new Map([
      ['pi', { source: 'builtin', version: '1.10.0', downloadBytes: null }],
    ]))
    assert.equal(pi.available, available)
    assert.equal('cliModel' in pi, false)
  }
})

test('inventory ignores personal model configuration even when it cannot be parsed', async t => {
  const dirs = await fixture(t)
  await writeFile(join(dirs.codex, 'config.toml'), 'invalid=')
  await writeFile(join(dirs.claude, 'settings.json'), '{')
  const list = localAgentList(['codex', 'claude', 'pi', 'dsh', 'ai-sdk'].map(id =>
    ({ id, name: id, command: id, available: true })), new Map())
  assert.ok(list.every(agent => !('cliModel' in agent)))
})

test('Codex preserves provider selection and configuration failures', async t => {
  const dirs = await fixture(t)
  for (const code of ['MODEL_PROVIDER_REQUIRED', 'MODEL_PROVIDER_SETTINGS_UNREADABLE']) {
    const driver = new HarnessDriver('codex', {
      part() {}, event() {}, config() {},
      request: async () => ({ error: code }),
    }, { dataDir: dirs.dataDir, mcp: {}, environment: {} })
    try {
      await assert.rejects(driver.open({ cwd: dirs.home, taskId: 'test' }), { message: code })
    } finally {
      driver.close()
    }
  }
})

test('a missing Git Bash prevents advertising either built-in or installed agents on Windows', () => {
  const list = localAgentList(['codex', 'pi'].map(id => ({ id, name: id, command: '', available: true })), new Map([
    ['codex', { source: 'system', version: '0.179.0', downloadBytes: 10 }],
    ['pi', { source: 'builtin', version: '1.10.0', downloadBytes: null }],
  ]), true)
  assert.ok(list.every(item => !item.available && item.runtime?.source === 'missing-bash' && !item.runtime.downloadBytes))
})
