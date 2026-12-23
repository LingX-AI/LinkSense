import {
  chmod,
  chown,
  lstat,
  mkdir,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises"
import path from "node:path"
import { isDeepStrictEqual } from "node:util"

import type { Logger } from "pino"
import { AGENT_RUNTIME_VERSION } from "@linksense/ai-adapter/versions"
import { IncompatibleRuntime, InvalidRuntimeSignature } from "./agent-runtime-images.js"
import { runtimeHarnesses, type AgentPackages } from "./agent-packages.js"
import { z } from "zod"

import {
  agentRuntimeVersionSchema,
  aiHarnessCapabilities,
  aiHarnessKindSchema,
  DEFAULT_AI_HARNESS,
  PUBLIC_KNOWLEDGE_AI_HARNESS,
  isWindowsHostDevelopment,
  codexModelReasoningCatalogSchema,
  runtimeAiHarnessHeader,
  runtimeBindingOwnerHeader,
  runtimeBindingEpochHeader,
  runtimeWorkspaceHeader,
  runtimeEnvironmentPath,
  userWorkspacePathSchema,
  linksenseRuntimeIdentity,
  managedProjectionProbeContents,
  managedProjectionProbeFileName,
  workspacePermissionPolicy,
  WORKER_HTTP_REQUEST_TIMEOUT_MS,
  type AgentRuntimeVersion,
  type AgentPackageProgress,
  type AgentPackageFailure,
  type AiHarnessKind,
  type CodexModelReasoningCatalog,
} from "@linksense/shared"

import { HARNESS_DISCOVERY_TTL_MS } from "../agent-package-mount.js"
import type { RunnerConfig } from "../config.js"
import {
  controllerInstanceKey,
  ownerStorageKey,
  ownerWorkerSecret,
} from "./storage-key.js"
import type {
  WorkerHttpResponse,
  WorkerTransport,
} from "./worker-http-client.js"
import { TURN_START_CONTRACT_VERSION } from "../turn-start-contract.js"
import { prepareConversationControl } from "../workspace/workspace-manager.js"
import {
  userRuntimeDirectories,
  userRuntimePaths,
} from "../user-runtime.js"
import {
  repairWorkspacePermissionsOnce,
  workspacePermissionMarkerName,
} from "./workspace-permission-repair.js"
import {
  assertManagedProjectionBoundary,
  repairRootOwnedManagedProjectionBoundary,
} from "../workspace/shared-access-probe.js"
import {
  removeConversationRuntimeDirectories,
  RuntimeCleanupError,
} from "../runtime-cleanup.js"
import type {
  WorkerImage,
  WorkerInstance,
  WorkerOwnerPaths,
  WorkerProvider,
} from "./worker-provider.js"
import {
  isNodeError,
  probeWorkerName,
  safeChildPath,
  workerName,
} from "./worker-provider-utils.js"
import { measureWorkerStage, type WorkerRequestTrace } from "./worker-lifecycle.js"

const STARTUP_PROBE_OWNER_ID = "00000000-0000-7000-8000-000000000000"
// Docker Desktop may keep nested bind mounts busy for several seconds after
// container removal has completed. Keep this bounded below the controller
// startup timeout while allowing the mount release to converge.
const USER_DIRECTORY_REMOVAL_ATTEMPTS = 120
const RETRYABLE_DIRECTORY_REMOVAL_CODES = new Set([
  "EACCES",
  "EBUSY",
  "ENOTEMPTY",
  "EPERM",
])
const ownerIdSchema = z.uuid()
const workerStateSchema = z
  .object({
    available_ai_harnesses: z.array(aiHarnessKindSchema).optional(),
    turn_start_contract_version: z.literal(TURN_START_CONTRACT_VERSION),
    status: z.enum(["available", "unavailable"]),
    checked_at: z.string(),
    workspace: z.object({
      status: z.enum(["available", "unavailable"]),
      reason_code: z.string().nullable(),
      checked_at: z.string(),
    }),
    codex_home: z.object({
      status: z.enum(["available", "unavailable"]),
      reason_code: z.string().nullable(),
      checked_at: z.string(),
    }),
    running_turns: z.number().int().nonnegative(),
    user_processes: z.number().int().nonnegative(),
    app_server_processes: z.number().int().nonnegative(),
    model_catalog: codexModelReasoningCatalogSchema.optional(),
  })
  .passthrough()

export type WorkerHealth = z.infer<typeof workerStateSchema>

type ManagedWorker = WorkerInstance & {
  lastUsedAt: number
  activeRequests: number
  requestSequence: number
  cleanupPending: boolean
}

type TaskOwnedDirectoryPreparationDependencies = {
  mkdir: typeof mkdir
  assertSafeDirectory: typeof assertSafeDirectory
  chown: typeof chown
  chmod: typeof chmod
}

type RuntimeIdentities = {
  apiUid: number
  taskUid: number
  sharedGid: number
}

type PackagePreparationProgress = {
  phase: "resolving" | "downloading" | "verifying"
  downloaded_bytes: number
  total_bytes: number | null
  bytes_per_second: number
}

type HarnessProbe = "all" | readonly AiHarnessKind[]

const taskOwnedDirectoryPreparationDependencies: TaskOwnedDirectoryPreparationDependencies = {
  mkdir,
  assertSafeDirectory,
  chown,
  chmod,
}

export class WorkerManager {
  private get runtimeIdentities(): RuntimeIdentities | null {
    const identity = this.provider.capabilities.workspaceIdentity
    if (!identity && (this.provider.kind !== "local-process" || !isWindowsHostDevelopment())) {
      throw new Error("worker provider requires a workspace identity")
    }
    return identity
  }
  private readonly workers = new Map<string, ManagedWorker>()
  private readonly locks = new Map<string, Promise<void>>()
  private idleTimer: NodeJS.Timeout | undefined
  private runtimeProbeCheckedAt: string | undefined
  private codexCheckedAt: string | undefined
  private runtimeModelCatalog: CodexModelReasoningCatalog | undefined
  private availableHarnesses: AiHarnessKind[] = []
  private harnessAvailabilityProbe: Promise<void> | undefined
  private discoveryExpires = 0
  private runtimeRevision: string | undefined
  private expectedRuntime: AgentRuntimeVersion | undefined
  private readonly preparationErrors = new Map<AiHarnessKind, AgentPackageFailure>()
  private readonly preparations = new Map<AiHarnessKind, Promise<void>>()
  private readonly preparationProgress = new Map<AiHarnessKind, PackagePreparationProgress>()
  private verifiedRuntime: { revision: string; health: WorkerHealth } | undefined
  private readonly startingRevisions = new Map<string, string>()

  constructor(
    private readonly config: RunnerConfig,
    private readonly provider: WorkerProvider,
    private readonly transport: WorkerTransport,
    private readonly logger: Logger,
    private readonly options: {
      packages?: Pick<AgentPackages, "open" | "installed" | "ensure" | "close">
      assertUserDataRoot?: () => Promise<void>
      prepareUserDirectories?: (ownerId: string) => Promise<void>
      assertManagedProjection?: (ownerId: string) => Promise<void>
      repairExistingUserDirectories?: () => Promise<void>
      removeUserDirectories?: (ownerId: string) => Promise<void>
      probeWorkerRuntime?: () => Promise<void>
    } = {},
  ) {}

  /** Called before discovery on restart, or after persisting a verified promotion. */
  configureRuntimeImages(current: WorkerImage, draining?: WorkerImage, expected?: AgentRuntimeVersion): void {
    if (!this.provider.configureRuntimeImages) throw new Error("Runtime updates require a Docker worker")
    this.provider.configureRuntimeImages(this.options.packages
      ? { ...current, packageVersion: (expected ?? AGENT_RUNTIME_VERSION).version }
      : current, draining)
    this.runtimeRevision = current.revision
    this.expectedRuntime = expected
    if (this.verifiedRuntime?.revision === current.revision) {
      this.cacheProbe(this.verifiedRuntime.health, true)
      this.verifiedRuntime = undefined
    }
  }

  async verifyRuntimeImage(candidate: WorkerImage, expected: AgentRuntimeVersion): Promise<void> {
    if (!this.provider.configureRuntimeImages) throw new Error("Runtime updates require a Docker worker")
    this.verifiedRuntime = undefined
    const packages = this.options.packages
    const required = packages ? await packages.installed(this.activeRuntime) : runtimeHarnesses(expected)
    if (packages) {
      await packages.open(expected)
      for (const kind of required) await packages.ensure(expected, kind)
    }
    const image = packages ? { ...candidate, packageVersion: expected.version } : candidate
    const health = await this.probeWorkerRuntime("all", image, expected)
    assertRuntimeHealth(health, expected, required)
    this.verifiedRuntime = { revision: candidate.revision, health }
  }

  /** Retire idle workers without leaving an untracked acquisition across a cutover. */
  async drainRuntimeWorkers(): Promise<number> {
    const revision = this.runtimeRevision
    if (!revision) throw new Error("Runtime images have not been configured")
    const draining = () => [...this.workers.values()].filter(worker =>
      worker.imageRevision !== revision && worker.ownerId !== STARTUP_PROBE_OWNER_ID,
    )
    await runWithConcurrency(
      draining().map(worker => () => this.sweepWorker(worker, Date.now(), 0)),
      Math.min(4, this.config.LINKSENSE_MAX_CONCURRENT_CONVERSATIONS),
    )
    const pending = new Set(draining().map(worker => worker.storageKey))
    for (const [key, started] of this.startingRevisions) {
      if (started !== revision) pending.add(key)
    }
    return pending.size
  }

  async initialize(): Promise<void> {
    this.runtimeProbeCheckedAt = undefined
    this.codexCheckedAt = undefined
    this.runtimeModelCatalog = undefined
    this.availableHarnesses = []
    this.harnessAvailabilityProbe = undefined
    await this.assertInfrastructure()
    const packages = this.options.packages
    await packages?.open(this.activeRuntime)
    if (this.options.repairExistingUserDirectories) {
      await this.options.repairExistingUserDirectories()
    } else if (!this.options.prepareUserDirectories) {
      await this.prepareExistingUserDirectories()
    }
    const discoveredWorkers = await this.provider.discover()
    const tasks = discoveredWorkers.map(
      (discovered): (() => Promise<void>) => async () => {
        const worker: ManagedWorker = {
          ...discovered,
          lastUsedAt: Date.now(),
          activeRequests: 0,
          requestSequence: 0,
          cleanupPending: false,
        }
        try {
          if (this.options.prepareUserDirectories) {
            await this.options.prepareUserDirectories(worker.ownerId)
          } else {
            await this.prepareUserDirectories(worker.ownerId, worker.serviceSessionId)
          }
          await this.assertUserManagedProjection(worker.ownerId, worker.serviceSessionId)
          await this.provider.prepareOwnerFilesystem(
            this.userDirectories(worker.ownerId, worker.serviceSessionId),
          )
          if (worker.state !== "running") {
            Object.assign(worker, await this.provider.resume(worker))
          }
          await this.waitUntilStateReady(worker)
          this.workers.set(worker.storageKey, worker)
        } catch (error) {
          // A recovered worker can still be processing a turn, even when its
          // state endpoint is temporarily unreachable after a controller restart.
          if (this.runtimeRevision && worker.state === "running") throw error
          this.workers.set(worker.storageKey, worker)
          await this.releaseManagedWorker(worker)
        }
      },
    )
    await runWithConcurrency(
      tasks,
      Math.min(20, this.config.LINKSENSE_MAX_CONCURRENT_CONVERSATIONS),
    )
    const startup = await this.probeWorkerRuntime()
    if (packages || this.expectedRuntime) assertRuntimeHealth(startup, this.activeRuntime, [])
    this.cacheProbe(startup, false)
  }

  private get activeRuntime(): AgentRuntimeVersion {
    return this.expectedRuntime ?? AGENT_RUNTIME_VERSION
  }

  private get downloadable(): readonly AiHarnessKind[] {
    if (this.options.packages) return runtimeHarnesses(this.activeRuntime)
    return this.provider.prepareHostDsh ? ["dsh"] : []
  }

  // The deployment has a single Controller with an exclusive runtime lock.
  // Readiness is recovered from a real Worker probe after every restart.
  prepareAgentPackage(kind: AiHarnessKind, start: boolean): AgentPackageProgress {
    if (this.availableHarnesses.includes(kind)) return { status: "ready" }
    if (this.preparations.has(kind)) return this.preparationStatus(kind)
    if (!start || !this.downloadable.includes(kind)) {
      return { status: "failed", error: this.preparationErrors.get(kind) ?? "download_failed" }
    }
    this.preparationProgress.set(kind, {
      phase: "resolving",
      downloaded_bytes: 0,
      total_bytes: null,
      bytes_per_second: 0,
    })
    void this.prepareHarness(kind).catch(() => this.logger.warn({ harness: kind }, "Agent package preparation failed"))
    return this.preparationStatus(kind)
  }

  private preparationStatus(kind: AiHarnessKind): AgentPackageProgress {
    const progress = this.preparationProgress.get(kind)
    return progress
      ? { status: "preparing", ...progress }
      : { status: "preparing" }
  }

  private async prepareHarness(kind: AiHarnessKind): Promise<void> {
    const packages = this.options.packages
    const runtime = this.activeRuntime
    if (packages && runtime.components.runtimes[kind] === undefined) {
      throw new IncompatibleRuntime("Agent is unavailable in this runtime")
    }
    if (!this.downloadable.includes(kind)) return
    if (this.availableHarnesses.includes(kind)) {
      if (!packages) return
      const installed = await this.discoverPackages(runtime, kind)
      if (this.activeRuntime !== runtime) throw new Error("Agent runtime changed during preparation")
      if (installed.includes(kind)) return
      this.recordHarness(kind, false)
    }
    const pending = this.preparations.get(kind)
    if (pending) return pending
    this.preparationErrors.delete(kind)
    let failure: AgentPackageFailure = "download_failed"
    const prepare = async () => {
      if (packages) {
        await packages.ensure(runtime, kind, (progress) => {
          this.preparationProgress.set(kind, progress)
        })
      } else if (kind === "dsh" && this.provider.prepareHostDsh) {
        await this.provider.prepareHostDsh()
      }
      const total = this.preparationProgress.get(kind)?.total_bytes ?? null
      this.preparationProgress.set(kind, {
        phase: "verifying",
        downloaded_bytes: total ?? 0,
        total_bytes: total,
        bytes_per_second: 0,
      })
      failure = "verification_failed"
      const health = await this.probeWorkerRuntime(kind, undefined, runtime)
      assertRuntimeHealth(health, runtime, [kind])
      if (this.activeRuntime !== runtime) throw new Error("Agent runtime changed during preparation")
      this.recordHarness(kind, true)
    }
    const operation = prepare().catch((error: unknown) => {
      this.preparationErrors.set(kind, error instanceof InvalidRuntimeSignature ? "invalid_signature"
        : error instanceof IncompatibleRuntime ? "incompatible" : failure)
      throw error
    }).finally(() => {
      this.preparations.delete(kind)
      this.preparationProgress.delete(kind)
    })
    this.preparations.set(kind, operation)
    await operation
  }

  private cacheProbe(startup: WorkerHealth | undefined, checkedAll: boolean): void {
    this.runtimeModelCatalog = startup?.model_catalog
    this.availableHarnesses = startup?.available_ai_harnesses ?? []
    this.runtimeProbeCheckedAt = new Date().toISOString()
    this.codexCheckedAt = checkedAll || this.availableHarnesses.includes("codex") ? this.runtimeProbeCheckedAt : undefined
    this.harnessAvailabilityProbe = checkedAll ? Promise.resolve() : undefined
    this.discoveryExpires = checkedAll ? Date.now() + HARNESS_DISCOVERY_TTL_MS : 0
  }

  private recordHarness(kind: AiHarnessKind, available: boolean): void {
    if (kind === "codex") this.codexCheckedAt = new Date().toISOString()
    this.availableHarnesses = aiHarnessKindSchema.options.filter(agent =>
      agent === kind ? available : this.availableHarnesses.includes(agent))
  }

  startIdleReaper(): void {
    if (this.idleTimer) return
    const intervalMs = Math.max(
      1_000,
      Math.min(this.config.LINKSENSE_WORKER_IDLE_TTL_SECONDS * 500, 30_000),
    )
    this.idleTimer = setInterval(() => {
      void this.sweepIdleWorkers().catch((error: unknown) => {
        this.logger.warn(
          { errorClass: error instanceof Error ? error.name : "unknown" },
          "worker idle sweep failed",
        )
      })
    }, intervalMs)
    this.idleTimer.unref()
  }

  stopIdleReaper(): void {
    if (!this.idleTimer) return
    clearInterval(this.idleTimer)
    this.idleTimer = undefined
  }

  async stopAllWorkers(): Promise<void> {
    this.stopIdleReaper()
    const workers = [...this.workers.values()]
    const results = await Promise.allSettled(
      workers.map((worker) =>
        this.withLock(worker.storageKey, () =>
          this.releaseManagedWorker(worker),
        ),
      ),
    )
    const failures = results.filter((result) => result.status === "rejected")
    if (failures.length > 0) {
      throw new AggregateError(
        failures.map((result) => result.reason),
        "worker cleanup failed",
      )
    }
  }

  async shutdown(removeWorkers: boolean): Promise<void> {
    this.stopIdleReaper()
    await this.options.packages?.close()
    await Promise.allSettled(this.preparations.values())
    if (removeWorkers || !this.provider.capabilities.persistentWorkers) {
      await this.stopAllWorkers()
    }
    await this.provider.shutdown()
  }

  /**
   * Reserves a worker for a long-lived side channel such as the Worker
   * sandbox channel. The caller must call `release()` when the channel closes.
   */
  async openWorkerEndpoint(
    ownerId: string,
    serviceSessionId?: string,
    trace?: WorkerRequestTrace,
  ): Promise<{ endpoint: string; release: () => Promise<void> }> {
    const worker = await this.ensureWorker(ownerId, serviceSessionId, trace);
    let released = false;
    return {
      endpoint: worker.endpoint,
      release: async () => {
        if (released) return;
        released = true;
        await this.releaseWorkerRequest(worker);
      },
    };
  }

  async request(
    ownerId: string,
    requestPath: string,
    method: string,
    body?: Buffer,
    timeoutMs?: number,
    workspacePath?: string,
    serviceSessionId?: string,
    trace?: WorkerRequestTrace,
    harnessInput?: AiHarnessKind,
    bindingFence?: { ownerInstanceId: string; ownerLeaseEpoch: number },
  ): Promise<WorkerHttpResponse> {
    const harness = aiHarnessKindSchema.optional().parse(harnessInput)
    const storageRequest = method === "PUT"
      ? /^\/conversations\/([^/?]+)\/runtime$/u.exec(requestPath)
      : null
    const conversationId = ownerIdSchema.safeParse(storageRequest?.[1])
    if (conversationId.success) {
      const prepared = await this.prepareInactiveRuntime(
        ownerId, conversationId.data, workspacePath ?? "workspace", serviceSessionId,
      )
      if (prepared) return prepared
    }
    const dispatch = async (): Promise<WorkerHttpResponse> => {
      const worker = await this.ensureWorker(ownerId, serviceSessionId, trace)
      try {
        return await this.transport.request(
          worker.endpoint,
          requestPath,
          method,
          {
            authorization: `Bearer ${ownerWorkerSecret(ownerId, this.config.LINKSENSE_RUNNER_SHARED_SECRET, serviceSessionId)}`,
            "x-linksense-owner-id": ownerId,
            ...(harness === undefined ? {} : { [runtimeAiHarnessHeader]: harness }),
            ...(workspacePath === undefined ? {} : { [runtimeWorkspaceHeader]: userWorkspacePathSchema.parse(workspacePath) }),
            ...(bindingFence === undefined ? {} : {
              [runtimeBindingOwnerHeader]: bindingFence.ownerInstanceId,
              [runtimeBindingEpochHeader]: String(bindingFence.ownerLeaseEpoch),
            }),
            ...(body ? { "content-type": "application/json" } : {}),
          },
          body,
          timeoutMs,
        )
      } catch (error) {
        await this.removeStoppedWorker(worker)
        throw error
      } finally {
        await this.releaseWorkerRequest(worker)
      }
    }
    // A slow install can outlive the API request. Recovery must not seal a missing
    // receipt before the original start reaches the Worker. Interrupts stay immediate.
    const start = /^\/conversations\/([^/?]+)\/turns\/(?:start(\/[^/?]+(?:\/seal)?)?|durable\/(?:prepare|recover))(?:\?|$)/u.exec(requestPath)
    if (start) {
      return this.withLock(`start:${ownerId}:${start[1]}`, async () => {
        if (method === "POST" && !start[2]) await this.prepareHarness(harness ?? DEFAULT_AI_HARNESS)
        return dispatch()
      })
    }
    if (method === "POST" && /\/public-knowledge\/turn(?:\?|$)/u.test(requestPath)) {
      if (!aiHarnessCapabilities(PUBLIC_KNOWLEDGE_AI_HARNESS).tasks.publicKnowledge) {
        throw new IncompatibleRuntime("Public knowledge requires a restricted Agent")
      }
      await this.prepareHarness(PUBLIC_KNOWLEDGE_AI_HARNESS)
    }
    return dispatch()
  }

  async requestPublicKnowledge(
    applicationId: string, requestPath: string, method: string,
    body?: Buffer, timeoutMs?: number, trace?: WorkerRequestTrace,
  ): Promise<WorkerHttpResponse> {
    ownerIdSchema.parse(applicationId)
    if (!requestPath.startsWith("/public-knowledge/")) throw new Error("invalid public runtime route")
    const storageKey = ownerStorageKey(applicationId, this.config.LINKSENSE_RUNNER_SHARED_SECRET, applicationId)
    await this.withLock(storageKey, async () => {
      if (this.workers.has(storageKey) || this.options.prepareUserDirectories) return
      await this.prepareUserDirectories(applicationId, applicationId)
      // This application has no installed skills or user projection. Prepare an
      // empty, protected mount so the ordinary worker isolation probes still run.
      await this.prepareEmptyManagedProjection(applicationId, applicationId)
    })
    return this.request(applicationId, requestPath, method, body, timeoutMs, "workspace", applicationId, trace)
  }

  private async prepareInactiveRuntime(
    ownerId: string,
    conversationId: string,
    workspacePath: string,
    serviceSessionId?: string,
  ): Promise<WorkerHttpResponse | null> {
    ownerIdSchema.parse(ownerId)
    ownerIdSchema.optional().parse(serviceSessionId)
    userWorkspacePathSchema.parse(workspacePath)
    const key = ownerStorageKey(ownerId, this.config.LINKSENSE_RUNNER_SHARED_SECRET, serviceSessionId)
    return this.withLock(key, async () => {
      // Live or uncertain processes still need the worker's lifecycle/generation checks.
      if (this.workers.has(key) || await this.provider.hasWorkerForEnvironment(ownerId, serviceSessionId)) {
        return null
      }
      if (this.options.prepareUserDirectories) await this.options.prepareUserDirectories(ownerId)
      else await this.prepareUserDirectories(ownerId, serviceSessionId)
      const directories = this.userDirectories(ownerId, serviceSessionId)
      const identity = this.runtimeIdentities
      const workspace = safeChildPath(directories.home, workspacePath)
      const workspaceDirectories = [workspace, ...["attachments", "artifacts", "temp"].map(name => path.join(workspace, name))]
      for (const directory of workspaceDirectories) {
        await prepareTaskOwnedDirectory(
          directories.root, directory, taskOwnedDirectoryPreparationDependencies,
          workspacePermissionPolicy.sharedDirectory, identity,
        )
      }
      const runtime = await prepareConversationControl(directories, conversationId, workspacePath, identity ? {
        uid: identity.apiUid, gid: identity.sharedGid,
      } : undefined)
      return {
        statusCode: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify({
          agentsTemplateVersion: this.config.LINKSENSE_AGENTS_TEMPLATE_VERSION,
          ...runtime,
        })),
      }
    })
  }

  /** Publication closes existing processes; it must never provision a cold environment. */
  async closeConversationRuntime(ownerId: string, conversationId: string, serviceSessionId?: string): Promise<WorkerHttpResponse> {
    const validatedOwnerId = ownerIdSchema.parse(ownerId)
    const validatedConversationId = ownerIdSchema.parse(conversationId)
    const session = ownerIdSchema.optional().parse(serviceSessionId)
    const storageKey = ownerStorageKey(validatedOwnerId, this.config.LINKSENSE_RUNNER_SHARED_SECRET, session)
    const worker = await this.withLock(storageKey, async () => {
      const existing = this.workers.get(storageKey)
      if (existing?.cleanupPending) throw new RuntimeCleanupError("reconcile", "CLEANUP_RUNTIME_STATE_UNCERTAIN")
      if (existing) {
        return acquireWorkerRequest(existing)
      }
      try {
        if (await this.provider.hasWorkerForEnvironment(validatedOwnerId, session)) {
          throw new RuntimeCleanupError("reconcile", "CLEANUP_RUNTIME_STATE_UNCERTAIN")
        }
      } catch {
        throw new RuntimeCleanupError("reconcile", "CLEANUP_RUNTIME_STATE_UNCERTAIN")
      }
      return null
    })
    if (!worker) return { statusCode: 200, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ success: true })) }
    try {
      return await this.transport.request(worker.endpoint, `/conversations/${encodeURIComponent(validatedConversationId)}/runtime/close`, "POST", {
        authorization: `Bearer ${ownerWorkerSecret(validatedOwnerId, this.config.LINKSENSE_RUNNER_SHARED_SECRET, session)}`,
        "x-linksense-owner-id": validatedOwnerId,
      })
    } catch (error) {
      await this.removeStoppedWorker(worker)
      throw error
    } finally {
      await this.releaseWorkerRequest(worker)
    }
  }

  async cleanupConversation(
    ownerId: string,
    conversationId: string,
    serviceSessionId?: string,
    removeServiceEnvironment = false,
  ): Promise<WorkerHttpResponse> {
    const validatedOwnerId = ownerIdSchema.parse(ownerId)
    const validatedConversationId = ownerIdSchema.parse(conversationId)
    if (removeServiceEnvironment) {
      if (!serviceSessionId) {
        throw new RuntimeCleanupError("reconcile", "CLEANUP_PATH_BOUNDARY_INVALID")
      }
      return this.cleanupServiceEnvironment(validatedOwnerId, validatedConversationId, ownerIdSchema.parse(serviceSessionId))
    }
    const storageKey = ownerStorageKey(
      validatedOwnerId,
      this.config.LINKSENSE_RUNNER_SHARED_SECRET,
      serviceSessionId,
    )
    const worker = await this.withLock(storageKey, async () => {
      const existing = this.workers.get(storageKey)
      if (existing?.cleanupPending) {
        await this.releaseManagedWorker(existing)
      } else if (existing) {
        return acquireWorkerRequest(existing)
      }
      let hasProviderWorker: boolean
      try {
        hasProviderWorker =
          await this.provider.hasWorkerForEnvironment(validatedOwnerId, serviceSessionId)
      } catch {
        throw new RuntimeCleanupError(
          "reconcile",
          "CLEANUP_RUNTIME_STATE_UNCERTAIN",
        )
      }
      if (
        hasProviderWorker
      ) {
        // A worker owned by another controller instance may still be serving
        // this user. Deleting host paths without consulting it could disrupt
        // an active task, so leave the cleanup pending for later reconciliation.
        throw new RuntimeCleanupError(
          "reconcile",
          "CLEANUP_RUNTIME_STATE_UNCERTAIN",
        )
      }
      const directories = this.userDirectories(validatedOwnerId, serviceSessionId)
      try {
        await assertSafeDirectory(directories.root, directories.root)
        const ownerExists = await assertSafeDirectoryIfExists(
          directories.root,
          directories.owner,
        )
        if (ownerExists) {
          const controlExists = await assertSafeDirectoryIfExists(
            directories.root,
            directories.control,
          )
          if (controlExists) {
            await assertSafeDirectoryIfExists(
              directories.root,
              safeChildPath(directories.control, "workspaces"),
            )
          }
        }
        const result = await removeConversationRuntimeDirectories({
          taskControl: safeChildPath(
            safeChildPath(directories.control, "workspaces"),
            validatedConversationId,
          ),
        })
        return {
          statusCode: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(
            JSON.stringify({
              success: true,
              runtime: "absent",
              ...result,
            }),
          ),
        } satisfies WorkerHttpResponse
      } catch (error) {
        if (error instanceof RuntimeCleanupError) throw error
        throw new RuntimeCleanupError(
          "reconcile",
          "CLEANUP_PATH_BOUNDARY_INVALID",
        )
      }
    })
    if (!("id" in worker)) return worker
    try {
      return await this.transport.request(
        worker.endpoint,
        `/conversations/${encodeURIComponent(validatedConversationId)}/runtime`,
        "DELETE",
        {
          authorization: `Bearer ${ownerWorkerSecret(validatedOwnerId, this.config.LINKSENSE_RUNNER_SHARED_SECRET, serviceSessionId)}`,
          "x-linksense-owner-id": validatedOwnerId,
        },
      )
    } catch (error) {
      await this.removeStoppedWorker(worker)
      throw error
    } finally {
      await this.releaseWorkerRequest(worker)
    }
  }

  async prewarm(ownerId: string, trace?: WorkerRequestTrace): Promise<void> {
    const worker = await this.ensureWorker(ownerId, undefined, trace)
    await this.releaseWorkerRequest(worker)
  }

  /** The API authorizes this only after the last persisted reference is removed. */
  private async cleanupServiceEnvironment(
    ownerId: string,
    conversationId: string,
    serviceSessionId: string,
  ): Promise<WorkerHttpResponse> {
    const storageKey = ownerStorageKey(ownerId, this.config.LINKSENSE_RUNNER_SHARED_SECRET, serviceSessionId)
    return this.withLock(storageKey, async () => {
      const directories = this.userDirectories(ownerId, serviceSessionId)
      let existed = true
      try {
        await assertSafeDirectory(directories.root, directories.root)
        const ownerDirectory = safeChildPath(directories.root, ownerId)
        for (const directory of [
          ownerDirectory,
          path.join(ownerDirectory, "services"),
          directories.owner,
        ]) {
          if (!await assertSafeDirectoryIfExists(directories.root, directory)) {
            existed = false
            break
          }
        }
      } catch {
        throw new RuntimeCleanupError("reconcile", "CLEANUP_PATH_BOUNDARY_INVALID")
      }
      const worker = this.workers.get(storageKey)
      if (worker) {
        if (worker.activeRequests !== 0) {
          throw new RuntimeCleanupError("stop_runtime", "CLEANUP_RUNTIME_ACTIVE")
        }
        if (!worker.cleanupPending) {
          let response: WorkerHttpResponse
          try {
            response = await this.transport.request(worker.endpoint, `/conversations/${encodeURIComponent(conversationId)}/runtime`, "DELETE", {
              authorization: `Bearer ${ownerWorkerSecret(ownerId, this.config.LINKSENSE_RUNNER_SHARED_SECRET, serviceSessionId)}`,
              "x-linksense-owner-id": ownerId,
            })
          } catch {
            throw new RuntimeCleanupError("stop_runtime", "CLEANUP_RUNTIME_STATE_UNCERTAIN")
          }
          if (response.statusCode !== 200) return response
          let accepted = false
          try {
            accepted = z.object({ success: z.literal(true) })
              .safeParse(JSON.parse(response.body.toString("utf8"))).success
          } catch {
            // Invalid replies cannot authorize filesystem removal.
          }
          if (!accepted) {
            throw new RuntimeCleanupError("stop_runtime", "CLEANUP_RUNTIME_STATE_UNCERTAIN")
          }
        }
        try {
          await this.releaseManagedWorker(worker)
        } catch {
          throw new RuntimeCleanupError("stop_runtime", "CLEANUP_RUNTIME_STATE_UNCERTAIN")
        }
      }
      // Include other controller instances and partially released containers.
      try {
        if (await this.provider.hasWorkerForEnvironment(ownerId, serviceSessionId)) {
          throw new RuntimeCleanupError("reconcile", "CLEANUP_RUNTIME_STATE_UNCERTAIN")
        }
      } catch {
        throw new RuntimeCleanupError("reconcile", "CLEANUP_RUNTIME_STATE_UNCERTAIN")
      }
      if (existed) {
        try {
          await removeUserDirectoryAfterContainerRelease(directories.owner)
        } catch (error) {
          throw new RuntimeCleanupError(
            "delete_workspace",
            isNodeError(error, "EACCES") || isNodeError(error, "EPERM")
              ? "CLEANUP_PERMISSION_DENIED"
              : "CLEANUP_DIRECTORY_REMOVE_FAILED",
          )
        }
        try {
          if (await assertSafeDirectoryIfExists(directories.root, directories.owner)) {
            throw new Error("environment remains")
          }
        } catch {
          throw new RuntimeCleanupError("verify_absent", "CLEANUP_VERIFICATION_FAILED")
        }
      }
      return {
        statusCode: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify({
          success: true,
          runtime: "absent",
          environment: existed ? "deleted" : "absent",
        })),
      }
    })
  }

  getModelCatalog(): CodexModelReasoningCatalog | undefined {
    return this.runtimeModelCatalog
  }

  async health(options: { includeResourceUsage?: boolean; includeAiHarnesses?: boolean; aiHarness?: AiHarnessKind } = {}): Promise<{
    statusCode: 200 | 503
    body: Record<string, unknown>
  }> {
    const checkedAt = new Date().toISOString()
    let dependenciesAvailable = true
    try {
      await this.assertInfrastructure()
    } catch {
      dependenciesAvailable = false
    }
    if (dependenciesAvailable && this.runtimeProbeCheckedAt !== undefined) {
      if (options.aiHarness) await this.checkHarnesses(options.aiHarness)
      else if (options.includeAiHarnesses) await this.probeHarnessAvailability()
    }
    const healthResults = await Promise.all(
      [...this.workers.values()].map(async (worker) => {
        if (!worker.ownerId || worker.cleanupPending) {
          return { worker, health: undefined }
        }
        try {
          const health = workerStateSchema.parse(
            JSON.parse(
              (
                await this.transport.request(
                  worker.endpoint,
                  "/health/state",
                  "GET",
                  {
                    authorization: `Bearer ${ownerWorkerSecret(worker.ownerId, this.config.LINKSENSE_RUNNER_SHARED_SECRET, worker.serviceSessionId)}`,
                  },
                )
              ).body.toString("utf8"),
            ),
          )
          return { worker, health }
        } catch {
          return { worker, health: undefined }
        }
      }),
    )
    const providerHealth = await this.provider.healthDetails(
      checkedAt,
      options,
    )
    const runtimeProbeAvailable =
      dependenciesAvailable && this.runtimeProbeCheckedAt !== undefined
    const available =
      runtimeProbeAvailable &&
      healthResults.every(({ worker, health }) => {
        // A probe or a retired worker awaiting Docker removal no longer
        // serves requests. Its teardown must not take the controller offline.
        if (worker.cleanupPending && (
          worker.ownerId === STARTUP_PROBE_OWNER_ID ||
          (this.runtimeRevision && worker.imageRevision !== this.runtimeRevision)
        )) return true
        return health?.status === "available"
      })
    const component = (name: "workspace" | "codex_home") => ({
      status: available ? "available" : "unavailable",
      reason_code: available
        ? null
        : name === "workspace"
          ? "WORKSPACE_ROOT_UNAVAILABLE"
          : "CODEX_HOME_ROOT_UNAVAILABLE",
      checked_at: checkedAt,
    })
    const codexAvailable = runtimeProbeAvailable && this.availableHarnesses.includes("codex")
    const body = {
      status: available ? "available" : "unavailable",
      available_ai_harnesses: available ? this.availableHarnesses : [],
      ...(available && this.downloadable.length ? {
        downloadable_ai_harnesses: this.downloadable.filter(kind => !this.availableHarnesses.includes(kind)),
      } : {}),
      turn_start_contract_version: TURN_START_CONTRACT_VERSION,
      checked_at: checkedAt,
      workspace: component("workspace"),
      codex_home: component("codex_home"),
      codex_app_server: {
        status: codexAvailable ? "available" : "unavailable",
        reason_code: codexAvailable ? null : runtimeProbeAvailable && !this.codexCheckedAt
          ? "CODEX_APP_SERVER_NOT_PROBED" : "CODEX_APP_SERVER_HANDSHAKE_FAILED",
        checked_at: this.codexCheckedAt ?? checkedAt,
        cached: runtimeProbeAvailable && !!this.codexCheckedAt,
      },
      running_turns: healthResults.reduce(
        (total, result) => total + (result.health?.running_turns ?? 0),
        0,
      ),
      app_server_processes: healthResults.reduce(
        (total, result) => total + (result.health?.app_server_processes ?? 0),
        0,
      ),
      concurrency_limit: this.config.LINKSENSE_MAX_CONCURRENT_CONVERSATIONS,
      app_server_process_limit:
        this.config.LINKSENSE_RUNNER_APP_SERVER_PROCESS_LIMIT,
      process_limit: this.config.LINKSENSE_RUNNER_APP_SERVER_PROCESS_LIMIT,
      ...providerHealth,
    }
    return { statusCode: available ? 200 : 503, body }
  }

  async sweepIdleWorkers(now = Date.now()): Promise<void> {
    const ttlMs = this.config.LINKSENSE_WORKER_IDLE_TTL_SECONDS * 1000
    const failures: unknown[] = []
    for (const worker of [...this.workers.values()]) {
      try {
        await this.sweepWorker(worker, now, ttlMs)
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) {
      throw new AggregateError(failures, "worker idle cleanup failed")
    }
  }

  private async sweepWorker(
    worker: ManagedWorker,
    now: number,
    ttlMs: number,
  ): Promise<void> {
    if (worker.cleanupPending) {
      await this.withLock(worker.storageKey, () =>
        this.releaseManagedWorker(worker),
      )
      return
    }
    if (now - worker.lastUsedAt < ttlMs) return
    if (!worker.ownerId || worker.activeRequests !== 0) return
    const requestSequence = worker.requestSequence
    let health: WorkerHealth
    try {
      const response = await this.transport.request(
        worker.endpoint,
        "/health/state",
        "GET",
        {
          authorization: `Bearer ${ownerWorkerSecret(worker.ownerId, this.config.LINKSENSE_RUNNER_SHARED_SECRET, worker.serviceSessionId)}`,
        },
      )
      if (response.statusCode !== 200) return
      health = workerStateSchema.parse(JSON.parse(response.body.toString("utf8")))
    } catch {
      await this.removeStoppedWorker(worker)
      return
    }
    if (
      health.status !== "available" ||
      health.user_processes !== 0 ||
      health.running_turns !== 0 ||
      health.app_server_processes !== 0
    ) {
      worker.lastUsedAt = now
      return
    }
    await this.withLock(worker.storageKey, async () => {
      if (this.workers.get(worker.storageKey) !== worker) return
      // The idle probe was outside the lock. A short request could have
      // started a long turn and completed in the same millisecond.
      if (worker.activeRequests !== 0 || worker.requestSequence !== requestSequence) return
      if (ttlMs === 0 && worker.imageRevision === this.runtimeRevision) return
      if (now - worker.lastUsedAt < ttlMs) return
      await this.releaseManagedWorker(worker)
    })
  }

  private async assertInfrastructure(): Promise<void> {
    if (this.options.assertUserDataRoot) {
      await this.options.assertUserDataRoot()
    } else {
      await assertSafeDirectory(
        this.config.LINKSENSE_USER_DATA_ROOT,
        this.config.LINKSENSE_USER_DATA_ROOT,
      )
    }
    await this.provider.initialize()
  }

  private async ensureWorker(
    ownerId: string,
    serviceSessionId?: string,
    trace?: WorkerRequestTrace,
  ): Promise<ManagedWorker> {
    ownerIdSchema.parse(ownerId)
    if (serviceSessionId) ownerIdSchema.parse(serviceSessionId)
    const storageKey = ownerStorageKey(
      ownerId,
      this.config.LINKSENSE_RUNNER_SHARED_SECRET,
      serviceSessionId,
    )
    return this.withLock(storageKey, async () => {
      const existing = this.workers.get(storageKey)
      if (existing?.cleanupPending) {
        await this.releaseManagedWorker(existing)
      } else if (existing) {
        existing.ownerId = ownerId
        return acquireWorkerRequest(existing)
      }
      if (this.options.prepareUserDirectories) {
        await this.options.prepareUserDirectories(ownerId)
      } else {
        await this.prepareUserDirectories(ownerId, serviceSessionId)
      }
      await this.assertUserManagedProjection(ownerId, serviceSessionId)
      const name = workerName(
        storageKey,
        controllerInstanceKey(this.config),
      )
      await this.provider.prepareOwnerFilesystem(this.userDirectories(ownerId, serviceSessionId))
      this.startingRevisions.set(storageKey, this.runtimeRevision ?? this.config.LINKSENSE_WORKER_IMAGE_REVISION)
      try {
        return await this.startWorker(storageKey, name, ownerId, serviceSessionId, trace)
      } finally {
        this.startingRevisions.delete(storageKey)
      }
    })
  }

  private async startWorker(
    storageKey: string,
    name: string,
    ownerId: string,
    serviceSessionId?: string,
    trace?: WorkerRequestTrace,
  ): Promise<ManagedWorker> {
    const acquired = await this.provider.acquire({
      ownerId,
      ...(serviceSessionId ? { serviceSessionId } : {}),
      storageKey,
      name,
      probe: false,
      ...(trace ? { trace } : {}),
    })
    const worker: ManagedWorker = {
      ...acquired,
      lastUsedAt: Date.now(),
      activeRequests: 1,
      requestSequence: 1,
      cleanupPending: false,
    }
    try {
      // A newly created user worker only needs its HTTP contract and mounted
      // directories before the first request can be routed. The controller's
      // startup probe still performs the full Codex initialize handshake,
      // while the real turn startup remains the final fail-closed check.
      await this.waitUntilStateReady(worker, trace)
      this.workers.set(storageKey, worker)
      return worker
    } catch (error) {
      worker.activeRequests = 0
      this.workers.set(storageKey, worker)
      await this.releaseManagedWorker(worker)
      throw error
    }
  }

  private async removeStoppedWorker(worker: ManagedWorker): Promise<void> {
    let state: WorkerInstance["state"]
    try {
      state = await this.provider.inspect(worker)
    } catch {
      return
    }
    if (state === "running") return
    await this.withLock(worker.storageKey, async () => {
      if (this.workers.get(worker.storageKey) !== worker) return
      await this.releaseManagedWorker(worker)
    })
  }

  // Call under the storage-key lock once the controller is accepting requests.
  // Preserve the only retry handle until provider cleanup is confirmed.
  private async releaseManagedWorker(worker: ManagedWorker): Promise<void> {
    if (this.workers.get(worker.storageKey) !== worker) return
    worker.cleanupPending = true
    await this.provider.release(worker)
    this.workers.delete(worker.storageKey)
  }

  private async releaseWorkerRequest(worker: ManagedWorker): Promise<void> {
    await this.withLock(worker.storageKey, async () => {
      if (this.workers.get(worker.storageKey) !== worker) return
      worker.activeRequests = Math.max(0, worker.activeRequests - 1)
      worker.lastUsedAt = Date.now()
    })
  }

  private async prepareUserDirectories(ownerId: string, serviceSessionId?: string): Promise<void> {
    const directories = this.userDirectories(ownerId, serviceSessionId)
    const identities = this.runtimeIdentities
    await assertSafeDirectory(directories.root, directories.root)
    let parent = directories.root
    for (const segment of path.relative(directories.root, directories.owner).split(path.sep)) {
      parent = safeChildPath(parent, segment)
      await mkdir(parent, { mode: 0o770 }).catch(ignoreExistingDirectory)
      await assertSafeDirectory(directories.root, parent)
    }
    await assertSafeDirectory(directories.root, directories.owner)
    if (identities) {
      await chown(directories.owner, identities.apiUid, identities.sharedGid)
      await chmod(directories.owner, 0o770)
    }

    const runtimeRoot = safeChildPath(
      safeChildPath(safeChildPath(directories.home, ".local"), "share"),
      "linksense",
    )
    await prepareTaskOwnedDirectory(
      directories.root,
      directories.home,
      taskOwnedDirectoryPreparationDependencies,
      0o770,
      identities,
    )
    await prepareTaskOwnedDirectory(
      directories.root,
      directories.workspaces,
      taskOwnedDirectoryPreparationDependencies,
      workspacePermissionPolicy.sharedDirectory,
      identities,
    )
    const taskOwnedDirectories = [
      // Health probes run as the supervisor before WorkspaceManager can
      // normalize these task-owned roots, including imported application homes.
      safeChildPath(directories.home, "workspace"),
      safeChildPath(directories.home, ".codex"),
      safeChildPath(directories.home, ".local"),
      safeChildPath(safeChildPath(directories.home, ".local"), "share"),
      ...userRuntimeDirectories(userRuntimePaths(runtimeRoot)),
    ]
    for (const directory of taskOwnedDirectories) {
      await prepareTaskOwnedDirectory(
        directories.root,
        directory,
        taskOwnedDirectoryPreparationDependencies,
        0o770,
        identities,
      )
    }

    await mkdir(directories.control, { mode: 0o700 }).catch(
      ignoreExistingDirectory,
    )
    await assertSafeDirectory(directories.root, directories.control)
    // Windows inherits the host account's ACL. Never mark a POSIX repair as applied there.
    if (!identities) return
    await chown(directories.control, identities.apiUid, identities.sharedGid)
    await chmod(directories.control, 0o700)

    const repair = await repairWorkspacePermissionsOnce({
      workspacesRoot: directories.workspaces,
      markerPath: safeChildPath(
        directories.control,
        workspacePermissionMarkerName,
      ),
      identities,
    })
    if (repair.applied) {
      this.logger.info(
        {
          directories: repair.summary.directories,
          files: repair.summary.files,
          normalizedOwners: repair.summary.normalizedOwners,
          skippedLinks: repair.summary.skippedLinks,
          skippedSpecialEntries: repair.summary.skippedSpecialEntries,
        },
        "repaired legacy workspace permissions",
      )
    }
  }

  private async prepareExistingUserDirectories(): Promise<void> {
    const root = path.resolve(this.config.LINKSENSE_USER_DATA_ROOT)
    const entries = await readdir(root, { withFileTypes: true })
    const ownerIds = entries
      .filter(
        (entry) =>
          entry.isDirectory() && ownerIdSchema.safeParse(entry.name).success,
      )
      .map((entry) => entry.name)
    await runWithConcurrency(
      ownerIds.map((ownerId) => () => this.prepareUserDirectories(ownerId)),
      Math.min(20, this.config.LINKSENSE_MAX_CONCURRENT_CONVERSATIONS),
    )
  }

  private async assertUserManagedProjection(ownerId: string, serviceSessionId?: string): Promise<void> {
    if (this.options.assertManagedProjection) {
      await this.options.assertManagedProjection(ownerId)
      return
    }
    // Tests may replace the complete directory preparation boundary. In
    // production the controller never receives that override and always
    // validates the API-owned projection without changing it.
    if (this.options.prepareUserDirectories) return
    const directories = this.userDirectories(ownerId, serviceSessionId)
    const managedAgentsRoot = directories.managedAgents
    const identities = this.runtimeIdentities
    if (!identities) await assertSafeDirectory(directories.owner, directories.managed)
    const apiIdentity = identities && { uid: identities.apiUid, gid: identities.sharedGid }
    if (apiIdentity && this.provider.capabilities.isolation === "container") {
      await repairRootOwnedManagedProjectionBoundary(
        managedAgentsRoot,
        apiIdentity,
      )
    }
    await assertManagedProjectionBoundary(managedAgentsRoot, apiIdentity, {
      requireExactOwnership:
        this.provider.capabilities.isolation === "container",
    })
  }

  private async prepareSyntheticProbeProjection(ownerId: string): Promise<void> {
    if (ownerId !== STARTUP_PROBE_OWNER_ID) {
      throw new Error("synthetic projection is reserved for the startup probe")
    }
    if (this.options.prepareUserDirectories) return
    await this.prepareEmptyManagedProjection(ownerId)
  }

  private async prepareEmptyManagedProjection(ownerId: string, serviceSessionId?: string): Promise<void> {
    const directories = this.userDirectories(ownerId, serviceSessionId)
    const identities = this.runtimeIdentities
    for (const directory of [
      directories.managed,
      directories.managedAgents,
      directories.managedSkills,
      directories.managedPluginSources,
      directories.managedPlugins,
    ]) {
      await prepareApiOwnedDirectory(directories.root, directory, identities)
    }
    const markerPath = safeChildPath(
      directories.managedAgents,
      managedProjectionProbeFileName,
    )
    await writeFile(markerPath, managedProjectionProbeContents, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o640,
    }).catch((error: unknown) => {
      if (!isNodeError(error, "EEXIST")) throw error
    })
    if (identities) {
      await chown(markerPath, identities.apiUid, identities.sharedGid)
      await chmod(markerPath, 0o640)
    }
    await assertManagedProjectionBoundary(
      directories.managedAgents,
      identities && { uid: identities.apiUid, gid: identities.sharedGid },
      {
        requireExactOwnership:
          this.provider.capabilities.isolation === "container",
      },
    )
  }

  private async removeUserDirectories(ownerId: string): Promise<void> {
    if (this.options.removeUserDirectories) {
      await this.options.removeUserDirectories(ownerId)
      return
    }
    const directories = this.userDirectories(ownerId)
    const owner = await lstat(directories.owner).catch(
      (error: unknown) => {
        if (isNodeError(error, "ENOENT")) return undefined
        throw error
      },
    )
    if (!owner) return
    await assertSafeDirectory(directories.root, directories.owner)
    await removeUserDirectoryAfterContainerRelease(directories.owner)
  }

  private userDirectories(ownerId: string, serviceSessionId?: string): WorkerOwnerPaths {
    const validatedOwnerId = ownerIdSchema.parse(ownerId)
    const root = path.resolve(this.config.LINKSENSE_USER_DATA_ROOT)
    const owner = safeChildPath(root, runtimeEnvironmentPath(validatedOwnerId, serviceSessionId))
    const home = safeChildPath(owner, "home")
    const managed = safeChildPath(owner, "managed")
    const managedAgents = safeChildPath(managed, "agents")
    return {
      root,
      owner,
      home,
      homeAgentsMountpoint: safeChildPath(home, ".agents"),
      managed,
      managedAgents,
      managedSkills: safeChildPath(managedAgents, "skills"),
      managedPluginSources: safeChildPath(
        managedAgents,
        "plugin-sources",
      ),
      managedPlugins: safeChildPath(managedAgents, "plugins"),
      control: safeChildPath(owner, "control"),
      workspaces: safeChildPath(home, "projects"),
    }
  }

  private probeHarnessAvailability(): Promise<void> {
    if (this.harnessAvailabilityProbe && Date.now() < this.discoveryExpires) return this.harnessAvailabilityProbe
    this.discoveryExpires = Infinity
    const probe = this.checkHarnesses().then(() => {
      if (this.harnessAvailabilityProbe === probe) this.discoveryExpires = Date.now() + HARNESS_DISCOVERY_TTL_MS
    }).catch((error: unknown) => {
      if (this.harnessAvailabilityProbe === probe) this.harnessAvailabilityProbe = undefined
      this.logger.warn({ errorClass: error instanceof Error ? error.name : "unknown" }, "optional harness probe failed")
    })
    this.harnessAvailabilityProbe = probe
    return probe
  }

  private async checkHarnesses(only?: AiHarnessKind): Promise<void> {
    const runtime = this.activeRuntime
    const health = await this.probeWorkerRuntime(only ?? "all")
    if (this.options.packages || this.expectedRuntime) assertRuntimeHealth(health, runtime, [])
    if (this.activeRuntime !== runtime) throw new Error("Agent runtime changed during discovery")
    const available = health?.available_ai_harnesses ?? []
    for (const kind of only ? [only] : aiHarnessKindSchema.options) {
      this.recordHarness(kind, available.includes(kind))
    }
  }

  private async discoverPackages(runtime: AgentRuntimeVersion, only?: AiHarnessKind): Promise<AiHarnessKind[]> {
    return this.options.packages?.installed(runtime, {
      ...(only ? { only } : {}),
      onInvalid: kind => {
        if (this.activeRuntime === runtime) this.recordHarness(kind, false)
        this.logger.warn({ harness: kind }, "Agent package verification failed")
      },
    }) ?? []
  }

  private async probeWorkerRuntime(
    requested?: AiHarnessKind | "all", probeImage?: WorkerImage, runtime = this.activeRuntime,
  ): Promise<WorkerHealth | undefined> {
    if (this.options.probeWorkerRuntime && !probeImage) {
      await this.options.probeWorkerRuntime()
      return
    }

    // Startup, settings and updates all use one reserved home and container name.
    const key = ownerStorageKey(STARTUP_PROBE_OWNER_ID, this.config.LINKSENSE_RUNNER_SHARED_SECRET)
    return this.withLock(key, async () => {
      const existing = this.workers.get(key)
      if (existing) {
        if (!existing.cleanupPending) throw new Error("Runtime probe workspace is in use")
        await this.releaseManagedWorker(existing)
      }
      const packages = this.options.packages
      const selection: HarnessProbe = requested === "all" ? "all" : requested ? [requested] : []
      if (!packages) return this.runWorkerProbe(key, selection, probeImage)

      // Startup needs no Agent. Discovery checks only the selection, while cutover
      // requires a strict inventory of the candidate before its first mount.
      const verified: AiHarnessKind[] = []
      if (requested) {
        const installed = probeImage
          ? await packages.installed(runtime)
          : await this.discoverPackages(runtime, requested === "all" ? undefined : requested)
        verified.push(...installed)
        if (runtime.components.runtimes["ai-sdk"] !== undefined) verified.push("ai-sdk")
      }
      const allowed = selection === "all" ? verified : selection.filter(kind => verified.includes(kind))
      const health = await this.runWorkerProbe(key, probeImage ? "all" : allowed, probeImage)
      // Even a legacy Worker returning all harnesses cannot attest to package signatures.
      const available = health.available_ai_harnesses?.filter(kind => allowed.includes(kind))
      return { ...health, available_ai_harnesses: available ?? [] }
    })
  }

  private async runWorkerProbe(storageKey: string, harnesses: HarnessProbe, probeImage?: WorkerImage): Promise<WorkerHealth> {
    const ownerId = STARTUP_PROBE_OWNER_ID
    const name = probeWorkerName(
      storageKey,
      controllerInstanceKey(this.config),
    )
    let worker: ManagedWorker | undefined
    let workerRemoved = true
    try {
      if (this.options.prepareUserDirectories) {
        await this.options.prepareUserDirectories(ownerId)
      } else {
        await this.prepareUserDirectories(ownerId)
      }
      await this.prepareSyntheticProbeProjection(ownerId)
      await this.provider.prepareOwnerFilesystem(this.userDirectories(ownerId))
      const acquired = await this.provider.acquire({
        ownerId,
        storageKey,
        name,
        probe: true,
        ...(probeImage ? { probeImage } : {}),
      })
      worker = {
        ...acquired,
        lastUsedAt: Date.now(),
        activeRequests: 0,
        requestSequence: 0,
        cleanupPending: false,
      }
      workerRemoved = false
      const query = new URLSearchParams()
      if (harnesses === "all") query.set("include_ai_harnesses", "true")
      else for (const kind of harnesses) query.append("ai_harness", kind)
      const health = await this.waitForHealthPath(worker, query.size ? `/health/ready?${query}` : "/health/ready")
      // Previously promoted Workers expose their signed version only on full discovery.
      if (this.expectedRuntime && !probeImage && health.runtime_version === undefined && harnesses !== "all") {
        await this.discoverPackages(this.expectedRuntime)
        return await this.waitForHealthPath(worker, "/health/ready?include_ai_harnesses=true")
      }
      return health
    } finally {
      if (worker) {
        this.workers.set(worker.storageKey, worker)
        await this.releaseManagedWorker(worker)
        workerRemoved = true
      }
      if (workerRemoved) await this.removeUserDirectories(ownerId)
    }
  }

  private async waitUntilStateReady(worker: ManagedWorker, trace?: WorkerRequestTrace): Promise<WorkerHealth> {
    return this.waitForHealthPath(worker, "/health/state", trace)
  }

  private async waitForHealthPath(
    worker: ManagedWorker,
    healthPath: "/health/ready" | `/health/ready?${string}` | "/health/state",
    trace?: WorkerRequestTrace,
  ): Promise<WorkerHealth> {
    return measureWorkerStage(this.logger, worker.name, trace, "ready", async () => {
      const deadline = performance.now() + this.config.LINKSENSE_WORKER_READY_TIMEOUT_SECONDS * 1_000
      let remainingMs = Math.ceil(deadline - performance.now())
      while (remainingMs > 0) {
        try {
          const response = await this.transport.request(
            worker.endpoint,
            healthPath,
            "GET",
            {
              authorization: `Bearer ${ownerWorkerSecret(worker.ownerId, this.config.LINKSENSE_RUNNER_SHARED_SECRET, worker.serviceSessionId)}`,
            },
            undefined,
            Math.min(WORKER_HTTP_REQUEST_TIMEOUT_MS, remainingMs),
          )
          if (response.statusCode === 200) {
            const health = parseWorkerState(response)
            return health
          }
        } catch (error) {
          if (error instanceof WorkerContractVersionMismatchError) throw error
          // Provider networking and app startup become available asynchronously.
        }
        remainingMs = Math.ceil(deadline - performance.now())
        if (remainingMs <= 0) break
        const state = await this.provider.inspect(worker, AbortSignal.timeout(remainingMs)).catch(() => "running" as const)
        if (state !== "running") throw new WorkerExitedBeforeReadinessError()
        remainingMs = Math.ceil(deadline - performance.now())
        if (remainingMs > 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, Math.min(100, remainingMs)))
        }
        remainingMs = Math.ceil(deadline - performance.now())
      }
      throw new WorkerReadinessTimeoutError()
    })
  }

  private withLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve()
    let release: () => void = () => undefined
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.then(() => current)
    this.locks.set(key, tail)
    return previous.then(operation).finally(() => {
      release()
      if (this.locks.get(key) === tail) this.locks.delete(key)
    })
  }
}

