#!/usr/bin/env node
import { constants } from 'node:fs'
import {
  access,
  lstat,
  open,
  readdir,
  rm,
  stat,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_MIN_AGE_DAYS = 7
export const DEFAULT_KEEP_PREVIEWS = 100
export const LOCK_STALE_MS = 60 * 60 * 1000

/**
 * Only Chromium's disposable HTTP/GPU/shader caches are listed here. Local
 * Storage, IndexedDB, Session Storage, cookies, credentials, browser partitions
 * and app databases are intentionally excluded.
 */
export const BROWSER_CACHE_DIRECTORIES = [
  'Cache',
  'Code Cache',
  'GPUCache',
  'GPUPersistentCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GraphiteDawnCache',
]

export const LOCK_FILE_NAME = '.reclaim-space.lock'

export function defaultDesktopDataDir({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
} = {}) {
  if (env.LINKSENSE_DATA_DIR && path.isAbsolute(env.LINKSENSE_DATA_DIR)) {
    return path.resolve(env.LINKSENSE_DATA_DIR)
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'LinkSense')
  }
  if (platform === 'win32') {
    return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'LinkSense')
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'LinkSense')
}

export function parseReclaimArgs(argv) {
  const options = {
    apply: false,
    json: false,
    browserCache: true,
    dataDir: defaultDesktopDataDir(),
    minAgeDays: DEFAULT_MIN_AGE_DAYS,
    keepPreviews: DEFAULT_KEEP_PREVIEWS,
    help: false,
  }
  const readNumber = (name, raw) => {
    const value = Number(raw)
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
      throw new Error(`${name} must be a non-negative integer`)
    }
    return value
  }
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    if (argument === '--apply') options.apply = true
    else if (argument === '--json') options.json = true
    else if (argument === '--no-browser-cache') options.browserCache = false
    else if (argument === '--help' || argument === '-h') options.help = true
    else if (argument === '--data-dir') {
      const value = argv[++index]
      if (!value) throw new Error('--data-dir requires a path')
      options.dataDir = path.resolve(value)
    } else if (argument.startsWith('--data-dir=')) {
      options.dataDir = path.resolve(argument.slice('--data-dir='.length))
    } else if (argument === '--min-age-days') {
      options.minAgeDays = readNumber('--min-age-days', argv[++index])
    } else if (argument.startsWith('--min-age-days=')) {
      options.minAgeDays = readNumber('--min-age-days', argument.slice('--min-age-days='.length))
    } else if (argument === '--keep-previews') {
      options.keepPreviews = readNumber('--keep-previews', argv[++index])
    } else if (argument.startsWith('--keep-previews=')) {
      options.keepPreviews = readNumber('--keep-previews', argument.slice('--keep-previews='.length))
    } else {
      throw new Error(`Unknown argument: ${argument}`)
    }
  }
  return options
}

async function pathExists(target, followSymlink = true) {
  try {
    await (followSymlink ? access(target, constants.F_OK) : lstat(target))
    return true
  } catch {
    return false
  }
}

async function directorySize(target) {
  let info
  try {
    info = await lstat(target)
  } catch {
    return 0
  }
  if (info.isSymbolicLink()) return 0
  if (!info.isDirectory()) return info.size
  let total = 0
  let entries = []
  try {
    entries = await readdir(target, { withFileTypes: true })
  } catch {
    return total
  }
  for (const entry of entries) {
    const child = path.join(target, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) total += await directorySize(child)
    else {
      try {
        total += (await lstat(child)).size
      } catch {
        // A concurrent cache write can remove a file between readdir and stat.
      }
    }
  }
  return total
}

function withinDataDir(dataDir, candidate) {
  const root = path.resolve(dataDir)
  const resolved = path.resolve(candidate)
  return resolved === root || resolved.startsWith(root + path.sep)
}

export async function isAppRunning(dataDir) {
  const singletonPaths = ['SingletonLock', 'SingletonSocket'].map(name => path.join(dataDir, name))
  const values = await Promise.all(singletonPaths.map(value => pathExists(value, false)))
  return values.some(Boolean)
}

