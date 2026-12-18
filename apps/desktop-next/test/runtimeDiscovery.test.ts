import assert from 'node:assert/strict'
import childProcess, { type ExecFileOptions } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { discoverRuntime, windowsClaudeBinary, windowsShimVersion } from '../src/main/runtime-discovery.ts'
import { localAgentIdSchema, localRuntimeVersions } from '../src/shared/local-agents.ts'

const windows = process.platform === 'win32'
const binary = (name: string) => windows ? name + '.exe' : name
const nativeHeader = Buffer.from(windows ? '4d5a0000' : process.platform === 'darwin' ? 'cffaedfe' : '7f454c46', 'hex')

async function fixture(t: TestContext) {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 'linksense-discover-')))
  t.after(() => rm(home, { force: true, recursive: true }))
  const env: NodeJS.ProcessEnv = { PATH: path.join(home, 'bin'), NODE_OPTIONS: '--inspect' }
  const versions = new Map<string, string>()
  const probes: string[] = []
  t.mock.method(childProcess, 'execFile', (
    file: string, args: string[], options: ExecFileOptions, done: (err: Error | null, result: string) => void,
  ) => {
    probes.push(file)
    assert.deepEqual(args, ['--version'])
    assert.ok(options.timeout && options.timeout <= 3000)
    assert.ok(options.maxBuffer && options.maxBuffer <= 16_384)
    assert.equal(options.env?.NODE_OPTIONS, undefined)
    assert.equal(options.env?.HOME, path.join(home, 'probe'))
    assert.equal(options.env?.USERPROFILE, path.join(home, 'probe'))
    assert.ok(!options.shell)
    const text = versions.get(file)
    done(text ? null : new Error('cannot launch'), text ?? '')
  })
  async function install(file: string, version: string, header = nativeHeader) {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, header, { mode: 0o755 })
    versions.set(file, version)
    return file
  }
  return { home, env, probes, install }
}

test('every Adapter target version satisfies the local CLI compatibility policy', async t => {
  const { home, env, install } = await fixture(t)
  for (const agent of localAgentIdSchema.options) {
    const version = localRuntimeVersions[agent]
    const text = agent === 'codex' ? 'codex-cli ' + version : agent === 'claude' ? version + ' (Claude Code)' : version
    const cli = await install(path.join(home, 'bin', binary(agent)), text)
    env[`LINKSENSE_${agent.toUpperCase()}_BIN`] = cli
    assert.deepEqual(await discoverRuntime(agent, { home, probeHome: path.join(home, 'probe'), env, managedPaths: [] }), {
      source: 'system', path: cli, version,
    })
  }
})

test('a compatible CLI takes precedence even when a private symlink is first on PATH', async t => {
  const { home, env, probes, install } = await fixture(t)
  const managedPath = await install(path.join(home, 'private', binary('pi')), '1.10.0')
  const alias = path.join(home, 'earlier')
  await symlink(path.dirname(managedPath), alias, windows ? 'junction' : 'dir')
  const cli = await install(path.join(home, 'bin', binary('pi')), '1.11.3')
  env.PATH = [alias, path.dirname(cli)].join(path.delimiter)
  assert.deepEqual(await discoverRuntime('pi', { home, probeHome: path.join(home, 'probe'), env, managedPaths: [managedPath] }), {
    source: 'system', path: cli, version: '1.11.3',
  })
  assert.deepEqual(probes, [cli])
  env.PATH = [path.dirname(managedPath), path.dirname(cli)].join(path.delimiter)
  assert.equal((await discoverRuntime('pi', { home, probeHome: path.join(home, 'probe'), env, managedPaths: [managedPath] })).path, cli)
  assert.deepEqual(probes, [cli, cli])
})

test('Codex npm shims resolve to their native executable and never run a Node script', async t => {
  const { home, env, probes, install } = await fixture(t)
  const dir = path.join(home, 'node_modules', '@openai', 'codex')
  const shim = await install(path.join(dir, 'bin', 'codex.js'), 'codex-cli 0.177.4', Buffer.from('#!/usr/bin/env node'))
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  const target = windows ? 'pc-windows-msvc' : process.platform === 'darwin' ? 'apple-darwin' : 'unknown-linux-musl'
  const cli = await install(path.join(dir, 'node_modules', '@openai', `codex-${process.platform}-${process.arch}`,
    'vendor', arch + '-' + target, 'bin', binary('codex')), 'codex-cli 0.172.0')
  env.LINKSENSE_CODEX_BIN = windows
    ? await install(path.join(home, 'codex.cmd'), 'codex-cli 0.177.4', Buffer.from('@echo off')) : shim
  assert.deepEqual(await discoverRuntime('codex', { home, probeHome: path.join(home, 'probe'), env, managedPaths: [] }), {
    source: 'system', path: cli, version: '0.172.0',
  })
  assert.deepEqual(probes, [cli])
})

