import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { CodexHostClient } from '../src/main/codex-host.ts'
import { codexHomePath, runtimeHomePath } from '../src/main/desktop-paths.ts'
import { LocalCapabilities } from '../src/main/local-capabilities.ts'
import { agentSkillFolders } from '../src/main/local-skills.ts'
import { mcpConfigForSession } from '../src/main/local-mcp.ts'
import { listWorkspaceSkillCommands } from '../src/main/skill-commands.ts'
import { openSessionMcp, sessionMcpSources } from '../src/main/runtime/harness-mcp.ts'
import { JsonRpcProcess } from '../src/main/runtime/json-rpc.ts'
import { array, object } from '../src/main/runtime/protocol.ts'

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'linksense-sources-')))
  const dataDir = path.join(root, 'data')
  const home = path.join(root, 'user')
  const paths = { dataDir, home, codex: path.join(home, '.codex'), claude: path.join(home, '.claude') }
  const privateHome = runtimeHomePath(dataDir)
  const privateCodex = codexHomePath(dataDir)
  const imports = path.join(privateCodex, 'skills')
  const config = path.join(paths.codex, 'config.toml')
  const env = { ...process.env, HOME: privateHome, USERPROFILE: privateHome, CODEX_HOME: privateCodex }
  delete env.LINKSENSE_CODEX_BIN
  const host = new CodexHostClient()
  host.setEnvironment(env)
  t.after(async () => {
    host.kill()
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  })
  for (const dir of [home, paths.codex, paths.claude, privateHome, privateCodex]) await mkdir(dir, { recursive: true })
  const library = new LocalCapabilities(paths, host)
  const list = () => library.list(privateHome)
  async function skill(folder: string, name: string) {
    const directory = path.join(folder, 'skills', name)
    await mkdir(directory, { recursive: true })
    await writeFile(path.join(directory, 'SKILL.md'), '---\nname: ' + name + '\ndescription: Local fixture\n---\n# Test\n')
    return directory
  }
  return { paths, home, config, imports, library, list, skill, env, privateHome, host }
}

test('inventory can start after the missing CLI becomes available without restarting the desktop', async t => {
  const { host, env } = await fixture(t)
  host.setEnvironment({ ...env, LINKSENSE_MANAGED_CLIS: '1' })
  await assert.rejects(host.request('app/installed'), /RUNTIME_UNAVAILABLE/)
  host.setEnvironment(env)
  assert.ok(await host.request('app/installed', { forceRefresh: false }))
})

