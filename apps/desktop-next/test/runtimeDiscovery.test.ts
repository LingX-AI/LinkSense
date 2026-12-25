import assert from 'node:assert/strict'
import childProcess, { type ExecFileOptions } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { discoverRuntime, windowsClaudeBinary, windowsGitBash } from '../src/main/runtime-discovery.ts'
import { localRuntimeVersions } from '../src/shared/local-agents.ts'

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
    assert.ok(options.timeout && options.timeout <= 10_000)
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
  for (const agent of ['codex', 'claude'] as const) {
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
  const managedPath = await install(path.join(home, 'private', binary('claude')), '2.1.353')
  const alias = path.join(home, 'earlier')
  await symlink(path.dirname(managedPath), alias, windows ? 'junction' : 'dir')
  const cli = await install(path.join(home, 'bin', binary('claude')), '2.1.354')
  env.PATH = [alias, path.dirname(cli)].join(path.delimiter)
  assert.deepEqual(await discoverRuntime('claude', { home, probeHome: path.join(home, 'probe'), env, managedPaths: [managedPath] }), {
    source: 'system', path: cli, version: '2.1.354',
  })
  assert.deepEqual(probes, [cli])
  env.PATH = [path.dirname(managedPath), path.dirname(cli)].join(path.delimiter)
  assert.equal((await discoverRuntime('claude', { home, probeHome: path.join(home, 'probe'), env, managedPaths: [managedPath] })).path, cli)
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
  for (const version of ['2.1.256', '2.1.257', '2.1.352', '3.0.0']) {
    await install(cli, version + ' (Claude Code)')
    assert.deepEqual(await lookup(), { source: 'incompatible', path: null, version })
  }
  await install(cli, 'diagnostic line mentioning 2.1.353')
  assert.deepEqual(await lookup(), { source: 'incompatible', path: null, version: null })
  await install(cli, '2.1.353 (Claude Code)\n')
  assert.deepEqual(await lookup(), { source: 'system', path: cli, version: '2.1.353' })
})

test('a managed Claude runtime below the Adapter target is rejected so the current release is installed', async t => {
  const { home, env, install } = await fixture(t)
  env.LINKSENSE_CLAUDE_BIN = path.join(home, 'not-installed')
  const current = path.join(home, 'runtime', 'claude', localRuntimeVersions.claude, binary('claude'))
  const previous = await install(path.join(home, 'runtime', 'claude', '2.1.257', binary('claude')), '2.1.257')
  const lookup = () => discoverRuntime('claude', { home, probeHome: path.join(home, 'probe'), env, managedPaths: [current, previous] })
  assert.deepEqual(await lookup(), { source: 'incompatible', path: null, version: '2.1.257' },
    'An old cached Claude runtime must not be treated as usable')
  await install(current, localRuntimeVersions.claude)
  assert.deepEqual(await lookup(), { source: 'managed', path: current, version: localRuntimeVersions.claude })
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

test('Windows Claude Code npm shims resolve only the native executable, rejecting the postinstall text stub', async t => {
  const { home, env, install, probes } = await fixture(t)
  const shim = await install(path.join(home, 'claude.cmd'), 'do not execute')
  const root = path.join(home, 'node_modules', '@anthropic-ai', 'claude-code')
  const cli = path.join(root, 'bin', 'claude.exe')
  await install(cli, 'do not execute', Buffer.from('#!/bin/sh'))
  await writeFile(path.join(root, 'package.json'), JSON.stringify({
    name: '@anthropic-ai/claude-code', bin: { claude: 'bin/claude.exe' }, version: '2.1.353',
  }))
  assert.equal(await windowsClaudeBinary(shim), null)
  await install(cli, '2.1.353 (Claude Code)', Buffer.from('4d5a0000', 'hex'))
  assert.equal(await windowsClaudeBinary(shim), cli)
  assert.deepEqual(probes, [])
  if (windows) {
    env.PATH = home
    assert.deepEqual(await discoverRuntime('claude', { home, probeHome: path.join(home, 'probe'), env, managedPaths: [] }), {
      source: 'system', path: cli, version: '2.1.353',
    })
    assert.deepEqual(probes, [cli])
  }
  await writeFile(path.join(root, 'package.json'), JSON.stringify({
    name: '@anthropic-ai/claude-code', bin: { claude: '../unexpected.cmd' }, version: '2.1.353',
  }))
  assert.equal(await windowsClaudeBinary(shim), null)
})

test('Windows Harness uses a native Git Bash and never resolves bash from the workspace or WSL', async t => {
  const { env, home, install } = await fixture(t)
  const pe = Buffer.from('4d5a0000', 'hex')
  await install(path.join(home, 'bin', 'bash.exe'), '', pe)
  env.ProgramFiles = home
  env.LINKSENSE_HARNESS_BASH_BIN = './bin/bash.exe'
  await install(path.join(home, 'Git', 'bin', 'bash.exe'), '', Buffer.from('fake'))
  assert.equal(await windowsGitBash(env), null)
  env.LOCALAPPDATA = home
  const userGit = await install(path.join(home, 'Programs', 'Git', 'bin', 'bash.exe'), '', pe)
  assert.equal(await windowsGitBash(env), userGit)
})
