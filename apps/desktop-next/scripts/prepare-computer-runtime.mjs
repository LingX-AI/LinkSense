import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const target = join(root, 'resources', 'computer')
const binary = join(target, 'bin', 'agent-desktop')

const runtimeUrl =
  'https://github.com/vercel-labs/agent-desktop/releases/download/v1.4.0/agent-desktop-v1.4.0'

const artifacts = {
  arm64: {
    url: `${runtimeUrl}-aarch64-apple-darwin.tar.gz`,
    sha256: '39f611c44c6e1b3619356bc081f535030b3e096df7e8a39994eb9667417a6fb2',
  },
  x64: {
    url: `${runtimeUrl}-x86_64-apple-darwin.tar.gz`,
    sha256: '4ebddfbb7f0bb46d6ae08a46f30a02a14943cef0a6bbdefcc5aa9508018c59f6',
  },
}

async function ensureAttribution(artifact) {
  const licensePath = join(target, 'LICENSE')
  const noticePath = join(target, 'NOTICE.txt')
  if (existsSync(licensePath) && existsSync(noticePath)) return

  mkdirSync(target, { recursive: true })
  if (!existsSync(licensePath)) {
    const license = await fetch(
      'https://raw.githubusercontent.com/vercel-labs/agent-desktop/v1.4.0/LICENSE',
      { redirect: 'follow' },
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

if (process.platform !== 'darwin') {
  console.log('[computer] agent-desktop runtime is currently prepared for macOS only')
  process.exit(0)
}

if (existsSync(binary)) {
  try {
    const version = execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim()
    if (version === 'agent-desktop 1.4.0') {
      await ensureAttribution(artifacts[process.arch])
      console.log('[computer] agent-desktop 1.4.0 is ready')
      process.exit(0)
    }
  } catch {
    // Replace an incomplete or non-executable runtime below.
  }
}

const artifact = artifacts[process.arch]
if (!artifact) {
  throw new Error(`Unsupported macOS architecture: ${process.arch}`)
}

mkdirSync(join(target, 'bin'), { recursive: true })
const work = mkdtempSync(join(tmpdir(), 'linksense-computer-runtime-'))
try {
  console.log(`[computer] downloading agent-desktop 1.4.0 for ${process.arch}`)
  const response = await fetch(artifact.url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (digest !== artifact.sha256) {
    throw new Error(`agent-desktop checksum mismatch: ${digest}`)
  }
  const archive = join(work, 'agent-desktop.tar.gz')
  writeFileSync(archive, bytes)
  execFileSync('tar', ['-xzf', archive, '-C', work], { stdio: 'inherit' })
  for (const name of ['agent-desktop', 'agent-desktop-macos-helper']) {
    const source = join(work, name)
    if (!existsSync(source)) throw new Error(`Runtime archive is missing ${name}`)
    const destination = join(target, 'bin', name)
    copyFileSync(source, destination)
    chmodSync(destination, 0o755)
  }
  await ensureAttribution(artifact)
  console.log('[computer] agent-desktop 1.4.0 prepared')
} finally {
  rmSync(work, { recursive: true, force: true })
}
