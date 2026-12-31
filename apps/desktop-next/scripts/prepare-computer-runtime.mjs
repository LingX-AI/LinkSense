import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const defaultTarget = join(root, 'resources', 'computer')

const runtimeUrl =
  'https://github.com/vercel-labs/agent-desktop/releases/download/v1.4.0/agent-desktop-v1.4.0'

const artifacts = {
  'darwin-arm64': {
    url: `${runtimeUrl}-aarch64-apple-darwin.tar.gz`,
    sha256: '39f611c44c6e1b3619356bc081f535030b3e096df7e8a39994eb9667417a6fb2',
  },
  'darwin-x64': {
    url: `${runtimeUrl}-x86_64-apple-darwin.tar.gz`,
    sha256: '4ebddfbb7f0bb46d6ae08a46f30a02a14943cef0a6bbdefcc5aa9508018c59f6',
  },
  'win32-x64': {
    url: `${runtimeUrl}-x86_64-pc-windows-msvc.tar.gz`,
    sha256: 'd06458d3780ff3e39816940d863e3e81cb3b5150ce35d9da482b36f0f832dcad',
  },
}

export function computerRuntimeArtifact(platform, arch) {
  return artifacts[`${platform}-${arch}`]
}

export function computerRuntimeExecutables(platform) {
  return platform === 'win32' ? ['agent-desktop.exe'] : ['agent-desktop', 'agent-desktop-macos-helper']
}

function fileDigest(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function runtimeStampPath(target, platform, arch) {
  return join(target, 'bin', `.agent-desktop-${platform}-${arch}.json`)
}

function runtimeReady(target, artifact, platform, arch) {
  try {
    const stamp = JSON.parse(readFileSync(runtimeStampPath(target, platform, arch), 'utf8'))
    if (
      stamp.version !== '1.4.0' ||
      stamp.platform !== platform ||
      stamp.arch !== arch ||
      stamp.archiveSha256 !== artifact.sha256
    ) return false
    return computerRuntimeExecutables(platform).every(name => {
      const path = join(target, 'bin', name)
      return existsSync(path) && fileDigest(path) === stamp.files?.[name]
    })
  } catch {
    return false
  }
}

async function ensureAttribution(target, artifact) {
  const licensePath = join(target, 'LICENSE')
  const noticePath = join(target, 'NOTICE.txt')
  if (existsSync(licensePath) && existsSync(noticePath)) return

  mkdirSync(target, { recursive: true })
  if (!existsSync(licensePath)) {
    const license = await fetch(
      'https://raw.githubusercontent.com/vercel-labs/agent-desktop/v1.4.0/LICENSE',
      { redirect: 'follow', signal: AbortSignal.timeout(30_000) },
    )
    if (!license.ok) throw new Error(`License download failed: HTTP ${license.status}`)
    writeFileSync(licensePath, await license.text())
  }
  if (!existsSync(noticePath)) {
    writeFileSync(
      noticePath,
      [
        'agent-desktop 1.4.0',
        'Copyright Vercel Labs and contributors',
        'Licensed under the Apache License, Version 2.0.',
        `Source: ${artifact?.url ?? runtimeUrl}`,
        ...(artifact?.sha256 ? [`SHA-256: ${artifact.sha256}`] : []),
      ].join('\n') + '\n',
    )
  }
}

export async function prepareComputerRuntime({
  platform = process.platform,
  arch = process.arch,
  target = defaultTarget,
} = {}) {
  if (platform !== 'darwin' && platform !== 'win32') {
    console.log('[computer] agent-desktop runtime is prepared on macOS and Windows x64')
    return
  }

  const artifact = computerRuntimeArtifact(platform, arch)
  if (!artifact) throw new Error(`Unsupported desktop target: ${platform}-${arch}`)

  if (runtimeReady(target, artifact, platform, arch)) {
    await ensureAttribution(target, artifact)
    console.log(`[computer] agent-desktop 1.4.0 is ready for ${platform}-${arch}`)
    return
  }

  mkdirSync(join(target, 'bin'), { recursive: true })
  const work = mkdtempSync(join(tmpdir(), 'linksense-computer-runtime-'))
  try {
    console.log(`[computer] downloading agent-desktop 1.4.0 for ${platform}-${arch}`)
    const response = await fetch(artifact.url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) })
    if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`)
    const bytes = Buffer.from(await response.arrayBuffer())
    const digest = createHash('sha256').update(bytes).digest('hex')
    if (digest !== artifact.sha256) {
      throw new Error(`agent-desktop checksum mismatch: ${digest}`)
    }
    const archive = join(work, 'agent-desktop.tar.gz')
    writeFileSync(archive, bytes)
    execFileSync('tar', ['-xzf', archive, '-C', work], { stdio: 'inherit' })
    const files = {}
    for (const name of computerRuntimeExecutables(platform)) {
      const source = join(work, name)
      if (!existsSync(source)) throw new Error(`Runtime archive is missing ${name}`)
      const destination = join(target, 'bin', name)
      copyFileSync(source, destination)
      if (platform !== 'win32') chmodSync(destination, 0o755)
      files[name] = fileDigest(destination)
    }
    await ensureAttribution(target, artifact)
    writeFileSync(runtimeStampPath(target, platform, arch), JSON.stringify({
      version: '1.4.0',
      platform,
      arch,
      archiveSha256: artifact.sha256,
      files,
    }, null, 2) + '\n')
    console.log(`[computer] agent-desktop 1.4.0 prepared for ${platform}-${arch}`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const [platform = process.platform, arch = process.arch] = process.argv.slice(2)
  await prepareComputerRuntime({ platform, arch })
}