test('with Codex unavailable, local MCP can be found, imported, used and removed without querying Codex', async t => {
  const { paths, home, env, list, library, privateHome, host } = await fixture(t)
  host.setEnvironment({ ...env, LINKSENSE_MANAGED_CLIS: '1' })
  const request = t.mock.method(host, 'request')
  const fixtureServer = path.join(import.meta.dirname, 'localMcpFixture.mjs')
  const marker = path.join(privateHome, 'mcp-started')
  const config = path.join(home, '.mcp.json')
  const source = JSON.stringify({ mcpServers: {
    example: { command: process.execPath, args: [fixtureServer], env: { FIXTURE_READY: marker } },
    reserved: { command: 'must-not-override' },
  }, unrelated: 'fixture-private-value' })
  await writeFile(config, source)
  const privateConfig = path.join(codexHomePath(paths.dataDir), 'config.toml')
  const reserved = '[mcp_servers.reserved]\ncommand="original"\n'
  await writeFile(privateConfig, reserved)

  const before = await list()
  assert.equal(before.incomplete, false)
  assert.equal(before.codexAvailable, false)
  assert.deepEqual(before.skills, [])
  assert.equal(request.mock.callCount(), 0)
  assert.doesNotMatch(JSON.stringify(before), /fixture-private-value|localMcpFixture|mcp-started/)
  const example = before.mcpServers.find(server => server.name === 'example')!
  const collision = before.mcpServers.find(server => server.name === 'reserved')!
  assert.equal(example.state, 'available')
  assert.equal(example.auto, true)
  assert.equal(collision.state, 'conflict')
  assert.equal(collision.auto, undefined)
  await assert.rejects(library.setLinked(collision.id, true))
  await library.setLinked(example.id, true)
  assert.equal((await list()).mcpServers.find(server => server.id === example.id)?.state, 'linked')
  assert.doesNotMatch(await readFile(path.join(paths.dataDir, 'mcp-links.json'), 'utf8'), /mcp-started|fixture-private-value/)
  await assert.rejects(stat(marker), { code: 'ENOENT' })

  const linked = () => mcpConfigForSession(paths)
  const params = { cwd: privateHome }
  const mcp = await openSessionMcp({
    sources: await sessionMcpSources({ linked, params, restrict: false }),
    params, sessionId: 'mcp-without-codex', signal: AbortSignal.timeout(5_000), approve: async () => false,
  })
  try {
    assert.deepEqual(Object.keys(mcp.tools), ['mcp__example__hello'])
    assert.equal(await readFile(marker, 'utf8'), 'ready')
  } finally {
    await mcp.close()
  }
  await library.setEnabled(example.id, false)
  assert.deepEqual(await linked(), {})
  await library.setEnabled(example.id, true)
  assert.ok('mcp_servers.example' in await linked())
  await library.setLinked(example.id, false)
  assert.deepEqual(await linked(), {})
  assert.equal(await readFile(config, 'utf8'), source)
  assert.equal(await readFile(privateConfig, 'utf8'), reserved)
  assert.equal(request.mock.callCount(), 0)
})

test('missing Codex does not hide errors from real MCP configuration files', async t => {
  const { env, home, list, host } = await fixture(t)
  host.setEnvironment({ ...env, LINKSENSE_MANAGED_CLIS: '1' })
  const request = t.mock.method(host, 'request')
  await writeFile(path.join(home, '.claude.json'), '{private-broken-data')
  await writeFile(path.join(home, '.mcp.json'), JSON.stringify({ mcpServers: { available: { command: 'fixture' } } }))

  const data = await list()
  assert.equal(data.incomplete, true)
  assert.equal(data.codexAvailable, false)
  assert.equal(data.mcpServers.find(server => server.name === 'available')?.state, 'available')
  assert.doesNotMatch(JSON.stringify(data), /private-broken-data/)
  assert.equal(request.mock.callCount(), 0)
})

test('skips a queued capability inventory after a newer refresh is requested', async t => {
  const { host, library } = await fixture(t)
  let requests = 0
  host.request = async method => {
    requests++
    if (method === 'skills/list') return { data: [{ skills: [], errors: [] }] }
    if (method === 'mcpServerStatus/list') return { data: [], nextCursor: null }
    if (method === 'app/installed') return { apps: [] }
    throw new Error('Unexpected request')
  }
  const first = library.list(null)
  const second = library.list(null)
  await assert.rejects(first, /STALE_CAPABILITY_REQUEST/)
  await second
  assert.equal(requests, 3)
})