test('a compatible system Codex and previously managed Codex remain usable after the target changes', async t => {
  const { home, env, install } = await fixture(t)
  const current = path.join(home, 'codex-0.178.0', binary('codex'))
  const previous = await install(path.join(home, 'codex-0.177.4', binary('codex')), 'codex-cli 0.177.4')
  const cli = path.join(home, 'bin', binary('codex'))
  env.LINKSENSE_CODEX_BIN = cli
  const lookup = () => discoverRuntime('codex', { home, probeHome: path.join(home, 'probe'), env, managedPaths: [current, previous] })
  assert.deepEqual(await lookup(), { source: 'managed', path: previous, version: '0.177.4' })
  await install(current, 'codex-cli 0.178.0')
  assert.deepEqual(await lookup(), { source: 'managed', path: current, version: '0.178.0' })
  await install(cli, 'codex-cli 0.172.0')
  assert.deepEqual(await lookup(), { source: 'system', path: cli, version: '0.172.0' })
  await install(cli, 'codex-cli 0.171.0')
  assert.deepEqual(await lookup(), { source: 'managed', path: current, version: '0.178.0' })
})

test('old versions and unrecognized output do not expose a runnable path or raw text', async t => {
  const { home, env, install } = await fixture(t)
  const cli = path.join(home, 'bin', binary('claude'))
  env.LINKSENSE_CLAUDE_BIN = cli
  const lookup = () => discoverRuntime('claude', { home, probeHome: path.join(home, 'probe'), env, managedPaths: [] })
  for (const version of ['2.1.256', '3.0.0']) {
    await install(cli, version + ' (Claude Code)')
    assert.deepEqual(await lookup(), { source: 'incompatible', path: null, version })
  }
  await install(cli, 'diagnostic line mentioning 2.1.347')
  assert.deepEqual(await lookup(), { source: 'incompatible', path: null, version: null })
  await install(cli, '2.1.347 (Claude Code)\n')
  assert.deepEqual(await lookup(), { source: 'system', path: cli, version: '2.1.347' })
})

test('DSH release candidates compare numerically and an approved private install can replace an older CLI', async t => {
  const { home, env, install } = await fixture(t)
  const cli = await install(path.join(home, 'bin', binary('dsh')), '0.2.2-rc.4')
  env.LINKSENSE_DSH_BIN = cli
  const managedPath = await install(path.join(home, 'private', binary('dsh')), '0.2.2-rc.5')
  assert.deepEqual(await discoverRuntime('dsh', { home, probeHome: path.join(home, 'probe'), env, managedPaths: [managedPath] }), {
    source: 'managed', path: managedPath, version: '0.2.2-rc.5',
  })
  for (const version of ['0.2.2-rc.10', '0.3.0-rc.2']) {
    await install(cli, version)
    assert.deepEqual(await discoverRuntime('dsh', { home, probeHome: path.join(home, 'probe'), env, managedPaths: [managedPath] }), {
      source: 'system', path: cli, version,
    })
  }
})

test('a symlink replacing a managed runtime directory cannot redirect a version probe', async t => {
  const { home, env, install, probes } = await fixture(t)
  env.LINKSENSE_CODEX_BIN = path.join(home, 'not-installed')
  const other = await install(path.join(home, 'other', binary('codex')), 'codex-cli 0.177.4')
  const dir = path.join(home, 'runtime')
  await symlink(path.dirname(other), dir, windows ? 'junction' : 'dir')
  const managedPath = path.join(dir, binary('codex'))
  assert.equal((await discoverRuntime('codex', { home, probeHome: path.join(home, 'probe'), env, managedPaths: [managedPath] })).path, null)
  assert.deepEqual(probes, [])
})

test('relative and missing overrides, directories, and non-native Codex wrappers are never probed', async t => {
  const { home, env, install, probes } = await fixture(t)
  await install(path.join(home, 'bin', binary('codex')), 'codex-cli 0.177.4')
  const wrapper = await install(path.join(home, binary('codex')), 'codex-cli 0.177.4', Buffer.from('#!/bin/sh'))
  for (const override of ['codex', path.join(home, 'missing'), home, wrapper]) {
    env.LINKSENSE_CODEX_BIN = override
    assert.equal((await discoverRuntime('codex', { home, probeHome: path.join(home, 'probe'), env, managedPaths: [] })).path, null)
  }
  assert.deepEqual(probes, [])
})