function acquireWorkerRequest(worker: ManagedWorker): ManagedWorker {
  worker.activeRequests += 1
  worker.requestSequence += 1
  worker.lastUsedAt = Date.now()
  return worker
}

function assertRuntimeHealth(health: WorkerHealth | undefined, expected: AgentRuntimeVersion,
  required: readonly AiHarnessKind[]): asserts health is WorkerHealth {
  const version = agentRuntimeVersionSchema.safeParse(health?.runtime_version)
  if (
    !health || health.status !== "available" || health.workspace.status !== "available" ||
    health.codex_home.status !== "available" ||
    !required.every(kind => health.available_ai_harnesses?.includes(kind)) ||
    !version.success || version.data.version !== expected.version ||
    !isDeepStrictEqual(version.data.components, expected.components)
  ) {
    throw new Error("Worker does not match the expected Agent Runtime")
  }
}

export async function prepareTaskOwnedDirectory(
  userDataRoot: string,
  directory: string,
  dependencies: TaskOwnedDirectoryPreparationDependencies =
    taskOwnedDirectoryPreparationDependencies,
  mode = 0o770,
  identities: RuntimeIdentities | null = linksenseRuntimeIdentity,
): Promise<void> {
  await dependencies.mkdir(directory, { mode }).catch(
    ignoreExistingDirectory,
  )
  await dependencies.assertSafeDirectory(userDataRoot, directory)
  if (!identities) return
  await dependencies.chown(
    directory,
    identities.taskUid,
    identities.sharedGid,
  )
  await dependencies.chmod(directory, mode)
}

