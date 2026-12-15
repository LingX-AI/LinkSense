// Only isolated UI fixtures need a deterministic CLI. Production discovers the user's copy.
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const fromCodex = createRequire(createRequire(import.meta.url).resolve('@openai/codex/package.json'))
const root = dirname(fromCodex.resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`))
const platform = process.platform === 'darwin' ? 'apple-darwin'
  : process.platform === 'win32' ? 'pc-windows-msvc' : 'unknown-linux-musl'
const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
export const fixtureCodex = join(root, 'vendor', arch + '-' + platform, 'bin',
  process.platform === 'win32' ? 'codex.exe' : 'codex')
