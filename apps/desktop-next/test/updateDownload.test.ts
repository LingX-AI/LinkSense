import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { downloadUpdateDmg, UpdateDownloadError } from '../src/main/update-download.ts'
import { updateAssetUrl, isStableVersion } from '../src/main/updates.ts'

const version = '0.2.0'
const arch = 'arm64'
const fileName = `LinkSense-${version}-${arch}.dmg`
const bytes = Buffer.from('verified desktop installer payload')
const sha256 = createHash('sha256').update(bytes).digest('hex')
const asset = { name: fileName, size: bytes.length, sha256 }

async function isolatedDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'linksense-update-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function okResponse(body: Buffer = bytes, headers: Record<string, string> = {}) {
  return new Response(body, {
    status: 200,
    headers: { 'content-length': String(body.length), ...headers },
  })
}

test('updateAssetUrl pins the GitHub release tag and rejects unsafe versions or architectures', () => {
  assert.equal(
    updateAssetUrl(version, arch),
    'https://github.com/LingX-AI/linksense/releases/download/desktop-v0.2.0/LinkSense-0.2.0-arm64.dmg',
  )
  assert.equal(isStableVersion('0.2.0'), true)
  assert.equal(isStableVersion('0.2.0-beta.1'), false)
  assert.throws(() => updateAssetUrl('../0.2.0', arch), /UPDATE_INVALID_ASSET/)
  assert.throws(() => updateAssetUrl(version, '../arm64'), /UPDATE_INVALID_ASSET/)
})

test('downloadUpdateDmg downloads, verifies SHA-256, reports progress and reuses a verified file', async t => {
  const dir = await isolatedDir(t)
  const progress: Array<[number, number]> = []
  let requests = 0
  const fetcher: typeof fetch = async (url, init) => {
    requests++
    assert.equal(String(url), updateAssetUrl(version, arch))
    assert.equal(init?.redirect, 'manual')
    assert.equal(new Headers(init?.headers).get('User-Agent'), 'LinkSense-desktop')
    return okResponse()
  }
  const first = await downloadUpdateDmg({
    version,
    asset,
    destinationDir: dir,
    fetchImpl: fetcher,
    onProgress: (received, total) => progress.push([received, total]),
  })
  assert.equal(first.filePath, join(dir, fileName))
  assert.equal(first.reused, false)
  assert.deepEqual(await readFile(first.filePath), bytes)
  assert.deepEqual(progress[0], [0, bytes.length])
  assert.deepEqual(progress.at(-1), [bytes.length, bytes.length])
  assert.deepEqual(await readdir(dir), [fileName])

  const second = await downloadUpdateDmg({
    version,
    asset,
    destinationDir: dir,
    fetchImpl: async () => {
      assert.fail('verified existing DMG should not be downloaded again')
    },
  })
  assert.equal(second.filePath, first.filePath)
  assert.equal(second.reused, true)
  assert.equal(requests, 1)
})

test('downloadUpdateDmg rejects a checksum mismatch and leaves no partial file', async t => {
  const dir = await isolatedDir(t)
  await assert.rejects(
    downloadUpdateDmg({
      version,
      asset: { ...asset, sha256: '0'.repeat(64) },
      destinationDir: dir,
      fetchImpl: async () => okResponse(),
    }),
    (error: unknown) => error instanceof UpdateDownloadError && error.code === 'UPDATE_CHECKSUM_MISMATCH',
  )
  assert.deepEqual(await readdir(dir), [])
})