async function prepareApiOwnedDirectory(
  userDataRoot: string,
  directory: string,
  identities: RuntimeIdentities | null,
): Promise<void> {
  await mkdir(directory, { mode: 0o750 }).catch(ignoreExistingDirectory)
  await assertSafeDirectory(userDataRoot, directory)
  if (!identities) return
  await chown(directory, identities.apiUid, identities.sharedGid)
  await chmod(directory, 0o750)
}

export async function removeUserDirectoryAfterContainerRelease(
  directory: string,
  options: {
    remove?: (
      target: string,
      removeOptions: { recursive: true; force: true },
    ) => Promise<void>
    wait?: (milliseconds: number) => Promise<void>
  } = {},
): Promise<void> {
  const remove = options.remove ?? rm
  const wait =
    options.wait ??
    ((milliseconds: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, milliseconds)))
  for (let attempt = 1; attempt <= USER_DIRECTORY_REMOVAL_ATTEMPTS; attempt += 1) {
    try {
      await remove(directory, { recursive: true, force: true })
      return
    } catch (error) {
      if (
        attempt === USER_DIRECTORY_REMOVAL_ATTEMPTS ||
        !isRetryableDirectoryRemovalError(error)
      ) {
        throw error
      }
      await wait(Math.min(50 * 2 ** (attempt - 1), 500))
    }
  }
}

