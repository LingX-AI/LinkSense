import childProcess from 'node:child_process'
import { constants } from 'node:fs'
import { access, open, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { compareAgentRuntimeVersions } from '@linksense/shared'
import { z } from 'zod'
import type { AgentId } from '../shared/local-agents.ts'
import { readLocalConfig } from './local-config.ts'

interface DiscoveryOptions {
  home: string
  probeHome: string
  env: NodeJS.ProcessEnv
  managedPaths: readonly string[]
}

export type RuntimeDiscovery =
  | { source: 'system' | 'managed'; path: string; version: string }
  | { source: 'missing' | 'incompatible'; path: null; version: string | null }

const windows = process.platform === 'win32'
const missing: RuntimeDiscovery = { source: 'missing', path: null, version: null }

// Keep the tested compatibility floor independent of the managed download target.
const minimumRuntimeVersions = {
  codex: '0.172.0', pi: '1.10.0', dsh: '0.2.2-rc.5', claude: '2.1.257',
} as const satisfies Record<AgentId, string>

function absolute(value: string): boolean {
  return (windows ? /^[a-z]:[\\/]/iu.test(value) : path.isAbsolute(value)) && !value.includes('\0')
}

function searchPath(env: NodeJS.ProcessEnv): string[] {
  // A login shell may contain empty entries and project-relative tools.
  return (env.PATH ?? env.Path ?? '').split(path.delimiter)
    .map(dir => dir.replace(/^"(.+)"$/u, '$1'))
    .filter(dir => absolute(dir) && path.relative(process.cwd(), dir) !== '' &&
      !dir.endsWith(path.join('node_modules', '.bin')))
}

function candidates(agent: AgentId, { home, env }: DiscoveryOptions): string[] {
  const explicit = env[`LINKSENSE_${agent.toUpperCase()}_BIN`]
  if (explicit !== undefined) return absolute(explicit) ? [explicit] : []
  const dirs = new Set(searchPath(env))
  for (const name of ['.local', '.npm-global', '.bun']) dirs.add(path.join(home, name, 'bin'))
  if (agent === 'pi') dirs.add(path.join(home, '.pi', 'agent', 'bin'))
  if (agent === 'claude') dirs.add(path.join(home, '.claude', 'local'))
  if (agent === 'codex') {
    dirs.add(path.join(home, '.codex', 'packages', 'standalone', 'current', 'bin'))
    if (process.platform === 'darwin') {
      dirs.add(path.join(home, 'Library', 'Application Support', 'fnm', 'aliases', 'default', 'bin'))
      dirs.add('/Applications/Codex.app/Contents/Resources')
      dirs.add(path.join(home, 'Applications', 'Codex.app', 'Contents', 'Resources'))
    }
    if (windows && env.LOCALAPPDATA) dirs.add(path.join(env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin'))
  }
  if (windows) {
    if (env.APPDATA) dirs.add(path.join(env.APPDATA, 'npm'))
  } else {
    dirs.add('/opt/homebrew/bin')
    dirs.add('/usr/local/bin')
  }
  const names = windows ? [agent + '.exe', agent + '.cmd'] : [agent]
  return [...dirs].filter(absolute).flatMap(dir => names.map(name => path.join(dir, name)))
}

async function executable(file: string): Promise<string | null> {
  if (!absolute(file)) return null
  try {
    const resolved = await realpath(file)
    if (!(await stat(resolved)).isFile()) return null
    if (windows && !/\.(?:cmd|exe)$/iu.test(resolved)) return null
    await access(resolved, constants.X_OK)
    return resolved
  } catch { return null }
}

async function nativeBinary(file: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  const handle = await open(file, 'r')
  try {
    const header = Buffer.alloc(4)
    if ((await handle.read(header)).bytesRead !== 4) return false
    if (platform === 'win32') return header.readUInt16BE() === 0x4d5a
    if (platform === 'darwin') return [0xcffaedfe, 0xcafebabe, 0xcafebabf].includes(header.readUInt32BE())
    return header.readUInt32BE() === 0x7f454c46
  } finally { await handle.close() }
}

// The inventory process has neither Node nor a user shell. Follow the same
// platform-package layout as @openai/codex/bin/codex.js, without running a shim.
async function nativeCodex(file: string): Promise<string | null> {
  if (await nativeBinary(file)) return file
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  const os = windows ? 'pc-windows-msvc' : process.platform === 'darwin' ? 'apple-darwin' : 'unknown-linux-musl'
  const binary = path.join('vendor', arch + '-' + os, 'bin', windows ? 'codex.exe' : 'codex')
  const dir = path.dirname(file)
  const root = path.basename(file) === 'codex.js' ? path.dirname(dir)
    : path.join(windows ? dir : path.join(dir, '..', 'lib'), 'node_modules', '@openai', 'codex')
  const platform = 'codex-' + process.platform + '-' + process.arch
  for (const pkg of [path.join(root, 'node_modules', '@openai', platform), path.join(root, '..', platform), root]) {
    const candidate = await executable(path.join(pkg, binary))
    if (candidate && await nativeBinary(candidate)) return candidate
  }
  return null
}

const versionText = z.string().trim().max(80).regex(/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?(?:\+[a-z0-9.-]+)?$/iu)

// Claude Code's npm postinstall replaces a text stub with a native binary.
// Probe that binary for its actual version, never run claude.cmd.
export async function windowsClaudeBinary(file: string): Promise<string | null> {
  const name = '@anthropic-ai/claude-code'
  const root = path.join(path.dirname(file), 'node_modules', name)
  const raw = await readLocalConfig(path.join(root, 'package.json'))
  const manifest = z.object({ name: z.literal(name), bin: z.object({ claude: z.literal('bin/claude.exe') }) })
  if (!raw || !manifest.safeParse(JSON.parse(raw)).success) return null
  const cli = await executable(path.join(root, 'bin', 'claude.exe'))
  return cli && await nativeBinary(cli, 'win32') ? cli : null
}

// DeepSeek Harness installs resources/runtime/cli/bin/dsh.cmd. Electron's
// regular fs APIs can inspect its app.asar directly. The desktop host imports
// the CLI entry point and the publisher binds both packages to one release.
async function dshDesktopVersion(resources: string): Promise<string | null> {
  const exe = await executable(path.join(resources, '..', 'DeepSeek Harness.exe'))
  if (!exe || !await nativeBinary(exe, 'win32')) return null
  async function readVersion(name: string, entry: string): Promise<string | null> {
    const root = path.join(resources, 'app.asar', 'dsh', 'node_modules', name)
    const raw = await readLocalConfig(path.join(root, 'package.json'))
    if (!raw || !(await stat(path.join(root, 'lib', entry)).catch(() => null))?.isFile()) return null
    const manifest = z.object({ name: z.literal(name), version: versionText }).safeParse(JSON.parse(raw))
    return manifest.success ? manifest.data.version : null
  }
  const host = await readVersion('@deepseek-ai/dsh-desktop-host', 'cli.js')
  return host && host === await readVersion('@deepseek-ai/dsh', 'bin.js') ? host : null
}

// Windows npm shims require a command interpreter. Probe their installed
// package metadata instead, including the current release of Pi's own launcher.
export async function windowsShimVersion(agent: AgentId, file: string): Promise<string | null> {
  if (agent !== 'pi' && agent !== 'dsh') return null
  const name = agent === 'pi' ? '@earendil-works/pi-coding-agent' : '@deepseek-ai/dsh'
  const dir = path.dirname(file)
  if (agent === 'dsh' && file.toLowerCase().endsWith(path.join(path.sep, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'))) {
    return dshDesktopVersion(path.join(dir, '..', '..', '..'))
  }
  const roots = [dir]
  if (agent === 'pi') {
    const install = path.join(dir, '..', 'install')
    const current = await readLocalConfig(path.join(install, 'current-version'))
    const release = versionText.safeParse(current)
    if (release.success) roots.unshift(path.join(install, 'releases', release.data))
  }
  for (const root of roots) {
    const folder = path.join(root, 'node_modules', name)
    const raw = await readLocalConfig(path.join(folder, 'package.json'))
    if (!raw) continue
    const manifest = z.object({
      name: z.literal(name), version: versionText,
      bin: z.union([z.string(), z.record(z.string(), z.string())]),
    }).parse(JSON.parse(raw))
    const entry = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin[agent]
    if (entry && !absolute(entry) && !entry.split(/[\\/]/u).includes('..') &&
        (await stat(path.join(folder, entry))).isFile()) return manifest.version
  }
  return null
}

function probe(agent: AgentId, file: string, env: NodeJS.ProcessEnv, timeout: number): Promise<string | null> {
  if (windows && /\.cmd$/iu.test(file)) return windowsShimVersion(agent, file)
  return new Promise(resolve => {
    childProcess.execFile(file, ['--version'], {
      env, cwd: path.dirname(file), timeout, maxBuffer: 8192, windowsHide: true, killSignal: 'SIGKILL',
    }, (error, stdout) => {
      if (error) return resolve(null)
      const output = stdout.trim()
      const text = agent === 'codex' ? output.replace(/^codex-cli /u, '')
        : agent === 'claude' ? output.replace(/ \(Claude Code\)$/u, '') : output
      const version = versionText.safeParse(text)
      resolve(version.success ? version.data : null)
    })
  })
}

export async function discoverRuntime(agent: AgentId, options: DiscoveryOptions): Promise<RuntimeDiscovery> {
  const { probeHome, env, managedPaths } = options
  const managed = await Promise.all(managedPaths.map(executable))
  const safeEnv: NodeJS.ProcessEnv = { HOME: probeHome, USERPROFILE: probeHome, PATH: searchPath(env).join(path.delimiter), NO_COLOR: '1' }
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA']) {
    if (env[key]) safeEnv[key] = env[key]
  }
  const seen = new Set<string>()
  const deadline = performance.now() + 3000
  let result = missing
  const installs = candidates(agent, options)
  for (const [index, candidate] of [...installs, ...managedPaths].entries()) {
    const isManaged = index >= installs.length
    try {
      const resolved = await executable(candidate)
      if (!resolved) continue
      // A managed release has a fixed executable location under a canonical
      // data directory. Reject swapped links and scripts before probing it.
      if (isManaged && (resolved !== managed[index - installs.length] || path.relative(candidate, resolved) !== '' ||
          !await nativeBinary(resolved))) continue
      let file: string | null = resolved
      if (!isManaged && agent === 'codex') file = await nativeCodex(resolved)
      if (!isManaged && windows && agent === 'claude' && /\.cmd$/iu.test(resolved)) {
        file = await windowsClaudeBinary(resolved)
      }
      if (!file || seen.has(file) || (!isManaged && (managed.includes(file) || path.dirname(file) === process.cwd()))) continue
      seen.add(file)
      const timeout = isManaged ? 2000 : Math.ceil(deadline - performance.now())
      if (timeout < 1) continue
      const version = await probe(agent, file, safeEnv, Math.min(timeout, 2000))
      const minimum = minimumRuntimeVersions[agent]
      if (version && version.split('.')[0] === minimum.split('.')[0] &&
          compareAgentRuntimeVersions(version, minimum) >= 0) {
        return { source: isManaged ? 'managed' : 'system', path: file, version }
      }
      if (!result.version) result = { source: 'incompatible', path: null, version }
    } catch {
      if (!result.version) result = { source: 'incompatible', path: null, version: null }
    }
  }
  return result
}
