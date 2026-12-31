import assert from 'node:assert/strict'
import test from 'node:test'
import { lstat, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  LOCK_FILE_NAME,
  buildReclaimPlan,
  reclaimDesktopSpace,
} from '../scripts/desktop-reclaim-space.mjs'

const DAY_MS = 24 * 60 * 60 * 1000

async function fixture(t: test.TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'linksense-reclaim-space-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const oldPreview = path.join(root, 'cloud-preview', 'preview-old')
  const freshPreview = path.join(root, 'cloud-preview', 'preview-fresh')
  await mkdir(oldPreview, { recursive: true })
  await mkdir(freshPreview, { recursive: true })
  await writeFile(path.join(oldPreview, 'page.html'), '<h1>old preview</h1>')
  await writeFile(path.join(freshPreview, 'page.html'), '<h1>fresh preview</h1>')
  const oldTime = new Date(Date.now() - 30 * DAY_MS)
  await utimes(oldPreview, oldTime, oldTime)
  await mkdir(path.join(root, 'Cache'), { recursive: true })
  await writeFile(path.join(root, 'Cache', 'data.bin'), Buffer.alloc(2048))
  await mkdir(path.join(root, 'Session Storage'), { recursive: true })
  await writeFile(path.join(root, 'Session Storage', 'state.bin'), Buffer.alloc(4096))
  const outside = path.join(root, 'outside-target.txt')
  await writeFile(outside, 'do not delete')
  await symlink(outside, path.join(root, 'cloud-preview', 'preview-link'))
  return { root, oldPreview, freshPreview, outside }
}

test('reclaim-space plans only stale preview cache and disposable browser caches', async t => {
  const { root, oldPreview, freshPreview, outside } = await fixture(t)
  const plan = await buildReclaimPlan(root)
  assert.equal(plan.running, false)
  const paths = plan.candidates.map(candidate => candidate.relativePath).sort()
  assert.deepEqual(paths, ['Cache', path.join('cloud-preview', 'preview-old')])
  assert.ok(plan.totalBytes > 2048)
  assert.ok(plan.candidates.every(candidate => !candidate.relativePath.includes('Session Storage')))
  assert.ok(plan.candidates.every(candidate => !candidate.relativePath.includes('preview-link')))
  assert.equal(plan.candidates.some(candidate => candidate.path === freshPreview || candidate.path === outside), false)
  assert.equal((await lstat(oldPreview)).isDirectory(), true)
})

test('reclaim-space dry run changes nothing and apply is idempotent', async t => {
  const { root, oldPreview, freshPreview, outside } = await fixture(t)
  const dry = await reclaimDesktopSpace({ dataDir: root })
  assert.equal(dry.dryRun, true)
  assert.equal(dry.bytesFreed, 0)
  assert.equal((await lstat(oldPreview)).isDirectory(), true)

  const first = await reclaimDesktopSpace({ dataDir: root, apply: true })
  assert.equal(first.dryRun, false)
  assert.ok(first.bytesFreed > 2048)
  assert.deepEqual(first.applied.map(item => item.relativePath).sort(), ['Cache', path.join('cloud-preview', 'preview-old')])
  assert.deepEqual(first.failed, [])
  await assert.rejects(lstat(oldPreview))
  await assert.rejects(lstat(path.join(root, 'Cache')))
  assert.equal((await lstat(freshPreview)).isDirectory(), true)
  assert.equal((await lstat(path.join(root, 'Session Storage', 'state.bin'))).isFile(), true)
  assert.equal((await lstat(path.join(root, 'cloud-preview', 'preview-link'))).isSymbolicLink(), true)
  assert.equal((await lstat(outside)).isFile(), true)
  await assert.rejects(lstat(path.join(root, LOCK_FILE_NAME)))

  const second = await reclaimDesktopSpace({ dataDir: root, apply: true })
  assert.equal(second.candidates.length, 0)
  assert.equal(second.bytesFreed, 0)
  assert.deepEqual(second.applied, [])
})

test('reclaim-space keeps the newest cloud previews even when they are fresh', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'linksense-reclaim-keep-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const now = Date.now()
  for (let index = 0; index < 3; index++) {
    const target = path.join(root, 'cloud-preview', `preview-${index}`)
    await mkdir(target, { recursive: true })
    await writeFile(path.join(target, 'page.html'), String(index))
    const time = new Date(now - (index + 1) * 60_000)
    await utimes(target, time, time)
  }
  const plan = await buildReclaimPlan(root, { now, keepPreviews: 2, browserCache: false })
  assert.deepEqual(plan.candidates.map(candidate => candidate.relativePath), [path.join('cloud-preview', 'preview-2')])
})

test('reclaim-space refuses to apply while the desktop app is running', async t => {
  const { root, oldPreview } = await fixture(t)
  await writeFile(path.join(root, 'SingletonLock'), '')
  const plan = await buildReclaimPlan(root)
  assert.equal(plan.running, true)
  await assert.rejects(
    reclaimDesktopSpace({ dataDir: root, apply: true }),
    error => error?.code === 'RECLAIM_SPACE_APP_RUNNING',
  )
  assert.equal((await lstat(oldPreview)).isDirectory(), true)
})

test('reclaim-space rejects a live lock and recovers a stale lock', async t => {
  const { root, oldPreview } = await fixture(t)
  const lockPath = path.join(root, LOCK_FILE_NAME)
  await writeFile(lockPath, '{"pid":123}')
  await assert.rejects(
    reclaimDesktopSpace({ dataDir: root, apply: true }),
    error => error?.code === 'RECLAIM_SPACE_LOCKED',
  )
  assert.equal((await lstat(oldPreview)).isDirectory(), true)

  const stale = new Date(Date.now() - 2 * 60 * 60 * 1000)
  await utimes(lockPath, stale, stale)
  const result = await reclaimDesktopSpace({ dataDir: root, apply: true })
  assert.ok(result.applied.some(item => item.relativePath === path.join('cloud-preview', 'preview-old')))
  await assert.rejects(lstat(lockPath))
})