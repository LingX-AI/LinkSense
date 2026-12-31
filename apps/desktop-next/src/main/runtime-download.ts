import { createHash } from 'node:crypto'
import { constants, createReadStream, createWriteStream, openAsBlob } from 'node:fs'
import { access, chmod, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { Writable } from 'node:stream'
import type { AgentId } from '../shared/local-agents.ts'
import { runtimeAsset, runtimeCacheVersions, type RuntimeAsset } from './runtime-catalog.ts'

type Progress = (received: number, total: number) => void
type Request = (url: URL, init: RequestInit) => Promise<Response>

const cachePath = (dataDir: string) => resolve(dataDir, 'agent-runtimes')

export function managedRuntimePaths(dataDir: string, agent: AgentId): string[] {
  const asset = runtimeAsset(agent)
  if (!asset) return []
  const target = process.platform + '-' + process.arch
  return runtimeCacheVersions(agent).map(version =>
    join(cachePath(dataDir), [agent, version, target].join('-'), asset.executable))
}

export function runtimeDownloadSize(agent: AgentId): number | null {
  return runtimeAsset(agent)?.bytes ?? null
}

function integrity(valid: boolean): asserts valid {
  if (!valid) throw new Error('RUNTIME_INTEGRITY')
}

const networkFailure = () => new Error('RUNTIME_NETWORK')

async function responseBody(request: Request, source: string, asset: RuntimeAsset, signal: AbortSignal, offset: number) {
  const url = new URL(source)
  const size = asset.bytes
  const mirror = source === asset.mirror
  const approved = ['github.com', 'registry.npmjs.org', 'downloads.claude.ai']
  integrity((mirror || approved.includes(url.hostname)) && url.protocol === 'https:' && !url.port && !url.username && !url.password)
  const headers = offset ? { Range: `bytes=${offset}-` } : undefined
  // Bound the mirror lookup only. A responsive mirror gets the full download deadline.
  const lookup = new AbortController()
  const timer = mirror ? setTimeout(() => lookup.abort(), 5_000) : undefined
  let response = await request(url, {
    signal: mirror ? AbortSignal.any([signal, lookup.signal]) : signal, headers, redirect: mirror ? 'error' : 'manual',
  }).catch(() => { throw networkFailure() }).finally(() => clearTimeout(timer))
  if (!mirror && url.hostname === 'github.com' && response.status === 302) {
    await response.body?.cancel()
    const target = URL.parse(response.headers.get('location') ?? '')
    if (!target || target.protocol !== 'https:' || target.port || target.username || target.password ||
        !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(target.hostname)) {
      throw new Error('RUNTIME_INTEGRITY')
    }
    response = await request(target, { signal, headers, redirect: 'error' }).catch(() => { throw networkFailure() })
  }
  if (!response.body || response.status !== (offset ? 206 : 200)) {
    await response.body?.cancel()
    throw networkFailure()
  }
  const length = response.headers.get('content-length')
  const valid = offset
    ? length === String(size - offset) && response.headers.get('content-range') === `bytes ${offset}-${size - 1}/${size}`
    : length === null || Number(length) === size
  if (!valid) {
    await response.body.cancel()
    throw new Error('RUNTIME_INTEGRITY')
  }
  return response.body
}

async function download(
  asset: RuntimeAsset, path: string, signal: AbortSignal, progress: Progress, request: Request,
): Promise<void> {
  let resumed = false
  const urls = asset.mirror ? [asset.mirror, ...asset.urls] : asset.urls
  for (const [index, url] of urls.entries()) {
    signal.throwIfAborted()
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)])
    const hash = createHash('sha256')
    let received = 0
    let lastUpdate = 0
    async function* chunks() {
      const openReader = async () => (await responseBody(request, url, asset, deadline, received)).getReader()
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined = await openReader()
      try {
        for (;;) {
          deadline.throwIfAborted()
          const chunk = await reader.read().catch(() => null)
          if (!chunk) {
            // A failed reader is already closed. Keep the same staging file, hash and deadline.
            reader = undefined
            deadline.throwIfAborted()
            if (resumed || !received || received >= asset.bytes) throw networkFailure()
            resumed = true
            reader = await openReader()
            continue
          }
          if (chunk.done) return
          received += chunk.value.byteLength
          integrity(received <= asset.bytes)
          hash.update(chunk.value)
          yield chunk.value
          const now = performance.now()
          if (now - lastUpdate >= 100) {
            lastUpdate = now
            progress(received, asset.bytes)
          }
        }
      } finally {
        await reader?.cancel().catch(() => { throw networkFailure() })
      }
    }
    try {
      progress(0, asset.bytes)
      await writeFile(path, chunks(), { flag: 'wx', mode: 0o600, signal: deadline })
      integrity(received === asset.bytes && hash.digest('hex') === asset.sha256)
      progress(received, asset.bytes)
      return
    } catch (error) {
      signal.throwIfAborted()
      if (!deadline.aborted && !(error instanceof Error && error.message === 'RUNTIME_NETWORK')) throw error
      if (index === urls.length - 1) throw networkFailure()
      await rm(path, { force: true })
    }
  }
  throw networkFailure()
}

function validPath(name: string): boolean {
  const parts = name.split('/')
  return parts.length <= 32 && parts.every(part => /^[a-z0-9_.@+-]+$/iu.test(part) &&
    !part.endsWith('.') && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/iu.test(part))
}

