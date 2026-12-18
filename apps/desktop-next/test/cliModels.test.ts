import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { promisify } from 'node:util'
import { cliModelConfigPath, cliModelSummaries, codexModelDefaults, localAgentList } from '../src/main/cli-models.ts'
import { resolveCodexModelConfig, saveModelProviderSettings } from '../src/main/model-providers.ts'
import { saveServerModel } from '../src/main/server-model.ts'
import { claudeModelChoices } from '../src/main/runtime/claude.ts'
import { CodexDriver } from '../src/main/runtime/codex.ts'
import { array, object } from '../src/main/runtime/protocol.ts'

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'linksense-cli-models-'))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }))
  return { codex: home, claude: home, dataDir: join(home, 'app'), home }
}

test('the recovery action reveals the same native configuration file that is scanned', async t => {
  const dirs = await fixture(t)
  assert.equal(cliModelConfigPath(dirs.codex, 'codex'), join(dirs.codex, 'config.toml'))
  assert.equal(cliModelConfigPath(dirs.claude, 'claude'), join(dirs.claude, 'settings.json'))
})

test('a stale core inventory cannot advertise an incompatible or unscanned CLI', async t => {
  const paths = await fixture(t)
  const list = await localAgentList(['codex', 'claude', 'pi'].map(id =>
    ({ id, name: id, command: id, available: true })), paths, new Map([
    ['codex', { source: 'managed', version: '0.177.4', downloadBytes: 100 }],
    ['claude', { source: 'incompatible', version: '1.0.0', downloadBytes: 100 }],
  ]))
  assert.deepEqual(list.map(item => item.available), [true, false, false])
})

test('Pi availability follows the local CLI and never borrows Codex model names', async t => {
  const paths = await fixture(t)
  await writeFile(join(paths.codex, 'config.toml'), 'model="private-model"')
  for (const available of [true, false]) {
    const [pi] = await localAgentList([{ id: 'pi', name: 'Pi', command: '', available }], paths)
    assert.equal(pi.available, available)
    assert.equal(pi.cliModel, undefined)
  }
})

test('local CLI settings expose just the model and effort, including Claude custom aliases', async t => {
  const dirs = await fixture(t)
  const file = join(dirs.claude, 'settings.json')
  const env = {
    ANTHROPIC_AUTH_TOKEN: 'private', ANTHROPIC_BASE_URL: 'https://private.example',
    ANTHROPIC_DEFAULT_SONNET_MODEL: 'team/flash[1m]', CLAUDE_CODE_EFFORT_LEVEL: 'max',
  }
  await writeFile(file, JSON.stringify({ model: 'sonnet', effortLevel: 'high', env }))
  await writeFile(join(dirs.codex, 'config.toml'), 'model="team/sol"\nmodel_reasoning_effort="max"\n[mcp_servers.private]\ncommand="private"')
  assert.deepEqual(await cliModelSummaries(dirs, {}), {
    codex: { model: 'team/sol', effort: 'max' }, claude: { model: 'team/flash[1m]', effort: 'max' },
  })
  await writeFile(file, JSON.stringify({ model: 'new-model' }))
  assert.equal((await cliModelSummaries(dirs, {})).claude.model, 'new-model')
  await writeFile(file, '{broken')
  const scanned = await cliModelSummaries(dirs, {})
  assert.equal(scanned.claude.unreadable, true)
  assert.equal(scanned.codex.model, 'team/sol')
})

test('native Codex takes the user catalog, model and endpoint without importing tools or overriding server and gateway routes', async t => {
  const dirs = await fixture(t)
  const catalog = join(dirs.codex, 'models.json')
  await writeFile(catalog, '{"models":[]}')
  await writeFile(join(dirs.codex, 'config.toml'), [
    'model="team/sol"', 'model_reasoning_effort="max"', 'openai_base_url="http://127.0.0.1:19001/v1"',
    'model_catalog_json="models.json"', 'approval_policy="never"', '[mcp_servers.example]', 'command="private"',
  ].join('\n'))
  const { args, catalog: localCatalog } = await codexModelDefaults(dirs.codex)
  assert.equal(localCatalog, undefined)
  assert.deepEqual(args.sort(), [
    'model="team/sol"', 'model_reasoning_effort="max"', 'openai_base_url="http://127.0.0.1:19001/v1"',
    'model_catalog_json=' + JSON.stringify(catalog),
  ].sort())
  const resolved = () => resolveCodexModelConfig(dirs.dataDir, {
    LINKSENSE_MODEL_RELAY_URL: 'http://127.0.0.1:19002/v1', LINKSENSE_MODEL_RELAY_TOKEN: 'fixture',
  }, undefined, dirs.codex)
  assert.deepEqual((await resolved()).args.sort(), args)
  await saveModelProviderSettings(dirs.dataDir, { activeId: 'local', followServerModel: true, providers: [{
    id: 'local', name: 'Local', baseUrl: 'https://gateway.example/v1', defaultModel: 'chosen', models: [],
  }] })
  assert.ok((await resolved()).args.includes('model="chosen"'))
  saveServerModel(dirs.dataDir, 'server-model')
  const relay = await resolved()
  assert.deepEqual(relay.catalog?.map(model => model.id), ['server-model'])
  assert.equal(relay.args.some(arg => args.includes(arg)), false)
})

