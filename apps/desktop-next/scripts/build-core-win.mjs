import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

const root = join(import.meta.dirname, '..')
const target = 'x86_64-pc-windows-msvc'

export function windowsCoreCommand(hostPlatform = process.platform) {
  return hostPlatform === 'win32' ? ['build'] : ['xwin', 'build']
}

export function windowsCoreArtifacts(rootDirectory = root) {
  return {
    built: join(rootDirectory, 'core', 'target', target, 'release', 'linksense-core.exe'),
    packaged: join(rootDirectory, 'core', 'target', 'release', 'linksense-core.exe'),
  }
}

function build() {
  execFileSync('cargo', [
    ...windowsCoreCommand(),
    '--release',
    '--target',
    target,
    '--manifest-path',
    join(root, 'core', 'Cargo.toml'),
  ], { cwd: root, stdio: 'inherit' })

  const artifacts = windowsCoreArtifacts()
  if (!existsSync(artifacts.built)) throw new Error(`Windows Core build did not produce ${artifacts.built}`)
  mkdirSync(dirname(artifacts.packaged), { recursive: true })
  copyFileSync(artifacts.built, artifacts.packaged)
  if (process.platform !== 'win32') chmodSync(artifacts.packaged, 0o755)
}

if (import.meta.main) build()
