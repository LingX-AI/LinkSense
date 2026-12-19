import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'

if (process.platform !== 'darwin') {
  console.log('[permission-guide] PermissionFlow is available on macOS only')
  process.exit(0)
}

const root = join(import.meta.dirname, '..')
const cwd = join(root, 'native', 'permission-guide')
const target = join(root, 'resources', 'permission-guide')
const executable = 'linksense-permission-guide'
const bundle = 'PermissionFlow_PermissionFlow.bundle'

// Let SwiftPM reuse its incremental build and the exact locked checkout.
const build = ['build', '-c', 'release', '--force-resolved-versions']
execFileSync('swift', [...build, '--product', executable], { cwd, stdio: 'inherit' })
const output = execFileSync('swift', [...build, '--show-bin-path'], { cwd, encoding: 'utf8' }).trim()
const binary = join(output, executable)
execFileSync('lipo', [binary, '-verify_arch', process.arch === 'x64' ? 'x86_64' : process.arch])

const bin = join(target, 'bin')
mkdirSync(bin, { recursive: true })
// SwiftPM checks out read-only files. Stage fresh copies so rebuilding never
// overwrites a read-only localization or a running, signed helper in place.
const staging = mkdtempSync(join(target, '.prepare-'))
try {
  copyFileSync(join(cwd, '.build', 'checkouts', 'PermissionFlow', 'LICENSE'), join(staging, 'LICENSE'))
  cpSync(join(output, bundle), join(staging, bundle), { recursive: true })
  copyFileSync(binary, join(staging, executable))
  renameSync(join(staging, 'LICENSE'), join(target, 'LICENSE'))
  rmSync(join(bin, bundle), { recursive: true, force: true })
  renameSync(join(staging, bundle), join(bin, bundle))
  renameSync(join(staging, executable), join(bin, executable))
} finally {
  rmSync(staging, { recursive: true, force: true })
}
console.log(`[permission-guide] PermissionFlow is ready for ${process.arch}`)
