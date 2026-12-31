// Opt-in synthetic fleet benchmark and gate for the desktop renderer.
// Runs against the real Thread component with a synthetic workspace/task/tab
// fleet, reports operation budgets as well as timings, and can compare against a
// saved baseline. Use --gate in hot-path CI/nightly jobs.
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron } from 'playwright'
import { build } from 'vite'
import tailwindcss from '@tailwindcss/vite'

function parseArgs(argv) {
  const options = {
    gate: false,
    compare: null,
    out: null,
    updates: 120,
    switches: 40,
    burst: 25,
    soakSeconds: 0,
    idleMs: 600,
  }
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]
    if (flag === '--gate') { options.gate = true; continue }
    const value = argv[index + 1]
    if (!value) throw new Error(`Missing value for ${flag}`)
    index++
    if (flag === '--compare') options.compare = value
    else if (flag === '--out') options.out = value
    else if (flag === '--updates') options.updates = Number(value)
    else if (flag === '--switches') options.switches = Number(value)
    else if (flag === '--burst') options.burst = Number(value)
    else if (flag === '--soak-seconds') options.soakSeconds = Number(value)
    else if (flag === '--idle-ms') options.idleMs = Number(value)
    else throw new Error(`Unknown argument: ${flag}`)
  }
  for (const key of ['updates', 'switches', 'burst', 'soakSeconds', 'idleMs']) {
    if (!Number.isFinite(options[key]) || options[key] < 0) throw new Error(`Invalid numeric option: ${key}`)
  }
  return options
}

function evaluateGate(result) {
  const failures = []
  const { idle, streaming, switching, burst } = result.scenarios
  if (idle.store.publications !== 0) failures.push(`idle publications must be 0 (got ${idle.store.publications})`)
  if (idle.store.wakeups !== 0) failures.push(`idle subscriber wakeups must be 0 (got ${idle.store.wakeups})`)
  if (idle.commits !== 0) failures.push(`idle thread commits must be 0 (got ${idle.commits})`)
  if (idle.store.noopPublications !== 0) failures.push('idle no-op publications must be 0')
  if (streaming.store.noopPublications !== 0) failures.push('streaming no-op publications must be 0')
  if (streaming.store.wakeups > streaming.updates + 3) {
    failures.push(`streaming wakeups ${streaming.store.wakeups} exceed update budget ${streaming.updates + 3}`)
  }
  if (streaming.store.publications > streaming.updates + 3) {
    failures.push(`streaming publications ${streaming.store.publications} exceed update budget ${streaming.updates + 3}`)
  }
  if (streaming.commits > streaming.updates * 2 + 4) {
    failures.push(`streaming commits ${streaming.commits} exceed commit budget ${streaming.updates * 2 + 4}`)
  }
  if (streaming.p95CommitMs > 34) failures.push(`streaming p95 commit ${streaming.p95CommitMs}ms exceeds 34ms`)
  if (streaming.maxCommitMs > 150) failures.push(`streaming max commit ${streaming.maxCommitMs}ms exceeds 150ms`)
  if (switching.averageSwitchMs > 80) failures.push(`average switch ${switching.averageSwitchMs}ms exceeds 80ms`)
  if (switching.store.wakeups > switching.switches * 2) {
    failures.push(`switch wakeups ${switching.store.wakeups} exceed budget ${switching.switches * 2}`)
  }
  if (burst.success !== burst.tasks) failures.push(`burst only rendered ${burst.success}/${burst.tasks} tasks`)
  if (burst.durationMs > burst.tasks * 250) {
    failures.push(`burst took ${burst.durationMs}ms for ${burst.tasks} tasks`)
  }
  if (result.soak?.heapGrowthMb != null && result.soak.heapGrowthMb > 96) {
    failures.push(`soak heap grew ${result.soak.heapGrowthMb}MB (budget 96MB)`)
  }
  return { pass: failures.length === 0, failures }
}