test('global and agent skills share one row per real folder, link into the host, toggle and unlink safely', async t => {
  const { paths, home, imports, list, skill, library, privateHome, host } = await fixture(t)
  const global = await skill(path.join(home, '.agents'), 'shared-sample')
  const specific = await skill(paths.codex, 'codex-sample')
  await mkdir(path.join(paths.claude, 'skills'))
  await symlink(global, path.join(paths.claude, 'skills', 'alias'), 'junction')
  await symlink(path.join(home, 'missing'), path.join(paths.claude, 'skills', 'broken'), 'junction')
  if (process.platform !== 'win32') await symlink('loop', path.join(paths.claude, 'skills', 'loop'), 'dir')
  const before = await list()
  assert.equal(before.incomplete, false)
  const shared = before.skills.filter(s => s.name === 'shared-sample')
  assert.equal(shared.length, 1)
  assert.deepEqual(shared[0].sources, ['global', 'claude'])
  assert.equal(shared[0].auto, true)
  const item = before.skills.find(s => s.name === 'codex-sample')!
  assert.equal(item.state, 'available')
  assert.equal(item.auto, true)
  assert.ok(!JSON.stringify(before).includes(home))
  const active = async () => JSON.stringify(await host.request('skills/list', { cwds: [privateHome], forceReload: true }))
  assert.doesNotMatch(await active(), /shared-sample|codex-sample/)
  await assert.rejects(library.setLinked('../other', true))
  await library.setLinked(item.id, true)
  const files = (await readdir(imports)).filter(name => name.startsWith('linksense-'))
  assert.equal(files.length, 1)
  const link = path.join(imports, files[0])
  assert.equal(await realpath(link), specific)
  assert.match(await active(), /codex-sample/)
  const linked = (await list()).skills.find(s => s.id === item.id)!
  assert.equal(linked.state, 'linked')
  await library.setEnabled(item.id, false)
  assert.equal((await list()).skills.find(s => s.id === item.id)?.enabled, false)
  await library.setEnabled(item.id, true)
  await library.setLinked(item.id, false)
  assert.doesNotMatch(await active(), /codex-sample/)
  assert.ok((await stat(path.join(specific, 'SKILL.md'))).isFile())
  await list()
  await library.setLinked(item.id, true)
  await list()
  await unlink(link)
  await mkdir(link)
  await assert.rejects(library.setLinked(item.id, false))
  assert.ok((await stat(link)).isDirectory())
})

test('a missing source can be unlinked, but a native or conflicting skill is never overwritten', async t => {
  const { paths, imports, skill, library, list } = await fixture(t)
  await skill(paths.codex, 'taken')
  await skill(codexHomePath(paths.dataDir), 'taken')
  const target = await skill(paths.claude, 'temporary')
  const before = await list()
  const blocked = before.skills.find(s => s.name === 'taken' && s.sources.includes('codex'))!
  assert.equal(blocked.state, 'conflict')
  await assert.rejects(library.setLinked(blocked.id, true))
  const id = before.skills.find(s => s.name === 'temporary')!.id
  await library.setLinked(id, true)
  await rm(target, { recursive: true })
  assert.equal((await list()).skills.find(s => s.id === id)?.state, 'missing')
  await library.setLinked(id, false)
  assert.ok((await stat(path.join(imports, 'taken', 'SKILL.md'))).isFile())
})

