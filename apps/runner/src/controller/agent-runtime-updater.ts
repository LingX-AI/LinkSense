import { lstat, mkdir } from "node:fs/promises"
import path from "node:path"
import { isDeepStrictEqual } from "node:util"

import { AGENT_RUNTIME_VERSION } from "@linksense/ai-adapter/versions"
import {
  agentRuntimeStatusSchema,
  compareAgentRuntimeVersions,
  signedAgentRuntimeSchema,
  type AgentRuntimeAction,
  type AgentRuntimeCatalog,
  type AgentRuntimeStatus,
  type AgentRuntimeVersion,
} from "@linksense/shared"
import lockfile from "proper-lockfile"
import type { Logger } from "pino"
import { z } from "zod"

import type { RunnerConfig } from "../config.js"
import { DockerEngineClient } from "../docker/engine-client.js"
import { readPrivateRegularFile, writeSharedRegularFileAtomically } from "../workspace/filesystem.js"
import {
  fetchRuntimeCatalog,
  IncompatibleRuntime,
  installedRuntimeSchema,
  InvalidRuntimeSignature,
  RuntimeImages,
  runtimePublicKey,
  type InstalledRuntime,
} from "./agent-runtime-images.js"
import type { WorkerManager } from "./worker-manager.js"

const checkInterval = 6 * 60 * 60_000
const retryInterval = 5 * 60_000
const stateLimit = 256 * 1024
const stateSchema = z.strictObject({
  base: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  current: installedRuntimeSchema,
  previous: installedRuntimeSchema.nullable(),
  latest: signedAgentRuntimeSchema.nullable(),
  checked_at: agentRuntimeStatusSchema.shape.checked_at,
  auto_check: z.boolean(),
  auto_install: z.boolean(),
  pending: z.strictObject({
    action: z.enum(["install", "rollback"]),
    stage: z.enum(["prepare", "drain"]),
  }).nullable(),
  error: agentRuntimeStatusSchema.shape.error,
  history: agentRuntimeStatusSchema.shape.history,
})
type State = z.infer<typeof stateSchema>
type UpdateError = NonNullable<AgentRuntimeStatus["error"]>
type Workers = Pick<WorkerManager, "configureRuntimeImages" | "verifyRuntimeImage" | "drainRuntimeWorkers">
type CatalogReader = (refresh: boolean, signal: AbortSignal) => Promise<AgentRuntimeCatalog>

function initialState(base: string): State {
  return {
    base, current: "bundled", previous: null, latest: null, checked_at: null,
    auto_check: true, auto_install: false, pending: null, error: null, history: [],
  }
}

export function bundledAgentRuntime(): AgentRuntimeStatus {
  return {
    supported: false, current: AGENT_RUNTIME_VERSION, previous: null, latest: null,
    target: null, remaining_workers: 0, auto_check: false, auto_install: false,
    checked_at: null, phase: "idle", error: null, history: [],
  }
}

export function createAgentRuntimeUpdater(config: RunnerConfig, workers: Workers, logger: Pick<Logger, "warn">): AgentRuntimeUpdater | undefined {
  const key = config.LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY
  const revision = config.LINKSENSE_WORKER_IMAGE_REVISION
  if (config.LINKSENSE_WORKER_PROVIDER !== "docker" || !key ||
      !/^sha256:[a-f0-9]{64}$/u.test(revision) || !config.LINKSENSE_WORKER_IMAGE.endsWith(`@${revision}`)) {
    return undefined
  }
  const images = new RuntimeImages(
    { image: config.LINKSENSE_WORKER_IMAGE, revision },
    runtimePublicKey(key),
    new DockerEngineClient(config.LINKSENSE_DOCKER_SOCKET_PATH, config.LINKSENSE_DOCKER_API_VERSION),
  )
  return new AgentRuntimeUpdater(config.LINKSENSE_USER_DATA_ROOT, images, workers,
    (refresh, signal) => fetchRuntimeCatalog(config, refresh, signal), logger)
}

// A single Controller owns the Docker socket for a storage domain. Persist the
// switch before admitting new workers, so discovery after a crash can recognize
// both authorized contracts until the very last old worker is gone.
export class AgentRuntimeUpdater {
  private state: State
  private readonly directory: string
  private readonly file: string
  private unlock: (() => Promise<void>) | undefined
  private readonly shutdown = new AbortController()
  private timer: NodeJS.Timeout | undefined
  private task: Promise<void> | undefined
  private progress: "checking" | "downloading" | "verifying" | undefined
  private remaining = 0
  private storageFailed = false