export async function buildReclaimPlan(dataDir, {
  now = Date.now(),
  minAgeDays = DEFAULT_MIN_AGE_DAYS,
  keepPreviews = DEFAULT_KEEP_PREVIEWS,
  browserCache = true,
} = {}) {
  const root = path.resolve(dataDir)
  let rootInfo
  try {
    rootInfo = await stat(root)
  } catch {
    return { dataDir: root, running: false, candidates: [], totalBytes: 0 }
  }
  if (!rootInfo.isDirectory()) {
    throw new Error(`Data directory is not a directory: ${root}`)
  }
  const running = await isAppRunning(root)
  const candidates = []
  if (browserCache) {
    for (const name of BROWSER_CACHE_DIRECTORIES) {
      const target = path.join(root, name)
      let info
      try {
        info = await lstat(target)
      } catch {
        continue
      }
      if (info.isSymbolicLink() || !info.isDirectory()) continue
      if (!withinDataDir(root, target)) continue
      candidates.push({
        kind: 'browser-cache',
        path: target,
        relativePath: name,
        bytes: await directorySize(target),
      })
    }
  }
  const previewRoot = path.join(root, 'cloud-preview')
  let previewInfo
  try {
    previewInfo = await lstat(previewRoot)
  } catch {
    previewInfo = null
  }
  if (previewInfo && !previewInfo.isSymbolicLink() && previewInfo.isDirectory()) {
    const entries = await readdir(previewRoot, { withFileTypes: true }).catch(() => [])
    const previews = await Promise.all(entries
      .filter(entry => entry.name.startsWith('preview-'))
      .map(async entry => {
        const target = path.join(previewRoot, entry.name)
        let info
        try {
          info = await lstat(target)
        } catch {
          return null
        }
        if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) return null
        return { target, name: entry.name, mtimeMs: info.mtimeMs }
      }))
    const maxAgeMs = Math.max(0, minAgeDays) * 24 * 60 * 60 * 1000
    const ordered = previews
      .filter(Boolean)
      .sort((left, right) => right.mtimeMs - left.mtimeMs)
    for (const [index, entry] of ordered.entries()) {
      if (index < keepPreviews && now - entry.mtimeMs <= maxAgeMs) continue
      if (!withinDataDir(root, entry.target)) continue
      candidates.push({
        kind: 'cloud-preview',
        path: entry.target,
        relativePath: path.join('cloud-preview', entry.name),
        bytes: await directorySize(entry.target),
        ageDays: Math.max(0, Math.round((now - entry.mtimeMs) / (24 * 60 * 60 * 1000))),
      })
    }
  }
  candidates.sort((left, right) => left.relativePath.localeCompare(right.relativePath))
  return {
    dataDir: root,
    running,
    candidates,
    totalBytes: candidates.reduce((sum, candidate) => sum + candidate.bytes, 0),
  }
}

async function acquireLock(dataDir, now) {
  const lockPath = path.join(dataDir, LOCK_FILE_NAME)
  const tryCreate = async () => {
    const handle = await open(lockPath, 'wx', 0o600)
    try {
      await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date(now).toISOString() }))
    } finally {
      await handle.close()
    }
  }
  try {
    await tryCreate()
    return lockPath
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
    const info = await lstat(lockPath).catch(() => null)
    if (!info || now - info.mtimeMs > LOCK_STALE_MS) {
      await rm(lockPath, { force: true }).catch(() => undefined)
      await tryCreate()
      return lockPath
    }
    const lockError = new Error(`Another reclaim-space run holds ${lockPath}`)
    lockError.code = 'RECLAIM_SPACE_LOCKED'
    throw lockError
  }
}

