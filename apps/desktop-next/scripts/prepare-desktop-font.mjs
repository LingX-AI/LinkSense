import { hash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const archiveUrl = 'https://coloros-website-cn.allawnfs.com/font/OPPO_Sans_4.0.zip'
const archiveDigest = '412d10fd4ed8447e31eec913a9bd4814816ce9614c12eaae23f77dcb0f54f97d'
// Bundle the original notice with the unmodified font. Never extract other ZIP entries.
const files = Object.entries({
  'OPPO Sans 4.0 License Notice.txt': 'b013f80fa2fa6f6db4a31b793676f787af78263b568088a2d896e9d9b3e5fde7',
  'OPPO Sans 4.0.ttf': '6c7d5864c661516e1f400d9f21e4297f2e2a0719909691e29607cc4ef484a9f4',
})

async function download() {
  const response = await fetch(archiveUrl, {
    headers: {
      Referer: 'https://www.coloros.com/article/A00000074/',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36',
    },
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok) throw new Error(`OPPO Sans download failed: HTTP ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

export async function prepareDesktopFont({
  platform = process.platform,
  target = join(import.meta.dirname, '..', 'resources', 'fonts'),
  archivePath = process.env.LINKSENSE_OPPO_SANS_ARCHIVE,
} = {}) {
  if (platform !== 'win32') return
  const ready = files.every(([name, digest]) => {
    const path = join(target, name)
    return existsSync(path) && hash('sha256', readFileSync(path)) === digest
  })
  if (ready) return

  const bytes = archivePath ? readFileSync(archivePath) : await download()
  if (hash('sha256', bytes) !== archiveDigest) throw new Error('OPPO Sans archive checksum mismatch')

  const { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } = await import('@zip.js/zip.js/lib/zip-core-native.js')
  const zip = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false, strictness: 'strict' })
  mkdirSync(target, { recursive: true })
  const staging = mkdtempSync(join(target, '.prepare-'))
  try {
    const entries = await zip.getEntries()
    for (const [name, digest] of files) {
      const entry = entries.find(item => item.filename === 'OPPO_Sans_4.0/' + name)
      if (!entry || entry.directory) throw new Error(`Missing OPPO Sans file: ${name}`)
      const contents = await entry.getData(new Uint8ArrayWriter())
      if (hash('sha256', contents) !== digest) throw new Error(`${name} checksum mismatch`)
      writeFileSync(join(staging, name), contents)
    }
    for (const [name] of files) renameSync(join(staging, name), join(target, name))
  } finally {
    rmSync(staging, { recursive: true, force: true })
    await zip.close()
  }
}

if (import.meta.main) await prepareDesktopFont({ platform: process.argv[2] ?? process.platform })