function compareBaseline(result, baseline) {
  if (!baseline?.scenarios) return { available: false, regressions: [] }
  const regressions = []
  const check = (label, current, previous, tolerance = 0.25, floor = 2) => {
    if (typeof current !== 'number' || typeof previous !== 'number') return
    if (current > previous * (1 + tolerance) + floor) {
      regressions.push(`${label}: ${current} vs baseline ${previous}`)
    }
  }
  check('streaming wakeups', result.scenarios.streaming.store.wakeups, baseline.scenarios.streaming?.store?.wakeups)
  check('streaming publications', result.scenarios.streaming.store.publications, baseline.scenarios.streaming?.store?.publications)
  check('streaming commits', result.scenarios.streaming.commits, baseline.scenarios.streaming?.commits)
  check('streaming p95 ms', result.scenarios.streaming.p95CommitMs, baseline.scenarios.streaming?.p95CommitMs, 0.5, 4)
  check('switch average ms', result.scenarios.switching.averageSwitchMs, baseline.scenarios.switching?.averageSwitchMs, 0.5, 5)
  check('burst ms', result.scenarios.burst.durationMs, baseline.scenarios.burst?.durationMs, 0.5, 200)
  return { available: true, regressions }
}

const options = parseArgs(process.argv.slice(2))
const directory = await mkdtemp(join(tmpdir(), 'linksense-fleet-bench-'))
const entry = join(directory, 'main.cjs')
const root = join(import.meta.dirname, '..', 'test')
let app
try {
  process.env.NODE_ENV = 'development'
  await build({
    mode: 'development',
    define: { __OPPO_SANS_LICENSE__: 'null', 'process.env.NODE_ENV': '"development"' },
    configFile: false,
    logLevel: 'error',
    root,
    base: './',
    plugins: [tailwindcss()],
    resolve: { alias: { '@': join(import.meta.dirname, '..', 'src', 'renderer', 'src') } },
    build: {
      outDir: directory,
      minify: false,
      rollupOptions: { input: join(root, 'fleet-benchmark.html') },
    },
  })
  await writeFile(entry, `
    const { app, BrowserWindow } = require('electron')
    app.setPath('userData', __dirname)
    app.whenReady().then(() => new BrowserWindow({
      width: 1440, height: 900, show: false,
      webPreferences: { backgroundThrottling: false }
    }).loadFile(__dirname + '/fleet-benchmark.html'))
  `)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  app = await _electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: [entry],
    env,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(120_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.waitForLoadState()
  await page.waitForFunction(() => window.__fleet?.ready === true)

  const idle = await page.evaluate(ms => window.__fleet.idle(ms), options.idleMs)
  const streaming = await page.evaluate(updates => window.__fleet.stream(updates), options.updates)
  const switching = await page.evaluate(switches => window.__fleet.switch(switches), options.switches)
  const burst = await page.evaluate(count => window.__fleet.burst(count), options.burst)

  let soak = null
  if (options.soakSeconds > 0) {
    const startHeap = await page.evaluate(() => window.__fleet.snapshot().heapMb)
    const started = Date.now()
    let cycles = 0
    while (Date.now() - started < options.soakSeconds * 1000) {
      await page.evaluate(() => window.__fleet.stream(20))
      await page.evaluate(() => window.__fleet.switch(8))
      cycles += 1
    }
    const endHeap = await page.evaluate(() => window.__fleet.snapshot().heapMb)
    soak = {
      seconds: options.soakSeconds,
      cycles,
      startHeapMb: startHeap,
      endHeapMb: endHeap,
      heapGrowthMb: startHeap != null && endHeap != null ? Number((endHeap - startHeap).toFixed(2)) : null,
    }
  }

  if (errors.length) throw new Error(errors.join('\n'))
  const result = {
    version: 1,
    config: await page.evaluate(() => window.__fleet.snapshot().config),
    scenarios: { idle, streaming, switching, burst },
    soak,
  }
  let baseline = null
  if (options.compare) {
    try {
      baseline = JSON.parse(await readFile(options.compare, 'utf8'))
    } catch (error) {
      throw new Error(`Unable to read baseline ${options.compare}: ${error.message}`)
    }
  }
  const comparison = compareBaseline(result, baseline)
  const gate = options.gate ? evaluateGate(result) : null
  const regressed = comparison.regressions.length > 0
  const summary = {
    ...result,
    comparison,
    ...(gate ? { gate: { ...gate, pass: gate.pass && !regressed } } : {}),
  }
  if (options.out) await writeFile(options.out, JSON.stringify(summary, null, 2))
  console.log(JSON.stringify(summary, null, 2))
  if (gate && (!gate.pass || regressed)) process.exitCode = 1
} finally {
  await app?.close().catch(() => undefined)
  await rm(directory, { recursive: true, force: true })
}