function archiveGuard(signal: AbortSignal) {
  const seen = new Set<string>()
  let bytes = 0
  return (name: string, size: number) => {
    signal.throwIfAborted()
    const key = name.replace(/\/$/, '').toLowerCase()
    integrity(validPath(key))
    bytes += size
    integrity(!seen.has(key) && seen.size < 2048 && Number.isSafeInteger(size) && size >= 0 && bytes <= 600 * 1024 * 1024)
    seen.add(key)
  }
}

async function unpack(asset: RuntimeAsset, file: string, directory: string, signal: AbortSignal): Promise<void> {
  const guard = archiveGuard(signal)
  if (asset.format === 'binary') {
    await rename(file, join(directory, asset.executable))
  } else if (asset.format === 'tar') {
    const { extract } = await import('tar')
    await extract({
      cwd: directory, input: createReadStream(file, { signal }), strict: true, preserveOwner: false,
      keep: true, noMtime: true, maxDepth: 32,
      filter(name, entry) {
        integrity(entry.type === 'File' || entry.type === 'Directory')
        guard(name, entry.size)
        return true
      },
    })
  } else {
    const { ZipReader, BlobReader } = await import('@zip.js/zip.js/lib/zip-core-native.js')
    const reader = new ZipReader(new BlobReader(await openAsBlob(file)))
    try {
      for await (const entry of reader.getEntriesGenerator()) {
        guard(entry.filename, entry.uncompressedSize)
        const type = (entry.externalFileAttributes >>> 16) & 0o170000
        integrity(!entry.encrypted && (!type || type === (entry.directory ? 0o040000 : 0o100000)))
        const target = join(directory, entry.filename)
        await mkdir(entry.directory ? target : dirname(target), { recursive: true, mode: 0o700 })
        if (entry.directory) continue
        const output = createWriteStream(target, { flags: 'wx', mode: 0o600 })
        try {
          await entry.getData(Writable.toWeb(output), {
            signal, useWebWorkers: false, useCompressionStream: true, checkSignature: true, checkOverlappingEntry: true,
          })
        } finally {
          output.destroy()
        }
      }
    } finally {
      await reader.close()
    }
  }
}

// The verified tree includes sandbox helpers and libraries, not just --version.
// Sort portable paths, then hash each UTF-8 name, NUL, size, NUL and file bytes.
async function verifyTree(directory: string, asset: RuntimeAsset, signal: AbortSignal): Promise<void> {
  integrity((await lstat(directory)).isDirectory())
  const guard = archiveGuard(signal)
  const hash = createHash('sha256')
  const entries = await readdir(directory, { recursive: true, withFileTypes: true })
  integrity(entries.length <= 2048 && entries.every(entry => entry.isDirectory() || entry.isFile()))
  const files = entries.filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice(directory.length + 1).split(sep).join('/')).sort()
  for (const name of files) {
    const file = join(directory, name)
    const stat = await lstat(file)
    integrity(stat.isFile() && stat.nlink === 1)
    guard(name, stat.size)
    if (asset.format === 'binary') integrity(name === asset.executable)
    else hash.update(name + '\0' + stat.size + '\0')
    for await (const chunk of createReadStream(file, { signal })) hash.update(chunk)
  }
  integrity(hash.digest('hex') === (asset.tree ?? asset.sha256))
  const executable = join(directory, asset.executable)
  integrity((await lstat(executable)).isFile())
  await access(executable, constants.X_OK)
}

async function published(directory: string, asset: RuntimeAsset, signal: AbortSignal): Promise<boolean> {
  const entry = await lstat(directory).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  })
  if (!entry) return false
  await verifyTree(directory, asset, signal)
  return true
}

// Only callers in the main process select catalog entries. Renderer input is an agent ID.
export async function installRuntimeAsset(
  dataDir: string, asset: RuntimeAsset, signal: AbortSignal, progress: Progress, request: Request,
): Promise<string> {
  signal.throwIfAborted()
  integrity(!asset.directory.includes('/') && validPath(asset.directory) && validPath(asset.executable))
  const root = cachePath(dataDir)
  const destination = join(root, asset.directory)
  const executable = join(destination, asset.executable)
  await mkdir(root, { recursive: true, mode: 0o700 })
  const info = await lstat(root)
  integrity(info.isDirectory() && await realpath(root) === join(await realpath(dataDir), 'agent-runtimes'))
  integrity(!process.getuid || (info.uid === process.getuid() && !(info.mode & 0o022)))
  if (await published(destination, asset, signal)) return executable
  const scratch = await mkdtemp(join(root, '.download-'))
  try {
    const file = join(scratch, 'package')
    const stage = join(scratch, 'unpacked')
    await download(asset, file, signal, progress, request)
    signal.throwIfAborted()
    await mkdir(stage, { mode: 0o700 })
    try {
      await unpack(asset, file, stage, signal)
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof Error && 'syscall' in error) throw error
      throw new Error('RUNTIME_INTEGRITY')
    }
    await chmod(join(stage, asset.executable), 0o700)
    await verifyTree(stage, asset, signal)
    signal.throwIfAborted()
    try {
      await rename(stage, destination)
    } catch (error) {
      // A second desktop process might have finished an install during this download.
      if (!await published(destination, asset, signal)) throw error
    }
    return executable
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 })
  }
}

export async function installRuntime(
  dataDir: string, agent: AgentId, signal: AbortSignal, progress: Progress, request: Request = fetch,
): Promise<string> {
  const asset = runtimeAsset(agent)
  if (!asset) throw new Error('RUNTIME_UNSUPPORTED')
  try {
    return await installRuntimeAsset(dataDir, asset, signal, progress, request)
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof Error && ['RUNTIME_NETWORK', 'RUNTIME_INTEGRITY'].includes(error.message)) throw error
    throw new Error('RUNTIME_STORAGE')
  }
}
