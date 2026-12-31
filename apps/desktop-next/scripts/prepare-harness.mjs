import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { extract } from 'tar'
import { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js'
import { assertDshRuntime, writeDshBootstrap } from '@linksense/ai-adapter'
import { build } from 'vite'

const target = process.argv[2] || process.platform
const harness = resolve('resources/harness')
const dsh = resolve('resources/dsh')
const pnpm = process.env.npm_execpath
if (!pnpm) throw new Error('Run the desktop build with pnpm')

function install(args) {
  // Hoist the locked runtime dependencies so packaging never follows workspace symlinks.
  const platform = target === process.platform ? [] : ['--os=' + target, '--cpu=x64']
  const cli = /\.[cm]?js$/u.test(pnpm) ? [process.execPath, pnpm] : [pnpm]
  execFileSync(cli[0], [...cli.slice(1), '--config.node-linker=hoisted', ...args, ...platform], { stdio: 'inherit' })
}

install(['--filter', '@linksense/ai-adapter', '--config.inject-workspace-packages=true',
  'deploy', '--prod', '--force', harness])
await writeDshBootstrap(dsh)
install(['--dir', dsh, 'install', '--prod', '--frozen-lockfile'])
await assertDshRuntime(dsh)
await prepareDshNode()

// DSH's native addon requires a supported Node build even when Electron reports the same Node version.
async function prepareDshNode() {
  const version = '24.24.0'
  const platform = target === 'win32' ? 'win-x64' : target + '-' + process.arch
  const expected = {
    'darwin-arm64': 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14',
    'darwin-x64': '584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272',
    'win-x64': '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc',
  }[platform]
  if (!expected) throw new Error('Unsupported desktop platform ' + platform)
  const base = 'node-v' + version + '-' + platform
  const filename = base + (target === 'win32' ? '.zip' : '.tar.gz')
  const archive = join(dsh, filename)
  const digest = bytes => createHash('sha256').update(bytes).digest('hex')
  let bytes = existsSync(archive) && readFileSync(archive)
  if (!bytes || digest(bytes) !== expected) {
    const response = await fetch('https://nodejs.org/dist/v' + version + '/' + filename, {
      redirect: 'error', signal: AbortSignal.timeout(120_000),
    })
    if (!response.ok) throw new Error('Node download failed: HTTP ' + response.status)
    bytes = new Uint8Array(await response.arrayBuffer())
    if (digest(bytes) !== expected) throw new Error('Node archive integrity check failed')
    writeFileSync(archive, bytes)
  }
  if (target === 'win32') {
    const zip = new ZipReader(new Uint8ArrayReader(bytes))
    try {
      const entries = await zip.getEntries()
      for (const name of ['node.exe', 'LICENSE']) {
        const entry = entries.find(file => file.filename === base + '/' + name)
        if (!entry || entry.directory) throw new Error('Missing Node runtime file ' + name)
        writeFileSync(join(dsh, name), await entry.getData(new Uint8ArrayWriter()))
      }
    } finally {
      await zip.close()
    }
  } else {
    await extract({ file: archive, cwd: dsh, strip: 1 }, [base + '/bin/node', base + '/LICENSE'])
  }
}

await build({
  configFile: false,
  ssr: { noExternal: true },
  build: {
    ssr: resolve('src/main/runtime/worker.ts'),
    target: 'node24', outDir: harness, emptyOutDir: false, copyPublicDir: false, minify: true,
    rollupOptions: {
      external: [/^@linksense\/ai-adapter(?:\/|$)/u],
      output: { entryFileNames: 'runtime-worker.mjs', inlineDynamicImports: true },
    },
  },
})
