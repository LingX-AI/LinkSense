import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { UpdateAsset, UpdateDownloadErrorCode } from '../shared/model-providers'
import { isStableVersion, updateAssetUrl } from './updates.ts'

const redirectHosts = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com'])
const downloadTimeoutMs = 10 * 60_000

export class UpdateDownloadError extends Error {
  readonly code: UpdateDownloadErrorCode

  constructor(code: UpdateDownloadErrorCode, message = code) {
    super(message)
    this.code = code
  }
}

export interface DownloadUpdateOptions {
  version: string
  asset: UpdateAsset
  destinationDir: string
  arch?: string
  fetchImpl?: typeof fetch
  onProgress?: (received: number, total: number) => void
  signal?: AbortSignal
  verifyDmg?: (filePath: string) => Promise<boolean>
}

export interface DownloadedUpdate {
  filePath: string
  size: number
  reused: boolean
}

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', chunk => hash.update(chunk))
    stream.once('error', reject)
    stream.once('end', () => resolve(hash.digest('hex')))
  })
}

async function verifyExisting(
  filePath: string,
  asset: UpdateAsset,
  verifyDmg?: (filePath: string) => Promise<boolean>,
): Promise<boolean> {
  try {
    const info = await lstat(filePath)
    if (!info.isFile() || info.size !== asset.size) return false
    if (asset.sha256) return (await sha256File(filePath)) === asset.sha256
    try {
      return verifyDmg ? await verifyDmg(filePath) : false
    } catch {
      return false
    }
  } catch {
    return false
  }
}

async function requestAsset(
  url: URL,
  expectedSize: number,
  request: typeof fetch,
  signal: AbortSignal,
): Promise<Response> {
  const init = (redirect: RequestRedirect): RequestInit => ({
    headers: { Accept: 'application/octet-stream', 'User-Agent': 'LinkSense-desktop' },
    redirect,
    signal,
  })
  let response = await request(url, init('manual'))
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel()
    const location = response.headers.get('location')
    let target: URL | null = null
    try {
      target = location ? new URL(location, url) : null
    } catch {
      target = null
    }
    if (!target || target.protocol !== 'https:' || target.port || target.username || target.password ||
        !redirectHosts.has(target.hostname)) {
      throw new UpdateDownloadError('UPDATE_DOWNLOAD_FAILED')
    }
    response = await request(target, init('error'))
  }
  if (!response.ok || response.status !== 200 || !response.body) {
    await response.body?.cancel()
    throw new UpdateDownloadError('UPDATE_DOWNLOAD_FAILED')
  }
  const length = response.headers.get('content-length')
  if (length !== null && Number(length) !== expectedSize) {
    await response.body.cancel()
    throw new UpdateDownloadError('UPDATE_DOWNLOAD_FAILED')
  }
  return response
}

export async function downloadUpdateDmg(options: DownloadUpdateOptions): Promise<DownloadedUpdate> {
  const {
    version,
    asset,
    destinationDir,
    arch = process.arch,
    fetchImpl = fetch,
    onProgress = () => {},
    signal,
    verifyDmg,
  } = options
  const fileName = `LinkSense-${version}-${arch}.dmg`
  if (!isStableVersion(version) || asset.name !== fileName || asset.size <= 0 || !Number.isSafeInteger(asset.size)) {
    throw new UpdateDownloadError('UPDATE_NOT_AVAILABLE')
  }
  let url: URL
  try {
    url = new URL(updateAssetUrl(version, arch))
  } catch {
    throw new UpdateDownloadError('UPDATE_NOT_AVAILABLE')
  }
  const destination = path.join(destinationDir, fileName)
  const temporary = `${destination}.part-${process.pid}-${Date.now()}`
  try {
    await mkdir(destinationDir, { recursive: true, mode: 0o700 })
    if (await verifyExisting(destination, asset, verifyDmg)) {
      onProgress(asset.size, asset.size)
      return { filePath: destination, size: asset.size, reused: true }
    }
    await rm(destination, { force: true })
    await rm(temporary, { force: true })
    const timeout = AbortSignal.timeout(downloadTimeoutMs)
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
    let response: Response
    try {
      response = await requestAsset(url, asset.size, fetchImpl, deadline)
    } catch (error) {
      if (error instanceof UpdateDownloadError) throw error
      throw new UpdateDownloadError('UPDATE_DOWNLOAD_FAILED')
    }
    const body = response.body!
    const hash = createHash('sha256')
    let received = 0
    let lastUpdate = 0
    const report = (force: boolean) => {
      const now = Date.now()
      if (!force && now - lastUpdate < 100) return
      lastUpdate = now
      onProgress(received, asset.size)
    }
    async function* chunks() {
      const reader = body.getReader()
      let finished = false
      try {
        for (;;) {
          deadline.throwIfAborted()
          const chunk = await reader.read()
          if (chunk.done) {
            finished = true
            break
          }
          received += chunk.value.byteLength
          if (received > asset.size) throw new UpdateDownloadError('UPDATE_CHECKSUM_MISMATCH')
          hash.update(chunk.value)
          yield chunk.value
          report(false)
        }
      } finally {
        if (!finished) await reader.cancel().catch(() => {})
      }
    }
    onProgress(0, asset.size)
    await writeFile(temporary, chunks(), { flag: 'wx', mode: 0o600, signal: deadline })
    if (received !== asset.size) throw new UpdateDownloadError('UPDATE_CHECKSUM_MISMATCH')
    const digest = hash.digest('hex')
    if (asset.sha256) {
      if (digest !== asset.sha256.toLowerCase()) throw new UpdateDownloadError('UPDATE_CHECKSUM_MISMATCH')
    } else {
      let verified = false
      try {
        verified = verifyDmg ? await verifyDmg(temporary) : false
      } catch {
        verified = false
      }
      if (!verified) throw new UpdateDownloadError('UPDATE_VERIFY_FAILED')
    }
    signal?.throwIfAborted()
    await rm(destination, { force: true })
    await rename(temporary, destination)
    report(true)
    return { filePath: destination, size: asset.size, reused: false }
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    if (error instanceof UpdateDownloadError) throw error
    throw new UpdateDownloadError('UPDATE_DOWNLOAD_FAILED')
  }
}