  constructor(
    root: string,
    private readonly images: RuntimeImages,
    private readonly workers: Workers,
    private readonly readCatalog: CatalogReader,
    private readonly logger: Pick<Logger, "warn">,
  ) {
    this.directory = path.join(root, ".agent-runtime")
    this.file = path.join(this.directory, "state.json")
    this.state = initialState(images.bundled.revision)
  }

  async restore(): Promise<void> {
    if (!(await lstat(path.dirname(this.directory))).isDirectory()) throw new Error("Invalid user root")
    await mkdir(this.directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error
    })
    const directory = await lstat(this.directory)
    if (!directory.isDirectory() || directory.uid !== process.getuid?.() || (directory.mode & 0o777) !== 0o700) {
      throw new Error("Invalid Agent Runtime state directory")
    }
    this.unlock = await lockfile.lock(this.directory, {
      realpath: false,
      stale: 15_000,
      // A crashed controller can leave its heartbeat behind for one lease.
      retries: { retries: 16, factor: 1, minTimeout: 1_000, maxTimeout: 1_000 },
    })
    try {
      const data = await readPrivateRegularFile(this.file, stateLimit)
      if (!data) return
      const stored = stateSchema.parse(JSON.parse(data))
      if (stored.base !== this.state.base) {
        // A product upgrade supplies a new verified base. A repair with the
        // same base digest instead restores the independent installation.
        await this.persist({ auto_check: stored.auto_check, auto_install: stored.auto_install, history: stored.history })
        return
      }
      this.state = stored
      const current = await this.images.restore(stored.current, this.shutdown.signal)
      if (current !== stored.current) await this.persist({ current })
      if (stored.previous) this.images.reference(stored.previous)
      if (stored.latest) this.images.verify(stored.latest)
      this.configure()
    } catch (error) {
      await this.close()
      throw error
    }
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => this.tick(), 10_000)
    this.timer.unref()
    if (this.state.pending) this.tick()
  }

  async close(): Promise<void> {
    this.shutdown.abort()
    clearInterval(this.timer)
    await this.task
    await this.unlock?.()
    this.unlock = undefined
  }

  private version(slot: InstalledRuntime): AgentRuntimeVersion {
    if (slot === "bundled") return AGENT_RUNTIME_VERSION
    const { version, components } = this.images.verify(slot.signed)
    return { version, components }
  }

  private configure(): void {
    const { current, previous, pending } = this.state
    this.workers.configureRuntimeImages(
      this.images.reference(current),
      pending?.stage === "drain" && previous ? this.images.reference(previous) : undefined,
      current === "bundled" ? undefined : this.version(current),
    )
  }

  status(): AgentRuntimeStatus {
    const state = this.state
    const current = this.version(state.current)
    const prior = state.previous && this.version(state.previous)
    const previous = prior && compareAgentRuntimeVersions(prior.version, current.version) < 0 ? prior : null
    const release = state.latest && this.images.verify(state.latest)
    const trusted = state.error !== "invalid_signature" && state.error !== "incompatible"
    const latest = trusted && release && compareAgentRuntimeVersions(release.version, current.version) > 0
      ? { version: release.version, components: release.components, notes: release.notes, published_at: release.published_at }
      : null
    const error = this.storageFailed ? "storage_failed" : state.error
    const draining = state.pending?.stage === "drain"
    const candidate = state.pending?.action === "rollback" ? previous : latest
    const target = draining ? current : state.pending ? candidate : null
    return {
      supported: true, current, previous, latest, error,
      phase: this.progress ?? (draining ? "draining" : state.pending ? "downloading" : error ? "failed" : "idle"),
      target: target && { version: target.version, components: target.components },
      remaining_workers: this.remaining,
      checked_at: state.checked_at, auto_check: state.auto_check, auto_install: state.auto_install,
      history: state.history,
    }
  }

  async execute(command: AgentRuntimeAction): Promise<AgentRuntimeStatus | null> {
    if (this.task || this.state.pending || this.shutdown.signal.aborted) return null
    if (command.action === "check") {
      this.run(() => this.check(true))
      return this.status()
    }
    if (command.action === "preferences") {
      this.run(() => this.persist({ auto_check: command.auto_check, auto_install: command.auto_install }))
    } else {
      const status = this.status()
      const candidate = command.action === "install" ? status.latest : status.previous
      if (!candidate || candidate.version !== command.version) return null
      this.run(() => this.persist({ pending: { action: command.action, stage: "prepare" }, error: null }))
    }
    await this.task
    this.tick()
    return this.status()
  }

  private tick(): void {
    if (this.task || this.shutdown.signal.aborted) return
    if (this.storageFailed) {
      // Retry an interrupted filesystem commit before resuming a pending operation.
      this.run(() => this.persist({}))
      return
    }
    if (this.state.pending) {
      this.run(() => this.advance())
      return
    }
    const { auto_check, checked_at, error } = this.state
    const elapsed = checked_at ? Date.now() - Date.parse(checked_at) : Infinity
    const retry = error === "check_failed" || error === "invalid_signature"
    if (auto_check && elapsed >= (retry ? retryInterval : checkInterval)) {
      this.run(() => this.check(false))
    }
  }

  private run(operation: () => Promise<void>): void {
    this.task = operation().catch(() => {
      // If committing a transition fails, leave both images available for
      // reconciliation and never publish a new in-memory placement.
      this.storageFailed = true
      this.logger.warn("Agent Runtime state could not be committed")
    }).finally(() => {
      this.task = undefined
      this.progress = undefined
    })
  }

  private async persist(changes: Partial<State>): Promise<void> {
    const next = stateSchema.parse({ ...this.state, ...changes })
    await writeSharedRegularFileAtomically(this.file, JSON.stringify(next), 0o600, undefined, stateLimit)
    this.state = next
    this.storageFailed = false
  }

  private async check(refresh: boolean): Promise<void> {
    this.progress = "checking"
    const checked_at = new Date().toISOString()
    let latest: State["latest"] = null
    try {
      const catalog = await this.readCatalog(refresh, this.shutdown.signal)
      if (catalog) {
        const manifest = this.images.verify(catalog.signed)
        if (catalog.version !== manifest.version) throw new InvalidRuntimeSignature()
        const existing = this.state.latest && this.images.verify(this.state.latest)
        if (existing && (compareAgentRuntimeVersions(manifest.version, existing.version) < 0 ||
          (manifest.version === existing.version && !isDeepStrictEqual(manifest, existing)))) {
          throw new InvalidRuntimeSignature()
        }
        latest = catalog.signed
      } else if (this.state.latest) {
        throw new Error("Previously signed release missing from catalog")
      }
    } catch (error) {
      if (this.shutdown.signal.aborted) return
      const reason = error instanceof InvalidRuntimeSignature ? "invalid_signature"
        : error instanceof IncompatibleRuntime ? "incompatible" : "check_failed"
      await this.persist({ checked_at, error: reason })
      return
    }
    await this.persist({ checked_at, latest, error: null })
    if (!refresh && this.state.auto_install && this.status().latest) {
      await this.persist({ pending: { action: "install", stage: "prepare" } })
      await this.advance()
    }
  }

  private async advance(): Promise<void> {
    const { pending, current, previous, latest } = this.state
    if (!pending) return
    if (pending.stage === "drain") return this.drain()
    const rollback = pending.action === "rollback"
    const signal = this.shutdown.signal
    this.progress = "downloading"
    let candidate: InstalledRuntime | undefined
    let error: UpdateError = "download_failed"
    try {
      // Reinstalling after a rollback can select the previous image again.
      // Keep its ownership record and never evict the image just promoted.
      if (previous && (rollback || (previous !== "bundled" && previous.signed.manifest === latest?.manifest))) {
        candidate = await this.images.restore(previous, signal)
      } else if (!rollback && latest) {
        candidate = await this.images.download(latest, signal)
      }
      if (!candidate) throw new Error("Missing Agent Runtime target")
      signal.throwIfAborted()
      this.progress = "verifying"
      error = "verification_failed"
      await this.workers.verifyRuntimeImage(this.images.reference(candidate), this.version(candidate))
    } catch {
      if (signal.aborted) return
      if (candidate && candidate !== previous && !rollback) await this.discard(candidate)
      await this.persist({ pending: null, error })
      return
    }
    if (signal.aborted) return
    await this.persist({
      current: candidate, previous: current,
      auto_install: !rollback && this.state.auto_install,
      pending: { action: pending.action, stage: "drain" }, error: null,
    })
    this.configure()
    this.progress = undefined
    if (previous && this.images.reference(previous).revision !== this.images.reference(candidate).revision) {
      await this.discard(previous)
    }
    await this.drain()
  }

  private async drain(): Promise<void> {
    const { pending, current } = this.state
    if (!pending) return
    try {
      this.remaining = await this.workers.drainRuntimeWorkers()
    } catch {
      if (this.state.error !== "drain_failed") await this.persist({ error: "drain_failed" })
      return
    }
    if (this.remaining) {
      if (this.state.error) await this.persist({ error: null })
      return
    }
    const record = { action: pending.action, version: this.version(current).version, at: new Date().toISOString() }
    await this.persist({ pending: null, history: [record, ...this.state.history].slice(0, 20), error: null })
    this.configure()
  }

  private async discard(slot: InstalledRuntime): Promise<void> {
    try {
      await this.images.discard(slot)
    } catch {
      this.logger.warn("Unused Agent Runtime image retained by Docker")
    }
  }
}