function isRetryableDirectoryRemovalError(
  error: unknown,
): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    RETRYABLE_DIRECTORY_REMOVAL_CODES.has(error.code)
  )
}

export class WorkerContractVersionMismatchError extends Error {
  constructor() {
    super("worker turn-start contract version mismatch")
    this.name = "WorkerContractVersionMismatchError"
  }
}

export class WorkerExitedBeforeReadinessError extends Error {
  constructor() {
    super("worker exited before readiness")
    this.name = "WorkerExitedBeforeReadinessError"
  }
}

class WorkerReadinessTimeoutError extends Error {
  constructor() {
    super("worker readiness timed out")
    this.name = "WorkerReadinessTimeoutError"
  }
}

export { WorkerExitedBeforeReadinessError as WorkerContainerExitedBeforeReadinessError }

function parseWorkerState(response: WorkerHttpResponse) {
  let body: unknown
  try {
    body = JSON.parse(response.body.toString("utf8"))
  } catch {
    return workerStateSchema.parse(body)
  }
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    (body as Record<string, unknown>).turn_start_contract_version !==
      TURN_START_CONTRACT_VERSION
  ) {
    throw new WorkerContractVersionMismatchError()
  }
  return workerStateSchema.parse(body)
}

async function runWithConcurrency(
  tasks: Array<() => Promise<void>>,
  limit: number,
): Promise<void> {
  let next = 0
  const workers = Array.from(
    { length: Math.min(limit, tasks.length) },
    async () => {
      while (next < tasks.length) {
        const task = tasks[next++]!
        await task()
      }
    },
  )
  await Promise.all(workers)
}

async function assertSafeDirectory(root: string, candidate: string): Promise<void> {
  const [rootInfo, candidateInfo] = await Promise.all([
    lstat(root),
    lstat(candidate),
  ])
  if (
    rootInfo.isSymbolicLink() ||
    candidateInfo.isSymbolicLink() ||
    !rootInfo.isDirectory() ||
    !candidateInfo.isDirectory()
  ) {
    throw new Error("user data paths must be real directories")
  }
  const [canonicalRoot, canonicalCandidate] = await Promise.all([
    realpath(root),
    realpath(candidate),
  ])
  if (
    canonicalCandidate !== canonicalRoot &&
    !canonicalCandidate.startsWith(`${canonicalRoot}${path.sep}`)
  ) {
    throw new Error("user data path resolves outside its configured root")
  }
}

async function assertSafeDirectoryIfExists(
  root: string,
  candidate: string,
): Promise<boolean> {
  try {
    await assertSafeDirectory(root, candidate)
    return true
  } catch (error) {
    if (isNodeError(error, "ENOENT")) return false
    throw error
  }
}

function ignoreExistingDirectory(error: unknown): void {
  if (isNodeError(error, "EEXIST")) return
  throw error
}