test('the native picker retains a hidden CLI default and its effort, but no unrelated hidden models', { timeout: 30_000 }, async t => {
  const { home } = await fixture(t)
  const env = process.env
  process.env = { ...env, HOME: home, USERPROFILE: home, CODEX_HOME: home, LINKSENSE_DATA_DIR: home, RUST_LOG: 'error' }
  delete process.env.LINKSENSE_CODEX_BIN
  t.after(() => { process.env = env })
  const cli = createRequire(import.meta.url).resolve('@openai/codex/bin/codex.js')
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'debug', 'models', '--bundled'], {
    timeout: 10_000, maxBuffer: 6 * 1024 * 1024,
  })
  const base = array(object(JSON.parse(stdout)).models).find(row => row.supported_in_api)
  assert.ok(base)
  const models = ['visible', 'active', 'other'].map(slug => ({
    ...base, slug, visibility: slug === 'visible' ? 'list' : 'hide',
    supported_reasoning_levels: ['medium', 'high'].map(effort => ({ effort, description: '' })),
    default_reasoning_level: 'medium',
  }))
  await writeFile(join(home, 'catalog.json'), JSON.stringify({ models }))
  await writeFile(join(home, 'config.toml'), [
    'model="active"', 'model_reasoning_effort="high"', 'model_catalog_json="catalog.json"',
    'openai_base_url="http://127.0.0.1:1/v1"',
  ].join('\n'))
  let options: unknown[] = []
  const driver = new CodexDriver({
    part() {}, event() {}, config: next => { options = next },
    request: async () => codexModelDefaults(home),
  })
  try {
    await driver.open({ cwd: home })
    const [model, effort] = options.map(object)
    assert.equal(model.currentValue, 'active')
    assert.deepEqual(array(model.options).map(row => row.value).sort(), ['active', 'visible'])
    assert.equal(effort.currentValue, 'high')
    assert.deepEqual(array(effort.options).map(row => row.value), ['medium', 'high'])
    await assert.rejects(driver.configure('model', 'other'), /Unknown Codex model/)
  } finally {
    driver.close()
  }
})

test('invalid endpoint credentials cannot enter arguments or fall through to a different service', async t => {
  const dirs = await fixture(t)
  await writeFile(join(dirs.codex, 'config.toml'), 'model="private"\nopenai_base_url="https://bad.example/?token=private"')
  await assert.rejects(codexModelDefaults(dirs.codex), /CLI_MODEL_CONFIG_INVALID/)
  assert.deepEqual((await cliModelSummaries(dirs, {})).codex, { unreadable: true })
})

test('Codex preserves native and shared configuration failures', async t => {
  const dirs = await fixture(t)
  for (const code of ['CLI_MODEL_CONFIG_INVALID', 'MODEL_PROVIDER_SETTINGS_UNREADABLE']) {
    const driver = new CodexDriver({
      part() {}, event() {}, config() {},
      request: async () => ({ error: code }),
    }, undefined, { LINKSENSE_DATA_DIR: dirs.dataDir })
    try {
      await assert.rejects(driver.open({ cwd: dirs.home }), { message: code })
    } finally {
      driver.close()
    }
  }
})

test('a named gateway uses only its selected entry, never LinkSense internal environment keys', async t => {
  const dirs = await fixture(t)
  const file = join(dirs.codex, 'config.toml')
  const config = [
    'model="org/model"', 'model_provider="team"', '[model_providers.other]', 'base_url="https://unused.example"',
    '[model_providers.team]', 'wire_api="responses"', 'base_url="https://team.example/v1"',
  ]
  await writeFile(file, [...config, 'env_key="TEAM_API_KEY"'].join('\n'))
  const resolved = await resolveCodexModelConfig(dirs.dataDir, {}, undefined, dirs.codex)
  const args = resolved.args.join('\n')
  assert.deepEqual(resolved.catalog, [{ id: 'org/model', name: 'org/model' }])
  assert.match(args, /model_provider="team"/)
  assert.match(args, /env_key="TEAM_API_KEY"/)
  assert.doesNotMatch(args, /unused/)
  await writeFile(file, [...config, 'env_key="LINKSENSE_MODEL_RELAY_TOKEN"'].join('\n'))
  await assert.rejects(codexModelDefaults(dirs.codex), /CLI_MODEL_CONFIG_INVALID/)
})

test('Claude maps aliases to their wire model without replacing a non-first default or a custom id', () => {
  const models = [
    { value: 'default', displayName: 'Default', description: '', resolvedModel: 'team/flash[1m]' },
    { value: 'opus', displayName: 'Opus', description: '', resolvedModel: 'other' },
    { value: 'sonnet', displayName: 'Sonnet', description: '', resolvedModel: 'team/flash[1m]' },
    { value: 'team/flash[1m]', displayName: 'Flash', description: '', resolvedModel: 'team/flash[1m]' },
  ]
  const picks = claudeModelChoices(models, 'default')
  assert.equal(picks.current, 'team/flash[1m]')
  assert.equal(picks.choices.length, 2)
  assert.equal(claudeModelChoices(models, 'sonnet').current, 'team/flash[1m]')
  assert.equal(claudeModelChoices(models, 'other').current, 'opus')
})