test('MCP uses a per-server reference, rejects changed settings and never exports credentials', async t => {
  const { home, config, paths, list, library } = await fixture(t)
  const original = '[mcp_servers.local_example]\ncommand="service"\nargs=["private-argument"]\n[mcp_servers.local_example.env]\nEXAMPLE="private-value"\n'
  await writeFile(config, original)
  await writeFile(path.join(home, '.claude.json'), JSON.stringify({
    mcpServers: {
      local_example: { command: 'alternative' },
      remote: { type: 'http', url: 'https://example.org/private-url', headers: { Authorization: 'private-header' } },
      linksense_computer: { command: 'forbidden' }, off: { command: 'skip', disabled: true },
      unsafe: { command: 'skip', env_vars: ['LINKSENSE_MODEL_API_KEY'] },
      obsolete: { type: 'sse', url: 'https://example.org' },
    },
    projects: { other: { mcpServers: { notGlobal: { command: 'never' } } } },
  }))
  const before = await list()
  assert.doesNotMatch(JSON.stringify(before), /private-|notGlobal|forbidden/)
  assert.deepEqual(await mcpConfigForSession(paths), {})
  for (const name of ['linksense_computer', 'off', 'unsafe', 'obsolete']) {
    const server = before.mcpServers.find(s => s.name === name)
    assert.notEqual(server?.state, 'available')
    if (server) await assert.rejects(library.setLinked(server.id, true))
  }
  const item = before.mcpServers.find(s => s.name === 'local_example' && s.sources.includes('codex'))!
  await library.setLinked(item.id, true)
  const after = await list()
  const conflict = after.mcpServers.find(s => s.name === 'local_example' && s.sources.includes('claude'))!
  assert.equal(conflict.state, 'conflict')
  await assert.rejects(library.setLinked(conflict.id, true))
  const remote = after.mcpServers.find(s => s.name === 'remote')!
  await library.setLinked(remote.id, true)
  const resolved = await mcpConfigForSession(paths)
  assert.equal(object(resolved['mcp_servers.remote'].http_headers).Authorization, 'private-header')
  assert.deepEqual(resolved['mcp_servers.local_example'].args, ['private-argument'])
  assert.equal(resolved['mcp_servers.local_example'].default_tools_approval_mode, 'prompt')
  const stored = await readFile(path.join(paths.dataDir, 'mcp-links.json'), 'utf8')
  assert.doesNotMatch(stored, /private-|service|example.org/)
  await list()
  await library.setEnabled(item.id, false)
  const paused = await mcpConfigForSession(paths)
  assert.ok(!('mcp_servers.local_example' in paused))
  assert.ok('mcp_servers.remote' in paused)
  assert.equal((await list()).mcpServers.find(s => s.id === item.id)?.enabled, false)
  await library.setEnabled(item.id, true)
  assert.ok('mcp_servers.local_example' in await mcpConfigForSession(paths))
  await writeFile(config, original.replace('service', 'changed'))
  assert.equal((await list()).mcpServers.find(s => s.id === item.id)?.state, 'changed')
  assert.ok(!('mcp_servers.local_example' in await mcpConfigForSession(paths)))
  await library.setLinked(item.id, true)
  assert.equal((await list()).mcpServers.find(s => s.id === item.id)?.state, 'linked')
  assert.equal(object((await mcpConfigForSession(paths))['mcp_servers.local_example']).command, 'changed')
  await library.setLinked(item.id, false)
  await unlink(path.join(home, '.claude.json'))
  assert.deepEqual(await mcpConfigForSession(paths), {})
  assert.equal((await list()).mcpServers.find(s => s.id === remote.id)?.state, 'missing')
  await library.setLinked(remote.id, false)
  assert.equal(await readFile(config, 'utf8'), original.replace('service', 'changed'))
})

test('invalid sources do not leak data or block other sources, and edits during review cancel the import', async t => {
  const { paths, home, config, library, list } = await fixture(t)
  await writeFile(config, '[malformed-private-setting')
  const file = path.join(home, '.mcp.json')
  await writeFile(file, JSON.stringify({ mcpServers: { global_sample: { command: 'example' } } }))
  const data = await list()
  assert.equal(data.incomplete, true)
  assert.doesNotMatch(JSON.stringify(data), /malformed-private/)
  const candidate = data.mcpServers.find(server => server.name === 'global_sample')!
  assert.deepEqual(candidate.sources, ['global'])
  await writeFile(file, JSON.stringify({ mcpServers: { global_sample: { command: 'different' } } }))
  await assert.rejects(library.setLinked(candidate.id, true))
  assert.deepEqual(await mcpConfigForSession(paths), {})
})