test('downloadUpdateDmg checks size and falls back to hdiutil verification when no digest is published', async t => {
  const dir = await isolatedDir(t)
  const noDigest = { ...asset, sha256: null }
  let verifiedPath = ''
  const result = await downloadUpdateDmg({
    version,
    asset: noDigest,
    destinationDir: dir,
    fetchImpl: async () => okResponse(),
    verifyDmg: async filePath => {
      verifiedPath = filePath
      return true
    },
  })
  assert.equal(result.filePath, join(dir, fileName))
  assert.match(verifiedPath, /LinkSense-0\.2\.0-arm64\.dmg\.part-/u)

  const failedDir = await isolatedDir(t)
  await assert.rejects(
    downloadUpdateDmg({
      version,
      asset: noDigest,
      destinationDir: failedDir,
      fetchImpl: async () => okResponse(),
      verifyDmg: async () => false,
    }),
    (error: unknown) => error instanceof UpdateDownloadError && error.code === 'UPDATE_VERIFY_FAILED',
  )
  assert.deepEqual(await readdir(failedDir), [])

  await assert.rejects(
    downloadUpdateDmg({
      version,
      asset: noDigest,
      destinationDir: failedDir,
      fetchImpl: async () => okResponse(),
    }),
    (error: unknown) => error instanceof UpdateDownloadError && error.code === 'UPDATE_VERIFY_FAILED',
  )
  assert.deepEqual(await readdir(failedDir), [])

  const shortDir = await isolatedDir(t)
  await assert.rejects(
    downloadUpdateDmg({
      version,
      asset: { ...noDigest, size: bytes.length + 1 },
      destinationDir: shortDir,
      fetchImpl: async () => new Response(bytes, { status: 200 }),
      verifyDmg: async () => true,
    }),
    (error: unknown) => error instanceof UpdateDownloadError && error.code === 'UPDATE_CHECKSUM_MISMATCH',
  )
  assert.deepEqual(await readdir(shortDir), [])
})

test('downloadUpdateDmg follows only a GitHub release-assets redirect and rejects untrusted or failed responses', async t => {
  const dir = await isolatedDir(t)
  const seen: string[] = []
  const result = await downloadUpdateDmg({
    version,
    asset,
    destinationDir: dir,
    fetchImpl: async (url, init) => {
      seen.push(`${String(url)} ${init?.redirect}`)
      if (seen.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://release-assets.githubusercontent.com/github-production-release/file?token=1' },
        })
      }
      return okResponse()
    },
  })
  assert.equal(result.size, bytes.length)
  assert.deepEqual(seen, [
    `${updateAssetUrl(version, arch)} manual`,
    'https://release-assets.githubusercontent.com/github-production-release/file?token=1 error',
  ])

  for (const fetchImpl of [
    async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/file.dmg' } }),
    async () => new Response('missing', { status: 404 }),
    async () => new Response(bytes, { status: 200, headers: { 'content-length': '999' } }),
    async () => {
      throw new Error('network down')
    },
  ] satisfies Array<typeof fetch>) {
    const target = await isolatedDir(t)
    await assert.rejects(
      downloadUpdateDmg({ version, asset, destinationDir: target, fetchImpl }),
      (error: unknown) => error instanceof UpdateDownloadError && error.code === 'UPDATE_DOWNLOAD_FAILED',
    )
    assert.deepEqual(await readdir(target), [])
  }
})

test('downloadUpdateDmg rejects mismatched asset names, unsafe versions and replaces corrupt downloads', async t => {
  const dir = await isolatedDir(t)
  await assert.rejects(
    downloadUpdateDmg({
      version,
      asset: { ...asset, name: 'Other.dmg' },
      destinationDir: dir,
      fetchImpl: async () => okResponse(),
    }),
    (error: unknown) => error instanceof UpdateDownloadError && error.code === 'UPDATE_NOT_AVAILABLE',
  )
  await assert.rejects(
    downloadUpdateDmg({
      version: '../0.2.0',
      asset,
      destinationDir: dir,
      fetchImpl: async () => okResponse(),
    }),
    (error: unknown) => error instanceof UpdateDownloadError && error.code === 'UPDATE_NOT_AVAILABLE',
  )

  await writeFile(join(dir, fileName), 'corrupt old copy')
  const result = await downloadUpdateDmg({
    version,
    asset,
    destinationDir: dir,
    fetchImpl: async () => okResponse(),
  })
  assert.equal(result.reused, false)
  assert.deepEqual(await readFile(result.filePath), bytes)
})