test('Windows npm and managed Pi shims use their package version without running commands', async t => {
  const { home, install, probes } = await fixture(t)
  const shim = await install(path.join(home, 'bin', 'pi.cmd'), 'do not execute')
  const release = path.join(home, 'install', 'releases', '1.10.0')
  const metadata = async (root: string, name: string, version: string, bin: string) => {
    const dir = path.join(root, 'node_modules', name)
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'index.js'), '')
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name, version, bin }))
  }
  await metadata(path.dirname(shim), '@earendil-works/pi-coding-agent', '1.11.0', 'index.js')
  assert.equal(await windowsShimVersion('pi', shim), '1.11.0')
  await metadata(release, '@earendil-works/pi-coding-agent', '1.10.0', 'index.js')
  await writeFile(path.join(home, 'install', 'current-version'), '1.10.0\n')
  assert.equal(await windowsShimVersion('pi', shim), '1.10.0')
  const dsh = await install(path.join(home, 'bin', 'dsh.cmd'), 'do not execute')
  await metadata(path.dirname(dsh), '@deepseek-ai/dsh', '0.2.2-rc.5', '../outside.js')
  assert.equal(await windowsShimVersion('dsh', dsh), null)
  await metadata(path.dirname(dsh), '@deepseek-ai/dsh', '0.2.2-rc.5', 'index.js')
  assert.equal(await windowsShimVersion('dsh', dsh), '0.2.2-rc.5')
  assert.deepEqual(probes, [])
})

test('Windows DeepSeek Harness reads matching host and CLI manifests inside app.asar without executing dsh.cmd', async t => {
  const { home, env, install, probes } = await fixture(t)
  const resources = path.join(home, 'resources')
  const shim = await install(path.join(resources, 'runtime', 'cli', 'bin', 'dsh.cmd'), 'do not execute')
  const modules = path.join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai')
  const host = path.join(modules, 'dsh-desktop-host')
  const cli = path.join(modules, 'dsh')
  const version = '0.2.2-rc.10'
  const inspect = () => windowsShimVersion('dsh', shim)
  const exe = await install(path.join(home, 'DeepSeek Harness.exe'), 'do not execute', Buffer.from('4d5a0000', 'hex'))
  await install(path.join(host, 'lib', 'cli.js'), 'do not execute')
  await writeFile(path.join(host, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-desktop-host', version }))
  assert.equal(await inspect(), null)
  await install(path.join(cli, 'lib', 'bin.js'), 'do not execute')
  const manifest = path.join(cli, 'package.json')
  await writeFile(manifest, JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.2-rc.5' }))
  assert.equal(await inspect(), null)
  await writeFile(manifest, JSON.stringify({ name: 'other', version }))
  assert.equal(await inspect(), null)
  await writeFile(manifest, JSON.stringify({ name: '@deepseek-ai/dsh', version }))
  assert.equal(await inspect(), version)
  if (windows) {
    env.LINKSENSE_DSH_BIN = shim
    assert.deepEqual(await discoverRuntime('dsh', { home, probeHome: path.join(home, 'probe'), env, managedPaths: [] }), {
      source: 'system', path: shim, version,
    })
  }
  await rm(path.join(host, 'lib', 'cli.js'))
  assert.equal(await inspect(), null)
  await install(path.join(host, 'lib', 'cli.js'), 'do not execute')
  await rm(exe)
  assert.equal(await inspect(), null)
  assert.deepEqual(probes, [])
})

test('Windows Claude Code npm shims resolve only the native executable, rejecting the postinstall text stub', async t => {
  const { home, env, install, probes } = await fixture(t)
  const shim = await install(path.join(home, 'claude.cmd'), 'do not execute')
  const root = path.join(home, 'node_modules', '@anthropic-ai', 'claude-code')
  const cli = path.join(root, 'bin', 'claude.exe')
  await install(cli, 'do not execute', Buffer.from('#!/bin/sh'))
  await writeFile(path.join(root, 'package.json'), JSON.stringify({
    name: '@anthropic-ai/claude-code', bin: { claude: 'bin/claude.exe' }, version: '2.1.347',
  }))
  assert.equal(await windowsClaudeBinary(shim), null)
  await install(cli, '2.1.349 (Claude Code)', Buffer.from('4d5a0000', 'hex'))
  assert.equal(await windowsClaudeBinary(shim), cli)
  assert.deepEqual(probes, [])
  if (windows) {
    env.PATH = home
    assert.deepEqual(await discoverRuntime('claude', { home, probeHome: path.join(home, 'probe'), env, managedPaths: [] }), {
      source: 'system', path: cli, version: '2.1.349',
    })
    assert.deepEqual(probes, [cli])
  }
  await writeFile(path.join(root, 'package.json'), JSON.stringify({
    name: '@anthropic-ai/claude-code', bin: { claude: '../unexpected.cmd' }, version: '2.1.347',
  }))
  assert.equal(await windowsClaudeBinary(shim), null)
})