export async function reclaimDesktopSpace({
  dataDir = defaultDesktopDataDir(),
  apply = false,
  now = Date.now(),
  minAgeDays = DEFAULT_MIN_AGE_DAYS,
  keepPreviews = DEFAULT_KEEP_PREVIEWS,
  browserCache = true,
} = {}) {
  const plan = await buildReclaimPlan(dataDir, { now, minAgeDays, keepPreviews, browserCache })
  if (!apply) {
    return { ...plan, applied: [], failed: [], bytesFreed: 0, dryRun: true }
  }
  const root = plan.dataDir
  if (plan.running) {
    const error = new Error('LinkSense Desktop is running. Quit it before applying cleanup.')
    error.code = 'RECLAIM_SPACE_APP_RUNNING'
    throw error
  }
  let lockPath = null
  try {
    lockPath = await acquireLock(root, now)
    if (await isAppRunning(root)) {
      const error = new Error('LinkSense Desktop started during cleanup. Close it and retry.')
      error.code = 'RECLAIM_SPACE_APP_RUNNING'
      throw error
    }
    const applied = []
    const failed = []
    let bytesFreed = 0
    for (const candidate of plan.candidates) {
      if (!withinDataDir(root, candidate.path)) {
        failed.push({ relativePath: candidate.relativePath, error: 'PATH_OUTSIDE_DATA_DIR' })
        continue
      }
      try {
        const info = await lstat(candidate.path)
        if (info.isSymbolicLink()) {
          failed.push({ relativePath: candidate.relativePath, error: 'SYMLINK_SKIPPED' })
          continue
        }
        await rm(candidate.path, { recursive: true, force: true })
        applied.push({ relativePath: candidate.relativePath, bytes: candidate.bytes })
        bytesFreed += candidate.bytes
      } catch (error) {
        failed.push({ relativePath: candidate.relativePath, error: error?.code ?? String(error) })
      }
    }
    return { ...plan, applied, failed, bytesFreed, dryRun: false }
  } finally {
    if (lockPath) await rm(lockPath, { force: true }).catch(() => undefined)
  }
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`
}

function printHelp() {
  console.log(`Usage: node scripts/desktop-reclaim-space.mjs [options]

Safely preview or reclaim disposable LinkSense Desktop disk space.
Dry-run is the default. Quit LinkSense before using --apply.

Options:
  --data-dir PATH         Override app userData directory
  --apply                 Delete the reported candidates
  --min-age-days N        Keep cloud previews newer than N days (default ${DEFAULT_MIN_AGE_DAYS})
  --keep-previews N       Keep at least N newest cloud previews (default ${DEFAULT_KEEP_PREVIEWS})
  --no-browser-cache      Skip disposable Chromium HTTP/GPU caches
  --json                  Print machine-readable JSON
  --help                  Show this help`)
}

export async function runCli(argv = process.argv.slice(2)) {
  let options
  try {
    options = parseReclaimArgs(argv)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }
  if (options.help) {
    printHelp()
    return 0
  }
  try {
    const result = await reclaimDesktopSpace({
      dataDir: options.dataDir,
      apply: options.apply,
      minAgeDays: options.minAgeDays,
      keepPreviews: options.keepPreviews,
      browserCache: options.browserCache,
    })
    if (options.json) {
      console.log(JSON.stringify(result, null, 2))
    } else {
      console.log(`${result.dryRun ? 'Dry run' : 'Reclaimed'} — ${result.dataDir}`)
      if (result.running) console.log('LinkSense Desktop appears to be running (SingletonLock present).')
      if (result.candidates.length === 0) console.log('Nothing to reclaim.')
      for (const candidate of result.candidates) {
        console.log(`  [${candidate.kind}] ${candidate.relativePath} (${formatBytes(candidate.bytes)})`)
      }
      if (!result.dryRun) {
        console.log(`Freed ${formatBytes(result.bytesFreed)} from ${result.applied.length} item(s).`)
        if (result.failed.length) console.log(`${result.failed.length} item(s) could not be removed.`)
      } else if (result.candidates.length > 0) {
        console.log(`Would free ${formatBytes(result.totalBytes)}. Re-run with --apply after quitting LinkSense.`)
      }
    }
    return 0
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runCli()
}