test('each local agent uses its own native skills and MCP sources by default', async t => {
  const { paths, home, skill } = await fixture(t)
  const global = await skill(path.join(home, '.agents'), 'shared-global')
  const claudeSkill = await skill(paths.claude, 'claude-native')
  const codexSkill = await skill(paths.codex, 'codex-native')
  await writeFile(path.join(home, '.mcp.json'), JSON.stringify({
    mcpServers: { global_server: { command: 'global-command' } },
  }))
  await writeFile(path.join(home, '.claude.json'), JSON.stringify({
    mcpServers: { claude_server: { command: 'claude-command' } },
  }))
  await writeFile(path.join(paths.codex, 'config.toml'), '[mcp_servers.codex_server]\ncommand="codex-command"\n')

  assert.deepEqual((await agentSkillFolders(paths, 'claude')).sort(), [claudeSkill, global].sort())
  assert.deepEqual((await agentSkillFolders(paths, 'codex')).sort(), [codexSkill, global].sort())

  const claudeMcp = await mcpConfigForSession(paths, 'claude')
  assert.ok('mcp_servers.claude_server' in claudeMcp)
  assert.ok('mcp_servers.global_server' in claudeMcp)
  assert.ok(!('mcp_servers.codex_server' in claudeMcp))
  const codexMcp = await mcpConfigForSession(paths, 'codex')
  assert.ok('mcp_servers.codex_server' in codexMcp)
  assert.ok('mcp_servers.global_server' in codexMcp)
  assert.ok(!('mcp_servers.claude_server' in codexMcp))
  assert.deepEqual(await mcpConfigForSession(paths), {})

  assert.deepEqual(
    (await listWorkspaceSkillCommands(paths, 'claude', null)).map(command => command.name).sort(),
    ['$claude-native', '$shared-global'],
  )
  assert.deepEqual(
    (await listWorkspaceSkillCommands(paths, 'codex', null)).map(command => command.name).sort(),
    ['$codex-native', '$shared-global'],
  )

  await writeFile(path.join(codexHomePath(paths.dataDir), 'config.toml'),
    '[[skills.config]]\npath = ' + JSON.stringify(path.join(claudeSkill, 'SKILL.md')) + '\nenabled = false\n')
  assert.deepEqual((await agentSkillFolders(paths, 'claude')).sort(), [global].sort())
})

test('native Claude MCP is available to a Claude session without import', async t => {
  const { paths, home, privateHome } = await fixture(t)
  const fixtureServer = path.join(import.meta.dirname, 'localMcpFixture.mjs')
  const marker = path.join(privateHome, 'claude-mcp-started')
  await writeFile(path.join(home, '.claude.json'), JSON.stringify({
    mcpServers: {
      claude_native: { command: process.execPath, args: [fixtureServer], env: { FIXTURE_READY: marker } },
    },
  }))
  const params = { cwd: privateHome }
  const mcp = await openSessionMcp({
    sources: await sessionMcpSources({
      linked: () => mcpConfigForSession(paths, 'claude'), params, restrict: false,
    }),
    params, sessionId: 'claude-native-mcp', signal: AbortSignal.timeout(5_000), approve: async () => false,
  })
  try {
    assert.deepEqual(Object.keys(mcp.tools), ['mcp__claude_native__hello'])
    assert.equal(await readFile(marker, 'utf8'), 'ready')
  } finally {
    await mcp.close()
  }
})

test('native Codex connects to an imported stdio MCP only when opening a local thread', async t => {
  const { privateHome, env, paths, config, list, library } = await fixture(t)
  const script = path.join(import.meta.dirname, 'localMcpFixture.mjs')
  await writeFile(config, '[mcp_servers.sample]\ncommand=' + JSON.stringify(process.execPath) + '\nargs=[' + JSON.stringify(script) + ']\n')
  const item = (await list()).mcpServers.find(s => s.name === 'sample')!
  await library.setLinked(item.id, true)
  const rpc = new JsonRpcProcess(process.execPath, ['node_modules/@openai/codex/bin/codex.js', 'app-server'], () => {}, () => {}, env)
  t.after(() => rpc.close())
  await rpc.request('initialize', { clientInfo: { name: 'linksense', version: '1' }, capabilities: { experimentalApi: true } })
  rpc.send({ method: 'initialized' })
  const { thread } = await rpc.request('thread/start', { cwd: privateHome, config: await mcpConfigForSession(paths) })
  const result = await rpc.request('mcpServerStatus/list', { threadId: object(thread).id })
  const sample = array(result.data).find(server => server.name === 'sample')
  assert.equal(sample?.runtimeStatus, 'connected')
  assert.deepEqual(Object.keys(object(sample?.tools)), ['hello'])
})
