import { modelFinishReceipt } from "../harness/model-finish.js";
import { failedHarnessLimit, harnessTurnResult } from "../harness/turn-result.js";
import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { harnessModelFailure, harnessToolResult, isCodexReasoningSummary } from "@linksense/ai-adapter/harness-events";
import pLimit from "p-limit";
import { z } from "zod";
import type { Logger } from "pino";
import {
  RUNNER_HARNESS_MISMATCH,
  AI_HARNESS_OUTPUT_LIMIT,
  harnessLimitReasonSchema,
  harnessFinishReasonSchema,
  modelGatewayFailureCodeSchema,
  aiHarnessKindSchema,
  RUNNER_TURN_INTERRUPT_NOT_ACTIVE,
  RUNNER_TURN_INTERRUPT_REQUESTED,
  completedHarnessGoal,
  coreMcpServerKey,
  errorCodeSchema,
  getErrorCatalogEntry,
  reasoningEffortSchema,
  runnerHarnessStatusInputSchema,
  capabilitySelectionIdSchema,
  runnerHarnessStartResultSchema,
  runtimeAiHarnessHeader,
  runtimeEnvironmentPath,
  runtimeBindingOwnerHeader,
  runtimeBindingEpochHeader,
  runtimeServiceSessionHeader,
  runtimeWorkspaceHeader,
  type AiHarnessKind,
  type HarnessActivity,
  type HarnessExecutionScope,
  type HarnessGoalOutcome,
  type ModelGatewayFailureCode,
  type HarnessSessionBinding,
  type RunnerHarnessStatus,
  type RunnerHarnessStatusInput,
} from "@linksense/shared";

import type { RunnerConfig } from "../config.js";
import {
  projectStartOperation,
  projectSteerOperation,
  sealStartOperationBodySchema,
  startTurnBodySchema,
  steerTurnBodySchema,
} from "../server.js";
import {
  StartOperationIdempotencyConflictError,
  StartOperationRuntimeGenerationMismatchError,
} from "../process-pool.js";
import {
  StartOperationStore,
  type StartOperationState,
} from "../start-operation.js";
import {
  SteerOperationStore,
  type AlternativeSteerOperationState,
} from "../steer-operation.js";
import { DurableTextBuffer, DurableTurnProjector } from "../harness/durable-projection.js";
import { completedHarnessPlan } from "../harness/task-mode.js";
import { capabilityPriorityIds, durableTurnAuthorizationFingerprint, durableTurnRequestFingerprint } from "../harness/durable-request-fingerprint.js";
import { HttpRunnerEventSink } from "../event-sink.js";
import { WorkspaceBoundaryError, WorkspaceManager, WorkspaceOwnerMismatchError, assertTaskDirectoryParents } from "../workspace/workspace-manager.js";
import { RuntimeCleanupError, waitForRuntimeStop } from "../runtime-cleanup.js";
import { HarnessBindingClientError, HarnessBindingHttpClient } from "../harness/binding-client.js";
import { HarnessTimeline, harnessPlan } from "../harness/timeline.js";
import { harnessArtifactReference, harnessToolPreview } from "../harness/tool-preview.js";
import { writeSharedRegularFileAtomically } from "../workspace/filesystem.js";
import { HarnessSupervisorUnavailableError } from "./harness-supervisor.js";
import type { HarnessSupervisor, HarnessSessionRevokedEvent } from "./harness-supervisor.js";
import type { WorkerManager } from "./worker-manager.js";
import type { WorkerHttpResponse } from "./worker-http-client.js";
import type { WorkerRequestTrace } from "./worker-lifecycle.js";
import { ownerWorkerSecret } from "./storage-key.js";

const catalogReceipt = {
  availableCapabilityIds: runnerHarnessStartResultSchema.shape.availableCapabilityIds,
  availableMcpServerIds: runnerHarnessStartResultSchema.shape.availableMcpServerIds,
  capabilityDigest: z.string().regex(/^[0-9a-f]{64}$/u).optional(),
};

const recoveredWorkerTurnSchema = z.strictObject({
  ...catalogReceipt,
  workspacePath: z.string().min(1),
  workspaceDirectory: z.string().min(1),
  mcpServerUrl: z.string().min(1),
  gatewayToken: z.string().min(1),
  gatewayLeaseId: z.uuid(),
});

const preparedDurableTurnSchema = recoveredWorkerTurnSchema.extend({
  promptText: z.string(),
  promptInitialText: z.string(),
  readableAttachmentPaths: z.array(z.string()),
});
type PreparedDurableTurn = z.infer<typeof preparedDurableTurnSchema>;

const controllerMetaSchema = z.strictObject({
  serviceSessionId: z.uuid().nullable(),
});

const launchPreparedTurnSchema = z.object({
  ...catalogReceipt,
  readableAttachmentPaths: z.array(z.string()),
  workspacePath: z.string().min(1),
  workspaceDirectory: z.string().min(1),
  gatewayLeaseId: z.uuid(),
});
type LaunchPreparedTurn = z.infer<typeof launchPreparedTurnSchema>;

const launchResumeSchema = z.strictObject({
  catalog: z.strictObject({
    authorization: z.string().regex(/^[0-9a-f]{64}$/u),
    priorityCapabilityIds: z.array(capabilitySelectionIdSchema),
    applicationScoped: z.literal(true).optional(),
  }).optional(),
  model: z.string().min(1),
  modelProviderRevision: z.number().int().positive(),
  reasoningEffort: reasoningEffortSchema,
  collaborationMode: z.enum(["default", "plan"]).optional(),
  requireFinalResponse: z.boolean().optional(),
  organizationMemoryEnabled: z.boolean().optional(),
  goal: z
    .strictObject({
      objective: z.string().min(1),
      tokenBudget: z.number().int().positive().nullable().optional(),
    })
    .optional(),
});

const durableLaunchRecordSchema = z.strictObject({
  schema_version: z.literal(1),
  conversationId: z.uuid(),
  projectionTurnId: z.uuid(),
  ownerId: z.uuid(),
  harness: aiHarnessKindSchema,
  runtimeGeneration: z.uuid(),
  serviceSessionId: z.uuid().nullable(),
  workspaceHeader: z.string().min(1).nullable(),
  phase: z.enum(["reserved", "prepared", "opened", "submitting", "submitted", "active"]),
  binding: z.strictObject({
    sessionId: z.uuid(),
    sandboxId: z.uuid(),
    runId: z.string().min(1).max(240).nullable(),
    revision: z.number().int().positive(),
    ownerInstanceId: z.string().min(1).max(120).nullable(),
    ownerLeaseEpoch: z.number().int().min(0),
  }),
  preparedTurn: launchPreparedTurnSchema.nullable(),
  resume: launchResumeSchema.nullable(),
  opened: z
    .strictObject({
      sessionId: z.uuid(),
      runId: z.string().min(1).max(240),
      runIncarnationId: z.string().min(1).max(120),
    })
    .nullable(),
  submissionId: z.string().min(1).max(240).nullable(),
  updatedAt: z.iso.datetime(),
});
type DurableLaunchRecord = z.infer<typeof durableLaunchRecordSchema>;

function availableResources(prepared: LaunchPreparedTurn | null) {
  return {
    ...(prepared?.availableCapabilityIds ? { availableCapabilityIds: prepared.availableCapabilityIds } : {}),
    ...(prepared?.availableMcpServerIds ? { availableMcpServerIds: prepared.availableMcpServerIds } : {}),
  };
}

function launchPreparedTurnOf(prepared: LaunchPreparedTurn): LaunchPreparedTurn {
  return launchPreparedTurnSchema.parse(prepared);
}

function launchResumeOf(
  body: z.infer<typeof startTurnBodySchema>,
): z.infer<typeof launchResumeSchema> {
  return {
    model: body.model,
    modelProviderRevision: body.modelProvider.revision,
    reasoningEffort: body.reasoningEffort,
    ...(body.capabilityCatalog ? { catalog: {
      authorization: durableTurnAuthorizationFingerprint(body, body.context.organizationMemoryEnabled === true),
      priorityCapabilityIds: capabilityPriorityIds(body),
      ...(body.applicationScoped ? { applicationScoped: true as const } : {}),
    } } : {}),
    ...(body.context.requireFinalResponse ? { requireFinalResponse: true } : {}),
    ...(body.context.organizationMemoryEnabled ? { organizationMemoryEnabled: true } : {}),
    ...(body.collaborationMode === undefined
      ? {}
      : { collaborationMode: body.collaborationMode }),
    ...(body.goal === undefined
      ? {}
      : {
          goal: {
            objective: body.goal.objective,
            tokenBudget: body.goal.tokenBudget,
          },
        }),
  };
}

export type DurableTurnRequestContext = {
  conversationId: string;
  ownerId: string;
  harness: AiHarnessKind;
  workspace: string | undefined;
  serviceSessionId: string | undefined;
  trace: WorkerRequestTrace;
};

export type DurableTurnResponse = {
  statusCode: number;
  body: unknown;
};

type DurableWorkerFence = {
  ownerInstanceId: string;
  ownerLeaseEpoch: number;
};

function workerFenceForBinding(
  binding: Pick<HarnessSessionBinding, "ownerInstanceId" | "ownerLeaseEpoch"> | undefined,
): DurableWorkerFence | undefined {
  if (!binding?.ownerInstanceId) return undefined;
  return {
    ownerInstanceId: binding.ownerInstanceId,
    ownerLeaseEpoch: binding.ownerLeaseEpoch ?? 0,
  };
}

type ActiveDurableTurn = {
  workspaceDirectory: string;
  conversationId: string;
  workspace: string | undefined;
  projectionTurnId: string;
  ownerId: string;
  harness: AiHarnessKind;
  runtimeGeneration: string;
  serviceSessionId: string | undefined;
  sessionId: string;
  submissionId: string;
  gatewayLeaseId: string;
  workerFence: DurableWorkerFence | undefined;
  collaborationMode: "default" | "plan";
  goal: boolean;
  requireFinalResponse: boolean;
  interrupted: boolean;
  /** Two-phase interrupt: request accepted locally, provider cancel submitted. */
  cancelState: "none" | "requested" | "submitted" | "failed";
  finishing: boolean;
  cancellation: AbortController;
  done: Promise<void>;
  resolveDone: () => void;
  projector?: DurableTurnProjector;
  projectionChain: Promise<void>;
  revocationConvergence?: Promise<void>;
};

type PendingDurableStart = {
  projectionTurnId: string;
  interrupted: boolean;
};

type DurableHarnessTurnBody = z.infer<typeof startTurnBodySchema>;
type DurableSealBody = z.infer<typeof sealStartOperationBodySchema>;

class DurableHttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly errorCode: string,
  ) {
    super(errorCode);
    this.name = "DurableHttpError";
  }
}

class DurableWorkerRequestError extends Error {
  constructor(
    readonly statusCode: number,
    readonly responseBody: unknown,
  ) {
    super(`worker request failed with status ${statusCode}`);
    this.name = "DurableWorkerRequestError";
  }
}

class DurableStartInterruptedError extends Error {
  constructor() {
    super("durable start was interrupted");
    this.name = "DurableStartInterruptedError";
  }
}

// Upstream errors may put response data into both message and name.
function errorClass(error: unknown): string {
  return [
    HarnessBindingClientError, DurableWorkerRequestError, DurableHttpError,
    HarnessSupervisorUnavailableError, z.ZodError, TypeError, Error,
  ].find((known) => error instanceof known)?.name ?? "unknown";
}

const recoveryDenial = errorCodeSchema.extract([
  "FORBIDDEN", "USER_DISABLED", "CONVERSATION_NOT_FOUND", "CAPABILITY_NOT_FOUND",
  "APPLICATION_NOT_FOUND", "APPLICATION_DELETED", "APPLICATION_DISABLED", "APPLICATION_DEPENDENCY_UNAVAILABLE",
  "APPLICATION_CENTER_UNAVAILABLE", "APPLICATION_INSTALLATION_REQUIRED",
  "CREDENTIAL_BINDING_REQUIRED", "CREDENTIAL_BINDING_CONFLICT", "EXECUTION_ENVIRONMENT_INVALID",
  "MCP_CREDENTIAL_REQUIRED",
]);

function permanentRecoveryFailure(error: unknown): boolean {
  if (error instanceof DurableHttpError) return error.errorCode === "RUNNER_RUNTIME_GENERATION_MISMATCH";
  if (error instanceof HarnessBindingClientError) {
    // API CONFLICT can mean a stale lease, so re-claim before drawing conclusions.
    const denial = recoveryDenial.safeParse(error.errorCode);
    return denial.success && getErrorCatalogEntry(denial.data).http_status === error.statusCode;
  }
  if (!(error instanceof DurableWorkerRequestError)) return false;
  const body = z.object({ error_code: z.string() }).safeParse(error.responseBody);
  if (!body.success) return false;
  const code = body.data.error_code;
  // Fenced and malformed Worker responses provide no terminal evidence.
  return (error.statusCode === 400 && code === "RUNNER_TURN_START_INVALID") ||
    (error.statusCode === 409 && [
      RUNNER_HARNESS_MISMATCH, "RUNNER_RUNTIME_GENERATION_MISMATCH", "RUNNER_START_OPERATION_CONFLICT",
    ].includes(code));
}

function attachmentPathsFingerprint(paths: readonly string[]): string | undefined {
  return paths.length ? createHash("sha256").update(JSON.stringify(paths)).digest("hex") : undefined;
}

function modelLimits(provider: DurableHarnessTurnBody["modelProvider"]) {
  return {
    ...(provider.modelContextWindow === undefined ? {} : { contextWindow: provider.modelContextWindow }),
    ...(provider.supportsImageInput === undefined ? {} : { supportsImageInput: provider.supportsImageInput }),
    ...(provider.maxOutputTokens === undefined ? {} : { maxOutputTokens: provider.maxOutputTokens }),
    ...(provider.modelAutoCompactTokenLimit === undefined
      ? {} : { modelAutoCompactTokenLimit: provider.modelAutoCompactTokenLimit }),
  };
}

function isDurableHarness(harness: AiHarnessKind): boolean {
  return harness === "ai-sdk" || harness === "codex" || harness === "claude" || harness === "pi";
}

function errorResponse(statusCode: number, errorCode: string): DurableTurnResponse {
  return { statusCode, body: { error_code: errorCode } };
}

/**
 * Controller-side production orchestration for durable V2 harnesses.
 *
 * The trusted Controller owns the long-lived HarnessSupervisor, so a turn is
 * started here when a Supervisor is ready: reserve the session binding, ask
 * the owner's Worker for the durable prompt/core-tool credential, open the
 * Postgres World session, submit the prompt, and project the durable stream
 * back through the Controller event outbox. The business binding selects World
 * for subsequent turns. DSH and legacy conversations use the Worker directly.
 */
export class DurableTurnController {
  private readonly config: RunnerConfig;
  private readonly workers: WorkerManager;
  private readonly getSupervisor: () => HarnessSupervisor | undefined;
  private readonly bindingClient: HarnessBindingHttpClient;
  private readonly logger: Logger;
  private readonly stateRoot: string;
  private readonly workspaceManager: WorkspaceManager;
  private readonly operations: StartOperationStore;
  private readonly steers: SteerOperationStore;
  private readonly eventSink: HttpRunnerEventSink;
  private readonly projectionWrites = new Set<Promise<unknown>>();
  private readonly locks = new Map<string, Promise<void>>();
  private readonly pending = new Map<string, PendingDurableStart>();
  private readonly active = new Map<string, ActiveDurableTurn>();
  private readonly serviceSessions = new Map<string, string>();
  private readonly deferredTerminals = new Map<string, string>();
  private initialization: Promise<void> | undefined;
  private recoveryRun: Promise<void> | undefined;
  private readonly recoveryTimer: ReturnType<typeof setInterval>;
  private attachedSupervisor: HarnessSupervisor | undefined;
  private closed = false;

  constructor(options: {
    config: RunnerConfig;
    workers: WorkerManager;
    getSupervisor: () => HarnessSupervisor | undefined;
    logger: Logger;
  }) {
    this.config = options.config;
    this.workers = options.workers;
    this.getSupervisor = options.getSupervisor;
    this.bindingClient = new HarnessBindingHttpClient({
      apiBaseUrl: options.config.LINKSENSE_API_INTERNAL_URL,
      sharedSecret: options.config.LINKSENSE_RUNNER_SHARED_SECRET,
    });
    this.logger = options.logger;
    this.stateRoot = path.join(options.config.LINKSENSE_USER_DATA_ROOT, ".harness-controller");
    this.workspaceManager = new WorkspaceManager(this.stateRoot);
    this.operations = new StartOperationStore(this.workspaceManager);
    this.steers = new SteerOperationStore(this.workspaceManager);
    this.eventSink = new HttpRunnerEventSink(
      options.config.LINKSENSE_API_INTERNAL_URL,
      options.config.LINKSENSE_RUNNER_SHARED_SECRET,
      this.workspaceManager,
      {
        deferHarnessTerminal: (conversationId, turnId) => this.deferredTerminals.get(conversationId) === turnId,
        serviceSessionIdForConversation: (conversationId) =>
          this.serviceSessions.get(conversationId),
      },
    );
    this.recoveryTimer = setInterval(() => {
      if (this.closed || !this.getSupervisor()) return;
      void this.recoverPendingTurns().catch((error: unknown) => {
        this.logger.warn(
          { errorClass: errorClass(error) },
          "durable controller recovery scan failed",
        );
      });
    }, 5_000);
    this.recoveryTimer.unref?.();
    this.ensureSupervisorHook();
  }

  private ensureSupervisorHook(): HarnessSupervisor | undefined {
    const supervisor = this.getSupervisor();
    if (supervisor && this.attachedSupervisor !== supervisor) {
      supervisor.setSessionRevokedHandler?.((event) => this.handleSessionRevoked(event));
      this.attachedSupervisor = supervisor;
    }
    return supervisor;
  }

  /**
   * When the Supervisor loses or revokes a session lease, local credentials are
   * already gone: abort the reader/driver and actively project an interrupted
   * terminal state so neither `conversation_turns` nor the UI can stay stuck in
   * `running` waiting on a hanging stream or drive.
   */
  private handleSessionRevoked(event: HarnessSessionRevokedEvent): void {
    if (this.closed || !event.interruptsTurn) return;
    const active = this.active.get(event.conversationId);
    if (!active || active.sessionId !== event.sessionId || active.finishing || active.revocationConvergence) return;
    this.logger.warn(
      {
        sessionId: active.sessionId,
        conversationId: active.conversationId,
        projectionTurnId: active.projectionTurnId,
        reason: event.reason,
      },
      "durable active turn interrupted after session revocation",
    );
    active.interrupted = true;
    active.cancellation.abort();
    // Lifecycle is bounded by turn.done and tracked in turn.revocationConvergence.
    active.revocationConvergence = this.convergeRevokedTurn(active).catch((error: unknown) => {
      this.logger.warn(
        { projectionTurnId: active.projectionTurnId, errorClass: errorClass(error) },
        "durable revoked turn convergence failed",
      );
    });
  }

  private async convergeRevokedTurn(turn: ActiveDurableTurn): Promise<void> {
    try {
      if (turn.projector) {
        await this.writeTurnProjection(turn, async () => {
          const current = turn.projector;
          if (current && !current.terminalStatus) {
            await current.complete(null, "interrupted");
          }
        });
      }
      if (this.closed) return;
      const status = turn.projector?.terminalStatus;
      if (status) await this.finalizeTurn(turn, status);
      if (!this.closed) {
        // If binding phase could not be advanced with revoked credentials, settle
        // and release the retained launch record immediately rather than waiting
        // for the next periodic recovery tick to flush deferred terminal events.
        await this.recoverPendingTurns().catch((error: unknown) => {
          this.logger.warn(
            { projectionTurnId: turn.projectionTurnId, errorClass: errorClass(error) },
            "durable revoked turn recovery reconciliation failed",
          );
        });
      }
    } finally {
      if (this.active.get(turn.conversationId) === turn) this.active.delete(turn.conversationId);
      turn.resolveDone();
    }
  }

  private launchRecordPath(conversationId: string): string {
    return path.join(
      this.workspaceManager.pathsFor(conversationId).taskControl,
      "durable-launch.json",
    );
  }

  private async writeLaunchRecord(record: DurableLaunchRecord): Promise<void> {
    const filePath = this.launchRecordPath(record.conversationId);
    await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
    await writeSharedRegularFileAtomically(filePath, JSON.stringify(record), 0o600);
    this.deferredTerminals.set(record.conversationId, record.projectionTurnId);
  }

  private async readLaunchRecord(conversationId: string): Promise<DurableLaunchRecord | null> {
    try {
      const raw = await readFile(this.launchRecordPath(conversationId), "utf8");
      return durableLaunchRecordSchema.parse(JSON.parse(raw));
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return null;
      }
      this.logger.warn(
        { conversationId, errorClass: errorClass(error) },
        "durable launch record is unavailable",
      );
      throw error;
    }
  }

  private async clearLaunchRecord(conversationId: string, turnId: string, leaseEpoch?: number): Promise<void> {
    const record = await this.readLaunchRecord(conversationId);
    if (record && (record.projectionTurnId !== turnId ||
        (leaseEpoch !== undefined && record.binding.ownerLeaseEpoch !== leaseEpoch))) return;
    if (record) {
      await unlink(this.launchRecordPath(conversationId)).catch((error: unknown) => {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      });
    }
    if (this.deferredTerminals.get(conversationId) === turnId) this.deferredTerminals.delete(conversationId);
    await this.eventSink.resumeConversation(conversationId);
  }

  private coreMcpServers(
    ownerId: string,
    harness: AiHarnessKind,
    serviceSessionId: string | undefined,
    prepared: { mcpServerUrl: string; workspacePath: string },
    workerFence?: DurableWorkerFence,
  ) {
    return {
      [coreMcpServerKey]: {
        type: "http" as const,
        url: prepared.mcpServerUrl,
        headers: {
          authorization: `Bearer ${ownerWorkerSecret(
            ownerId,
            this.config.LINKSENSE_RUNNER_SHARED_SECRET,
            serviceSessionId,
          )}`,
          "x-linksense-owner-id": ownerId,
          [runtimeAiHarnessHeader]: harness,
          [runtimeWorkspaceHeader]: prepared.workspacePath,
          ...(workerFence === undefined
            ? {}
            : {
                [runtimeBindingOwnerHeader]: workerFence.ownerInstanceId,
                [runtimeBindingEpochHeader]: String(workerFence.ownerLeaseEpoch),
              }),
          ...(serviceSessionId === undefined
            ? {} : { [runtimeServiceSessionHeader]: serviceSessionId }),
        },
      },
    };
  }

  private ensureInitialized(): Promise<void> {
    this.initialization ??= (async () => {
      await mkdir(this.stateRoot, { recursive: true, mode: 0o700 });
      const conversations = await this.workspaceManager.listConversationIds();
      // Controller cold start reads independent files. Bound concurrent
      // reads on large shared volumes and reuse this inventory for restore.
      const readStorage = pLimit(8);
      await readStorage.map(conversations, async (conversationId) => {
        try {
          const metaPath = path.join(
            this.workspaceManager.pathsFor(conversationId).taskControl,
            "controller-meta.json",
          );
          const parsed = controllerMetaSchema.parse(
            JSON.parse(await readFile(metaPath, "utf8")),
          );
          if (parsed.serviceSessionId) {
            this.serviceSessions.set(conversationId, parsed.serviceSessionId);
          }
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
            this.logger.warn(
              { conversationId, errorClass: errorClass(error) },
              "durable controller metadata is unavailable",
            );
          }
        }
        try {
          const launch = await this.readLaunchRecord(conversationId);
          if (launch) {
            this.deferredTerminals.set(conversationId, launch.projectionTurnId);
            return;
          }
          return conversationId;
        } catch {
          // readLaunchRecord logged the failure. Keep its events fenced.
          return;
        }
      }).then(async (ready) => {
        // Active turns resume after recovery claims the lease and reconciles
        // pending ranges. Draining them here would lose the replay boundary.
        await this.eventSink.restore(ready.filter(id => id !== undefined));
      }).catch((error: unknown) => {
        this.logger.warn(
          { errorClass: errorClass(error) },
          "durable controller outbox restoration failed",
        );
      });
    })();
    return this.initialization;
  }

  private withLock<T>(conversationId: string, action: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(conversationId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(action);
    const settled = next.then(() => undefined, () => undefined);
    this.locks.set(conversationId, settled);
    void settled.finally(() => {
      if (this.locks.get(conversationId) === settled) this.locks.delete(conversationId);
    });
    return next;
  }

  private readySupervisor(harness: AiHarnessKind): HarnessSupervisor | undefined {
    if (this.closed || !isDurableHarness(harness)) return undefined;
    const supervisor = this.getSupervisor();
    if (!supervisor || supervisor.deploymentId.length === 0) return undefined;
    return supervisor;
  }

  private async bindConversation(
    conversationId: string,
    ownerId: string,
    serviceSessionId: string | undefined,
  ): Promise<void> {
    await this.ensureInitialized();
    this.workspaceManager.bindOwner(conversationId, ownerId);
    if (serviceSessionId) {
      const changed = this.serviceSessions.get(conversationId) !== serviceSessionId;
      this.serviceSessions.set(conversationId, serviceSessionId);
      if (changed) {
        const taskControl = this.workspaceManager.pathsFor(conversationId).taskControl;
        await mkdir(taskControl, { recursive: true, mode: 0o700 });
        await writeFile(
          path.join(taskControl, "controller-meta.json"),
          JSON.stringify({ serviceSessionId }),
          { mode: 0o600 },
        );
      }
    }
  }

  private async hasRecoverableLaunch(conversationId: string, turnId: string): Promise<boolean> {
    return this.pending.get(conversationId)?.projectionTurnId === turnId ||
      this.active.get(conversationId)?.projectionTurnId === turnId ||
      (await this.readLaunchRecord(conversationId))?.projectionTurnId === turnId;
  }

  private async assertOperationIdentity(
    state: StartOperationState,
    input: {
      ownerId: string;
      harness: AiHarnessKind;
      runtimeGeneration: string;
    },
    fingerprint?: string,
  ): Promise<void> {
    if (state.ownerId !== input.ownerId || state.harness !== input.harness) {
      throw new DurableHttpError(409, "RUNNER_START_OPERATION_CONFLICT");
    }
    if (state.runtimeGeneration !== input.runtimeGeneration) {
      throw new DurableHttpError(409, "RUNNER_RUNTIME_GENERATION_MISMATCH");
    }
    if (fingerprint && state.requestFingerprint && state.requestFingerprint !== fingerprint) {
      throw new DurableHttpError(409, "RUNNER_START_OPERATION_CONFLICT");
    }
    if (
      state.result &&
      (!("harness" in state.result) || state.result.harness !== state.harness)
    ) {
      throw new DurableHttpError(409, "RUNNER_START_OPERATION_CONFLICT");
    }
  }

  async handleConversationRequest(input: {
    method: string;
    pathname: string;
    body: unknown;
    ctx: DurableTurnRequestContext;
  }): Promise<DurableTurnResponse | null> {
    const { ctx } = input;
    if (this.closed || !isDurableHarness(ctx.harness)) return null;
    const base = "/conversations/" + ctx.conversationId;
    if (!input.pathname.startsWith(base)) return null;
    const relative = input.pathname.slice(base.length);
    const isStart = input.method === "POST" && relative === "/turns/start";
    const isStatus = input.method === "POST" && relative === "/harness/status";
    const isSteer = input.method === "POST" && relative === "/turns/steer";
    const startMatch = /^\/turns\/start\/([0-9a-f-]{36})(?:\/(seal|interrupt))?$/u.exec(relative);
    const steerMatch = /^\/turns\/steer\/([0-9a-f-]{36})$/u.exec(relative);
    const startControl = startMatch?.[1] &&
      (startMatch[2] ? input.method === "POST" : input.method === "GET");
    const steerStatus = input.method === "GET" && steerMatch?.[1];
    if (!isStart && !isStatus && !isSteer && !startControl && !steerStatus) return null;

    const generation = z.object({ expectedRuntimeGeneration: z.uuid() }).safeParse(input.body);
    let backend: Awaited<ReturnType<HarnessBindingHttpClient["route"]>>["backend"];
    try {
      ({ backend } = await this.bindingClient.route({
        ownerId: ctx.ownerId,
        conversationId: ctx.conversationId,
        harness: ctx.harness,
        ...(ctx.serviceSessionId === undefined ? {} : { serviceSessionId: ctx.serviceSessionId }),
        ...(generation.success ? { runtimeGeneration: generation.data.expectedRuntimeGeneration } : {}),
      }));
    } catch (error) {
      if (error instanceof HarnessBindingClientError && error.statusCode === 409) {
        return errorResponse(409, "RUNNER_RUNTIME_GENERATION_MISMATCH");
      }
      return errorResponse(503, "RUNNER_START_OPERATION_UNAVAILABLE");
    }
    if (backend === "legacy") return null;

    if (isStart) {
      const parsed = startTurnBodySchema.safeParse(input.body);
      if (!parsed.success) return errorResponse(400, "RUNNER_TURN_START_INVALID");
      if (parsed.data.ownerId !== ctx.ownerId) return errorResponse(403, "RUNNER_OWNER_MISMATCH");
      if (parsed.data.harness !== ctx.harness) return errorResponse(409, RUNNER_HARNESS_MISMATCH);
      if (backend === "unbound") {
        try {
          if (await this.useLegacyForUnboundStart(ctx, parsed.data)) return null;
        } catch {
          return errorResponse(503, "RUNNER_START_OPERATION_UNAVAILABLE");
        }
      }
      return await this.startTurn(ctx, parsed.data);
    }

    if (backend === "unbound" && !this.readySupervisor(ctx.harness)) return null;
    if (startControl && startMatch?.[1]) {
      const turnId = startMatch[1];
      if (!startMatch[2]) {
        return await this.getStartOperation(ctx, turnId) ??
          (backend === "world" ? errorResponse(404, "RUNNER_START_OPERATION_NOT_FOUND") : null);
      }
      const parsed = sealStartOperationBodySchema.safeParse(input.body);
      if (!parsed.success) return errorResponse(400,
        startMatch[2] === "interrupt" ? "TURN_INTERRUPT_REQUEST_FAILED" : "RUNNER_TURN_START_INVALID");
      if (backend === "unbound" && !await this.hasRecoverableLaunch(ctx.conversationId, turnId)) return null;
      return startMatch[2] === "seal"
        ? await this.sealStartOperation(ctx, turnId, parsed.data)
        : await this.interruptStartOperation(ctx, turnId, parsed.data) ??
          errorResponse(503, "RUNNER_START_OPERATION_UNAVAILABLE");
    }
    if (isStatus) {
      const parsed = runnerHarnessStatusInputSchema.safeParse(input.body);
      if (!parsed.success) return errorResponse(400, "RUNNER_RECOVERY_INVALID");
      if (parsed.data.harness !== ctx.harness) return errorResponse(409, RUNNER_HARNESS_MISMATCH);
      return await this.harnessStatus(ctx, parsed.data) ??
        (backend === "world" ? errorResponse(503, "RUNNER_START_OPERATION_UNAVAILABLE") : null);
    }
    if (isSteer) {
      return await this.steerTurn(ctx, input.body) ??
        (backend === "world" ? errorResponse(409, "TURN_STEER_REQUEST_FAILED") : null);
    }
    if (steerStatus) {
      return await this.getSteerOperation(ctx, steerStatus) ??
        (backend === "world" ? errorResponse(404, "RUNNER_STEER_OPERATION_NOT_FOUND") : null);
    }
    return null;
  }

  private async useLegacyForUnboundStart(ctx: DurableTurnRequestContext, body: DurableHarnessTurnBody): Promise<boolean> {
    return await this.withLock(ctx.conversationId, async () => {
      await this.bindConversation(ctx.conversationId, ctx.ownerId, ctx.serviceSessionId);
      if (await this.operations.read(ctx.conversationId, body.projectionTurnId)) return false;
      const taskControl = this.workspaceManager.pathsFor(ctx.conversationId).taskControl;
      const legacyGenerationPath = path.join(taskControl, "checkpoint-runtime-generation");
      const selected = await readFile(legacyGenerationPath, "utf8").catch((error: unknown) => {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
        throw error;
      });
      if (selected === body.expectedRuntimeGeneration) return true;
      if (this.readySupervisor(ctx.harness)) {
        try {
          // A legacy start may have reached the Worker before a prior Controller upgraded.
          const startPath = "/conversations/" + ctx.conversationId + "/turns/start/" + body.projectionTurnId;
          await this.requestWorker(ctx, startPath, "GET", undefined, 5_000);
        } catch (error) {
          if (error instanceof DurableWorkerRequestError && error.statusCode === 404) return false;
          throw error;
        }
      }
      await mkdir(taskControl, { recursive: true, mode: 0o700 });
      await writeSharedRegularFileAtomically(legacyGenerationPath, body.expectedRuntimeGeneration, 0o600);
      return true;
    });
  }

  private async startTurn(
    ctx: DurableTurnRequestContext,
    body: DurableHarnessTurnBody,
  ): Promise<DurableTurnResponse> {
    const supervisor = this.readySupervisor(body.harness);
    if (!supervisor) return errorResponse(503, "RUNNER_START_OPERATION_UNAVAILABLE");
    const fingerprint = durableTurnRequestFingerprint(body);
    const resume = launchResumeOf(body);
    let state: StartOperationState;
    try {
      const prepared = await this.withLock(ctx.conversationId, async () => {
        await this.bindConversation(ctx.conversationId, body.ownerId, ctx.serviceSessionId);
        const existing = await this.operations.read(ctx.conversationId, body.projectionTurnId);
        if (existing) {
          await this.assertOperationIdentity(
            existing,
            {
              ownerId: body.ownerId,
              harness: body.harness,
              runtimeGeneration: body.expectedRuntimeGeneration,
            },
            fingerprint,
          );
          if (existing.status === "starting" &&
              await this.hasRecoverableLaunch(ctx.conversationId, existing.projectionTurnId)) {
            return { existing, owned: false as const };
          }
          if (existing.status === "starting") {
            const updated = await this.operations.update(existing, {
              status: "failed",
              errorCode: await this.operations.isInterruptRequested(
                ctx.conversationId,
                existing.projectionTurnId,
              )
                ? "RUNNER_TURN_START_SEALED"
                : "RUNNER_TURN_START_FAILED",
            });
            return { existing: updated, owned: false as const };
          }
          return { existing, owned: false as const };
        }
        if (
          this.pending.has(ctx.conversationId) ||
          this.active.has(ctx.conversationId)
        ) {
          throw new DurableHttpError(503, "RUNNER_START_OPERATION_UNAVAILABLE");
        }
        const created = await this.operations.createStarting(
          ctx.conversationId,
          body.projectionTurnId,
          body.ownerId,
          fingerprint,
          body.expectedRuntimeGeneration,
          body.harness,
        );
        if (!created) {
          const raced = await this.operations.read(ctx.conversationId, body.projectionTurnId);
          if (!raced) throw new DurableHttpError(503, "RUNNER_START_OPERATION_UNAVAILABLE");
          await this.assertOperationIdentity(
            raced,
            {
              ownerId: body.ownerId,
              harness: body.harness,
              runtimeGeneration: body.expectedRuntimeGeneration,
            },
            fingerprint,
          );
          return { existing: raced, owned: false as const };
        }
        this.pending.set(ctx.conversationId, {
          projectionTurnId: body.projectionTurnId,
          interrupted: false,
        });
        return { existing: created, owned: true as const };
      });
      state = prepared.existing;
      if (!prepared.owned) {
        return {
          statusCode: state.status === "starting" ? 202 : 200,
          body: projectStartOperation(state),
        };
      }
    } catch (error) {
      if (error instanceof DurableHttpError) {
        return errorResponse(error.statusCode, error.errorCode);
      }
      this.logger.error(
        { conversationId: ctx.conversationId, errorClass: errorClass(error) },
        "durable turn start state preparation failed",
      );
      return errorResponse(503, "RUNNER_START_OPERATION_UNAVAILABLE");
    }

    let binding: HarnessSessionBinding | undefined;
    let openedSession:
      | {
          sessionId: string;
          runId: string;
          runIncarnationId: string;
          executionScope?: HarnessExecutionScope;
        }
      | undefined;
    let preparedTurn: PreparedDurableTurn | undefined;
    let projector: DurableTurnProjector | undefined;
    let submissionAttempted = false;
    let acknowledgedSubmission: string | undefined;
    try {
      const reserve = await supervisor.reserveBinding({
        ownerId: body.ownerId,
        conversationId: ctx.conversationId,
        runtimeGeneration: body.expectedRuntimeGeneration,
        harness: body.harness,
        ...(ctx.serviceSessionId === undefined
          ? {} : { serviceSessionId: ctx.serviceSessionId }),
        projectionTurnId: body.projectionTurnId,
        operationFingerprint: fingerprint,
        providerRevision: String(body.modelProvider.revision),
        ...(body.capabilityGeneration === undefined
          ? {} : { capabilityGeneration: body.capabilityGeneration }),
        ...(body.mcpGeneration === undefined
          ? {} : { mcpGeneration: body.mcpGeneration }),
      });
      if (reserve.binding.phase !== "reserved") {
        throw new DurableHttpError(409, "RUNNER_START_OPERATION_CONFLICT");
      }
      binding = reserve.binding;
      await this.writeLaunchRecord({
        schema_version: 1,
        conversationId: ctx.conversationId,
        projectionTurnId: body.projectionTurnId,
        ownerId: body.ownerId,
        harness: body.harness,
        runtimeGeneration: body.expectedRuntimeGeneration,
        serviceSessionId: ctx.serviceSessionId ?? null,
        workspaceHeader: ctx.workspace ?? null,
        phase: "reserved",
        binding: {
          sessionId: binding.sessionId,
          sandboxId: binding.sandboxId,
          runId: binding.runId,
          revision: binding.revision,
          ownerInstanceId: binding.ownerInstanceId ?? null,
          ownerLeaseEpoch: binding.ownerLeaseEpoch ?? 0,
        },
        preparedTurn: null,
        resume,
        opened: null,
        submissionId: null,
        updatedAt: new Date().toISOString(),
      });

      const workerResponse = await this.requestWorker(
        ctx,
        `/conversations/${ctx.conversationId}/turns/durable/prepare`,
        "POST",
        body,
        120_000,
        workerFenceForBinding(binding),
      );
      preparedTurn = preparedDurableTurnSchema.parse(workerResponse);
      if (body.capabilityCatalog && (!preparedTurn.capabilityDigest ||
          !preparedTurn.availableCapabilityIds || !preparedTurn.availableMcpServerIds)) {
        throw new DurableHttpError(409, "RUNNER_RUNTIME_GENERATION_MISMATCH");
      }
      await this.writeLaunchRecord({
        schema_version: 1,
        conversationId: ctx.conversationId,
        projectionTurnId: body.projectionTurnId,
        ownerId: body.ownerId,
        harness: body.harness,
        runtimeGeneration: body.expectedRuntimeGeneration,
        serviceSessionId: ctx.serviceSessionId ?? null,
        workspaceHeader: preparedTurn.workspacePath,
        phase: "prepared",
        binding: {
          sessionId: binding.sessionId,
          sandboxId: binding.sandboxId,
          runId: binding.runId,
          revision: binding.revision,
          ownerInstanceId: binding.ownerInstanceId ?? null,
          ownerLeaseEpoch: binding.ownerLeaseEpoch ?? 0,
        },
        preparedTurn: launchPreparedTurnOf(preparedTurn),
        resume,
        opened: null,
        submissionId: null,
        updatedAt: new Date().toISOString(),
      });

      const opened = await supervisor.openSession({
        ownerId: body.ownerId,
        conversationId: ctx.conversationId,
        runtimeGeneration: body.expectedRuntimeGeneration,
        harness: body.harness,
        ...(ctx.serviceSessionId === undefined
          ? {} : { serviceSessionId: ctx.serviceSessionId }),
        model: body.model,
        reasoningEffort: body.reasoningEffort,
        ...modelLimits(body.modelProvider),
        gatewayToken: preparedTurn.gatewayToken,
        workspace: preparedTurn.workspaceDirectory,
        workspaceHeader: preparedTurn.workspacePath,
        organizationMemoryEnabled: body.context.organizationMemoryEnabled === true,
        collaborationMode: body.collaborationMode,
        ...(body.goal === undefined
          ? {}
          : {
              goal: {
                objective: body.goal.objective,
                ...(body.goal.tokenBudget === undefined
                  ? {} : { tokenBudget: body.goal.tokenBudget }),
              },
            }),
        readableAttachmentPaths: preparedTurn.readableAttachmentPaths,
        mcpServers: this.coreMcpServers(
          body.ownerId,
          body.harness,
          ctx.serviceSessionId,
          preparedTurn,
          workerFenceForBinding(binding),
        ),
        executionScope: {
          workspace: preparedTurn.workspaceDirectory,
          workspaceHeader: preparedTurn.workspacePath,
          sandboxId: binding.sandboxId,
          readableAttachmentPathsFingerprint: attachmentPathsFingerprint(preparedTurn.readableAttachmentPaths),
          model: body.model,
          modelProviderRevision: body.modelProvider.revision,
          protectionRevision: body.modelProvider.privacyMasking?.policy_revision,
          privacyMaskingRevision: body.modelProvider.privacyMasking?.revision ?? null,
        },
      });
      openedSession = {
        sessionId: opened.sessionId,
        runId: opened.runId,
        runIncarnationId: opened.runIncarnationId,
        ...(opened.executionScope === undefined
          ? {}
          : { executionScope: opened.executionScope }),
      };
      const activeLaunchRecord = (): DurableLaunchRecord => ({
        schema_version: 1,
        conversationId: ctx.conversationId,
        projectionTurnId: body.projectionTurnId,
        ownerId: body.ownerId,
        harness: body.harness,
        runtimeGeneration: body.expectedRuntimeGeneration,
        serviceSessionId: ctx.serviceSessionId ?? null,
        workspaceHeader: preparedTurn!.workspacePath,
        phase: "opened",
        binding: {
          sessionId: opened.sessionId,
          sandboxId: opened.sandboxId,
          runId: opened.runId,
          revision: binding!.revision,
          ownerInstanceId: binding!.ownerInstanceId ?? null,
          ownerLeaseEpoch: binding!.ownerLeaseEpoch ?? 0,
        },
        preparedTurn: launchPreparedTurnOf(preparedTurn!),
        resume,
        opened: {
          sessionId: opened.sessionId,
          runId: opened.runId,
          runIncarnationId: opened.runIncarnationId,
        },
        submissionId: null,
        updatedAt: new Date().toISOString(),
      });
      await this.writeLaunchRecord(activeLaunchRecord());
      await supervisor.advanceBinding(opened.sessionId, {
        runId: opened.runId,
        runIncarnationId: opened.runIncarnationId,
        ...(opened.executionScope === undefined
          ? {}
          : { executionScope: opened.executionScope }),
        phase: "active",
      });

      projector = await DurableTurnProjector.open({
        conversationId: ctx.conversationId,
        harness: body.harness,
        runtimeGeneration: body.expectedRuntimeGeneration,
        turnId: body.projectionTurnId,
        submissionId: null,
        bindingLeaseEpoch: binding?.ownerLeaseEpoch ?? 0,
        sink: this.eventSink,
      });

      const pending = this.pending.get(ctx.conversationId);
      if (pending?.interrupted || await this.operations.isInterruptRequested(
        ctx.conversationId,
        body.projectionTurnId,
      )) {
        throw new DurableStartInterruptedError();
      }

      if (!projector) throw new DurableHttpError(503, "RUNNER_START_OPERATION_UNAVAILABLE");
      const prompt = binding.runId === null
        ? preparedTurn.promptInitialText
        : preparedTurn.promptText;
      await this.writeLaunchRecord({ ...activeLaunchRecord(), phase: "submitting" });
      submissionAttempted = true;
      const submitted = await supervisor.prompt({ sessionId: opened.sessionId, prompt });
      const submissionId = submitted.submissionId;
      acknowledgedSubmission = submissionId;
      await this.writeLaunchRecord({
        ...activeLaunchRecord(),
        phase: "submitted",
        opened: {
          sessionId: opened.sessionId,
          runId: opened.runId,
          runIncarnationId: opened.runIncarnationId,
        },
        submissionId,
        updatedAt: new Date().toISOString(),
      });

      try {
        await supervisor.advanceBinding(opened.sessionId, { submissionId });
      } catch (error) {
        this.logger.warn(
          {
            conversationId: ctx.conversationId,
            projectionTurnId: body.projectionTurnId,
            errorClass: errorClass(error),
          },
          "durable submission binding update failed",
        );
      }

      if (!preparedTurn) throw new DurableHttpError(503, "RUNNER_START_OPERATION_UNAVAILABLE");
      const preparedForTurn = preparedTurn;
      const activeEntry = await this.withLock(ctx.conversationId, async () => {
        const current = this.active.get(ctx.conversationId);
        if (current && current.projectionTurnId !== body.projectionTurnId) {
          throw new DurableHttpError(503, "RUNNER_START_OPERATION_UNAVAILABLE");
        }
        const latest = await this.operations.read(ctx.conversationId, body.projectionTurnId);
        if (!latest) throw new DurableHttpError(503, "RUNNER_START_OPERATION_UNAVAILABLE");
        const succeeded = await this.operations.update(latest, {
          status: "succeeded",
          result: {
            harness: body.harness,
            codexThreadId: null,
            codexTurnId: null,
            ...availableResources(preparedForTurn),
          },
        });
        let resolveDone: () => void = () => undefined;
        const done = new Promise<void>((resolve) => {
          resolveDone = resolve;
        });
        const interrupted = this.pending.get(ctx.conversationId)?.interrupted ??
          await this.operations.isInterruptRequested(ctx.conversationId, body.projectionTurnId);
        const entry: ActiveDurableTurn = {
          workspaceDirectory: preparedForTurn.workspaceDirectory,
          conversationId: ctx.conversationId,
          workspace: ctx.workspace,
          projectionTurnId: body.projectionTurnId,
          ownerId: body.ownerId,
          harness: body.harness,
          runtimeGeneration: body.expectedRuntimeGeneration,
          serviceSessionId: ctx.serviceSessionId,
          sessionId: opened.sessionId,
          submissionId,
          gatewayLeaseId: preparedForTurn.gatewayLeaseId,
          workerFence: workerFenceForBinding(binding),
          collaborationMode: body.collaborationMode,
          goal: body.goal !== undefined,
          requireFinalResponse: body.context.requireFinalResponse === true,
          interrupted,
          cancelState: "none",
          finishing: false,
          cancellation: new AbortController(),
          done,
          resolveDone,
          projectionChain: Promise.resolve(),
        };
        await this.writeLaunchRecord({
          ...activeLaunchRecord(),
          phase: "active",
          binding: {
            sessionId: opened.sessionId,
            sandboxId: opened.sandboxId,
            runId: opened.runId,
            revision: binding!.revision,
            ownerInstanceId: binding!.ownerInstanceId ?? null,
            ownerLeaseEpoch: binding!.ownerLeaseEpoch ?? 0,
          },
          submissionId,
          updatedAt: new Date().toISOString(),
        });
        this.pending.delete(ctx.conversationId);
        this.active.set(ctx.conversationId, entry);
        return { entry, state: succeeded };
      });
      state = activeEntry.state;
      const activeTurn = activeEntry.entry;
      const activeProjector = projector;
      activeTurn.projector = activeProjector;
      projector = undefined;
      void this.runTurn(activeTurn, activeProjector).catch((error: unknown) => {
        this.logger.error(
          {
            conversationId: activeTurn.projectionTurnId,
            errorClass: errorClass(error),
          },
          "durable turn projection crashed",
        );
      });
      return { statusCode: 200, body: projectStartOperation(state) };
    } catch (error) {
      if (acknowledgedSubmission !== undefined) {
        // Keep a receipt in the binding even if the launch file was not updated.
        if (openedSession) {
          await supervisor.advanceBinding(openedSession.sessionId, { submissionId: acknowledgedSubmission })
            .catch(() => undefined);
        }
        await this.withLock(ctx.conversationId, async () => {
          this.pending.delete(ctx.conversationId);
        });
        return errorResponse(503, "RUNNER_START_OPERATION_UNAVAILABLE");
      }
      const interrupted = error instanceof DurableStartInterruptedError ||
        this.pending.get(ctx.conversationId)?.interrupted === true;
      await this.cleanupFailedStart({
        ctx,
        body,
        supervisor,
        binding,
        openedSession,
        preparedTurn,
        interrupted,
        uncertain: submissionAttempted && !interrupted,
      });
      if (submissionAttempted && !interrupted) {
        return errorResponse(503, "RUNNER_TURN_START_RESULT_UNCERTAIN");
      }
      if (error instanceof DurableStartInterruptedError) {
        const settled = await this.operations.read(ctx.conversationId, body.projectionTurnId)
          .catch(() => null);
        if (settled) {
          return { statusCode: 200, body: projectStartOperation(settled) };
        }
        return errorResponse(200, "RUNNER_TURN_START_SEALED");
      }
      if (error instanceof DurableHttpError) {
        return errorResponse(error.statusCode, error.errorCode);
      }
      if (error instanceof DurableWorkerRequestError) {
        return {
          statusCode: error.statusCode,
          body: typeof error.responseBody === "object" && error.responseBody !== null
            ? error.responseBody
            : { error_code: "RUNNER_START_OPERATION_UNAVAILABLE" },
        };
      }
      if (error instanceof HarnessBindingClientError) {
        return errorResponse(
          error.statusCode === 409 ? 409 : 503,
          error.statusCode === 409
            ? "RUNNER_START_OPERATION_CONFLICT"
            : "RUNNER_START_OPERATION_UNAVAILABLE",
        );
      }
      if (error instanceof HarnessSupervisorUnavailableError) {
        return errorResponse(503, "RUNNER_START_OPERATION_UNAVAILABLE");
      }
      if (error instanceof StartOperationIdempotencyConflictError) {
        return errorResponse(409, "RUNNER_START_OPERATION_CONFLICT");
      }
      if (error instanceof StartOperationRuntimeGenerationMismatchError) {
        return errorResponse(409, "RUNNER_RUNTIME_GENERATION_MISMATCH");
      }
      this.logger.error(
        {
          conversationId: ctx.conversationId,
          projectionTurnId: body.projectionTurnId,
          errorClass: errorClass(error),
        },
        "durable turn start failed",
      );
      return errorResponse(503, "RUNNER_START_OPERATION_UNAVAILABLE");
    }
  }

  private async cleanupFailedStart(input: {
    ctx: DurableTurnRequestContext;
    body: DurableHarnessTurnBody;
    supervisor: HarnessSupervisor;
    binding: HarnessSessionBinding | undefined;
    openedSession: { sessionId: string; runId: string } | undefined;
    preparedTurn: PreparedDurableTurn | undefined;
    interrupted: boolean;
    uncertain: boolean;
  }): Promise<void> {
    const { ctx, body, supervisor, binding, openedSession, preparedTurn } = input;
    if (binding) {
      try {
        if (openedSession) {
          await supervisor.advanceBinding(openedSession.sessionId, {
            phase: input.interrupted ? "interrupted" : "failed",
          });
        } else {
          await supervisor.updateBinding({
            ownerId: body.ownerId,
            conversationId: ctx.conversationId,
            runtimeGeneration: body.expectedRuntimeGeneration,
            harness: body.harness,
            ...(ctx.serviceSessionId === undefined
              ? {} : { serviceSessionId: ctx.serviceSessionId }),
            expectedRevision: binding.revision,
            ...(binding.ownerInstanceId === null || binding.ownerInstanceId === undefined
              ? {}
              : { expectedOwnerInstanceId: binding.ownerInstanceId }),
            ...(binding.ownerLeaseEpoch === undefined
              ? {}
              : { expectedLeaseEpoch: binding.ownerLeaseEpoch }),
            projectionTurnId: body.projectionTurnId,
            phase: input.interrupted ? "interrupted" : "failed",
          });
        }
      } catch (error) {
        this.logger.warn(
          {
            conversationId: ctx.conversationId,
            projectionTurnId: body.projectionTurnId,
            errorClass: errorClass(error),
          },
          "durable failed-start binding cleanup failed",
        );
      }
      if (openedSession) {
        await supervisor.revokeSession(openedSession.sessionId, { reason: "cleanup" }).catch(() => undefined);
      }
    }
    if (preparedTurn) {
      await this.releaseWorkerTurn(
        ctx,
        body.projectionTurnId,
        preparedTurn.gatewayLeaseId,
        workerFenceForBinding(binding),
      );
    }
    await this.withLock(ctx.conversationId, async () => {
      const current = this.pending.get(ctx.conversationId);
      if (current?.projectionTurnId === body.projectionTurnId) {
        this.pending.delete(ctx.conversationId);
      }
      try {
        const latest = await this.operations.read(ctx.conversationId, body.projectionTurnId);
        if (latest?.status === "starting") {
          await this.operations.update(latest, input.uncertain
            ? { status: "uncertain", errorCode: "RUNNER_TURN_START_RESULT_UNCERTAIN" }
            : {
                status: "failed",
                errorCode: input.interrupted ? "RUNNER_TURN_START_SEALED" : "RUNNER_TURN_START_FAILED",
              });
        }
      } catch (error) {
        this.logger.warn(
          {
            conversationId: ctx.conversationId,
            projectionTurnId: body.projectionTurnId,
            errorClass: errorClass(error),
          },
          "durable failed-start operation cleanup failed",
        );
      }
    });
    await this.clearLaunchRecord(ctx.conversationId, body.projectionTurnId, binding?.ownerLeaseEpoch)
      .catch(() => undefined);
  }

  private async requestWorker(
    ctx: DurableTurnRequestContext,
    requestPath: string,
    method: string,
    payload?: unknown,
    timeoutMs?: number,
    workerFence?: DurableWorkerFence,
  ): Promise<unknown> {
    const requestArgs = [
      ctx.ownerId,
      requestPath,
      method,
      payload === undefined ? undefined : Buffer.from(JSON.stringify(payload)),
      timeoutMs,
      ctx.workspace,
      ctx.serviceSessionId,
      ctx.trace,
      ctx.harness,
    ] as const;
    const response = workerFence === undefined
      ? await this.workers.request(...requestArgs)
      : await this.workers.request(...requestArgs, workerFence);
    let parsed: unknown;
    const text = response.body.toString("utf8");
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new DurableWorkerRequestError(response.statusCode, parsed);
    }
    if (parsed === undefined) throw new DurableHttpError(503, "RUNNER_START_OPERATION_UNAVAILABLE");
    return parsed;
  }

  private async releaseWorkerTurn(
    ctx: DurableTurnRequestContext,
    projectionTurnId: string,
    gatewayLeaseId: string | undefined,
    workerFence?: DurableWorkerFence,
  ): Promise<void> {
    try {
      const requestArgs = [
        ctx.ownerId,
        `/conversations/${ctx.conversationId}/turns/durable/release`,
        "POST",
        Buffer.from(JSON.stringify({
          projectionTurnId,
          ...(gatewayLeaseId ? { gatewayLeaseId } : {}),
        })),
        15_000,
        ctx.workspace,
        ctx.serviceSessionId,
        ctx.trace,
        ctx.harness,
      ] as const;
      if (workerFence === undefined) {
        await this.workers.request(...requestArgs);
      } else {
        await this.workers.request(...requestArgs, workerFence);
      }
    } catch (error) {
      this.logger.warn(
        {
          conversationId: ctx.conversationId,
          projectionTurnId,
          errorClass: errorClass(error),
        },
        "durable worker turn release failed",
      );
    }
  }

  private async writeProjection<T>(write: () => Promise<T>): Promise<T> {
    if (this.closed) throw new Error("durable turn controller is closing");
    const pending = write();
    this.projectionWrites.add(pending);
    try {
      return await pending;
    } finally {
      this.projectionWrites.delete(pending);
    }
  }

  /** Serializes one turn's projector writes so concurrent convergence and runTurn never interleave. */
  private writeTurnProjection<T>(turn: ActiveDurableTurn, write: () => Promise<T>): Promise<T> {
    return this.writeProjection(() => {
      const run = turn.projectionChain.then(write, write);
      turn.projectionChain = run.then(() => undefined, () => undefined);
      return run;
    });
  }

  // Worker control files live under the mounted user (or published service)
  // environment. The controller's private projection directory is separate.
  private workerReceipt(ctx: Pick<DurableTurnRequestContext, "ownerId" | "serviceSessionId" | "conversationId">, leaseId: string) {
    const root = this.config.LINKSENSE_USER_DATA_ROOT;
    const directory = path.join(root, runtimeEnvironmentPath(ctx.ownerId, ctx.serviceSessionId),
      "control", "workspaces", z.uuid().parse(ctx.conversationId));
    return modelFinishReceipt(directory, leaseId, { root });
  }

  /** Stops awaiting drive() once local cancellation fires, even if drive ignores its abort signal. */
  private async awaitDriveOrCancel(drive: Promise<boolean>, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    let onAbort: (() => void) | undefined;
    const cancelled = new Promise<boolean>((resolve) => {
      onAbort = () => resolve(false);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([drive, cancelled]);
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  private async runTurn(
    turn: ActiveDurableTurn,
    projector: DurableTurnProjector,
  ): Promise<void> {
    turn.projector = projector;
    if (this.closed) return;
    const supervisor = this.ensureSupervisorHook();
    const planning = turn.collaborationMode === "plan";
    const structured = planning || turn.goal;
    let finishReason: string | undefined;
    let rawFinishReason: unknown;
    const receipt = this.workerReceipt(turn, turn.gatewayLeaseId);
    let status: "completed" | "interrupted" | "failed" | undefined;
    const context = { workspace: turn.workspaceDirectory };
    const timeline = new HarnessTimeline(turn.projectionTurnId, context);
    const publishActivity = async (activity: HarnessActivity | undefined) => {
      if (activity && !this.closed) await this.writeTurnProjection(turn, () => projector.activity(activity));
    };
    const text = new DurableTextBuffer(
      (prefix) => this.writeTurnProjection(turn, async () => {
        // Replayed drafts can diverge after a crash. Only the final message
        // may replace an already confirmed prefix.
        if (prefix.length > projector.confirmedText.length && prefix.startsWith(projector.confirmedText)) {
          await projector.pushText(prefix, timeline.itemId);
        }
      }),
      () => turn.cancellation.abort(),
    );
    let modelFailure: ModelGatewayFailureCode | undefined;
    try {
      if (!supervisor) throw new Error("durable supervisor is unavailable");
      if (turn.interrupted) {
        await this.writeTurnProjection(turn, () => projector.complete(null, "interrupted"));
        if (!this.closed && projector.terminalStatus) await this.finalizeTurn(turn, projector.terminalStatus);
        return;
      }
      const stream = await supervisor.readStream(turn.sessionId, {
        type: "submission",
        submissionId: turn.submissionId,
      }, turn.cancellation.signal);
      if (this.closed) return;
      const drive = supervisor.drive(turn.sessionId, turn.cancellation.signal)
        .then(() => true, (error: unknown) => {
          modelFailure ??= harnessModelFailure(error);
          // A rejected drive may leave no finish record. Release its SDK reader,
          // which would otherwise wait for session-idle indefinitely.
          turn.cancellation.abort();
          return false;
        });
      let streamFailed = false;
      try {
        for await (const part of stream.fullStream) {
          if (this.closed) return;
          if (!structured && (part.type === "text-delta" || part.type === "reasoning-start" || part.type === "reasoning-delta")) {
            const kind = part.type === "text-delta" ? "text" : "reasoning";
            if (timeline.changes(kind, part.id)) {
              await text.flush();
              await publishActivity(timeline.boundary());
            }
            const preview = timeline.append(
              kind, part.id, part.type === "reasoning-start" ? "" : part.text,
              turn.harness === "codex" && part.type === "reasoning-delta" && isCodexReasoningSummary(part.providerMetadata),
            );
            if (preview) await publishActivity(preview);
            if (part.type === "text-delta") {
              const backpressure = text.append(part.text);
              if (backpressure) await backpressure;
            }
            continue;
          }
          // Never coalesce across a tool call, result or lifecycle boundary.
          await text.flush();
          if (this.closed) return;
          if (part.type === "finish-step") {
            await publishActivity(timeline.finishStep());
          } else if (part.type === "reasoning-end") {
            await publishActivity(timeline.endReasoning());
          } else if (part.type === "tool-call") {
            await publishActivity(timeline.toolStarted(part.toolCallId, structured ? undefined : harnessPlan(part, context)));
            const preview = harnessToolPreview(part, context);
            const artifactRef = harnessArtifactReference(turn.conversationId, part, context);
            await this.writeTurnProjection(turn, () => projector.toolStarted(part.toolCallId, part.toolName, preview, timeline.step, artifactRef));
          } else if (
            part.type === "tool-result" || part.type === "tool-error" || part.type === "tool-output-denied"
          ) {
            const result = harnessToolResult(part);
            if (result) {
              await this.writeTurnProjection(turn, () => projector.toolCompleted(
                part.toolCallId, part.toolName, result.outcome, result.artifactFailure, result.imageFileId,
              ));
              await publishActivity(timeline.toolCompleted(part.toolCallId, result.outcome));
            }
          } else if (part.type === "error") {
            modelFailure ??= harnessModelFailure(part.error);
            if (!modelFailure && harnessLimitReasonSchema.safeParse(await receipt.read()).success) {
              // Let the SDK reach idle before deciding whether its durable
              // session can be reused. A rejected drive still prevents reuse.
              finishReason = "error";
              status = "completed";
            } else {
              streamFailed = true;
              turn.cancellation.abort();
            }
          } else if (part.type === "finish") {
            finishReason = part.finishReason;
            rawFinishReason = "rawFinishReason" in part ? part.rawFinishReason : undefined;
            status = "completed"; // settled only after drive and the final stream snapshot
          }
        }
      } catch (error) {
        modelFailure ??= harnessModelFailure(error);
        streamFailed = true;
        turn.cancellation.abort();
      }
      if (this.closed) return;
      // The stream can close or throw without sending a finish part.
      await text.flush();
      await publishActivity(timeline.endReasoning());
      if (this.closed) return;
      const driveSucceeded = await this.awaitDriveOrCancel(drive, turn.cancellation.signal);
      if (this.closed) return;
      if (streamFailed || !driveSucceeded) {
        status = "failed";
        if (!turn.interrupted) {
          this.logger.warn(
            {
              sessionId: turn.sessionId,
              projectionTurnId: turn.projectionTurnId,
              stage: streamFailed ? "stream" : "drive",
            },
            "durable turn stream ended with an error",
          );
        }
      }
      if (turn.interrupted) status = "interrupted";
      if (!status) {
        // A skipped drive or a reader ending before finish proves nothing about
        // the submission. Let recovery reattach without submitting another prompt.
        this.active.delete(turn.conversationId);
        turn.resolveDone();
        return;
      }
      // Only the final step decides success. Earlier truncated requests can
      // be recovered natively. Never submit a new prompt to drive a recovery.
      const lastOutcome = await receipt.read();
      const lastRequest = harnessFinishReasonSchema.safeParse(lastOutcome).data;
      if (status === "failed" || finishReason === "error") {
        modelFailure = modelGatewayFailureCodeSchema.safeParse(lastOutcome).data ?? modelFailure;
      }
      const authoritative = status === "completed" && finishReason !== "error"
        ? timeline.finalAnswer(await stream.text) : "";
      if (this.closed) return;
      const result = status === "completed" && !turn.interrupted && !modelFailure
        ? harnessTurnResult(finishReason, rawFinishReason, lastRequest, Boolean(authoritative.trim()))
        : status === "failed" && !modelFailure
          ? failedHarnessLimit(finishReason, rawFinishReason, lastRequest)
          : undefined;
      if (result) status = result.status;
      if (modelFailure && finishReason === "error") status = "failed";
      if (turn.interrupted) status = "interrupted";
      let finalText = result?.failure === AI_HARNESS_OUTPUT_LIMIT
        ? (structured ? "" : authoritative || timeline.draft)
        : authoritative;
      let goalOutcome: HarnessGoalOutcome | undefined;
      if (status === "completed") {
        if (planning) finalText = completedHarnessPlan(finalText);
        else if (turn.goal) {
          const parsed = completedHarnessGoal(finalText);
          finalText = parsed.text;
          goalOutcome = parsed.outcome;
        }
      }
      const terminalStatus = status;
      const terminal = await this.writeTurnProjection(turn, () => projector.complete(
        finalText || projector.confirmedText ? finalText : null,
        terminalStatus,
        { streamText: !structured, itemId: timeline.itemId, goalOutcome, modelFailure, result },
      ));
      if (terminal && lastOutcome) await receipt.clear();
      if (!terminal) {
        this.logger.warn(
          { sessionId: turn.sessionId, projectionTurnId: turn.projectionTurnId },
          "durable projector was already terminal with a different status",
        );
      }
    } catch (error) {
      if (this.closed) return;
      modelFailure ??= harnessModelFailure(error);
      status = turn.interrupted ? "interrupted" : "failed";
      this.logger.error(
        {
          sessionId: turn.sessionId,
          projectionTurnId: turn.projectionTurnId,
          errorClass: errorClass(error),
        },
        "durable turn execution failed",
      );
      try {
        const terminalStatus = status;
        await this.writeTurnProjection(turn, () => projector.complete(null, terminalStatus, { modelFailure }));
      } catch (projectorError) {
        this.logger.warn(
          {
            conversationId: turn.conversationId,
            errorClass: errorClass(projectorError),
          },
          "durable failure projection failed",
        );
      }
    }
    if (this.closed) return;
    if (projector.terminalStatus) {
      await this.finalizeTurn(turn, projector.terminalStatus);
    } else {
      // The original submission and outbox are still durable. Allow recovery to retry projection.
      this.active.delete(turn.conversationId);
      turn.resolveDone();
    }
  }

  private async finalizeTurn(
    turn: ActiveDurableTurn,
    status: "completed" | "interrupted" | "failed",
  ): Promise<void> {
    if (turn.finishing) return;
    turn.finishing = true;
    const supervisor = this.getSupervisor();
    const reusable = status === "completed" || turn.projector?.reusable;
    try {
      if (!supervisor) return;
      let bindingSettled = false;
      try {
        await supervisor.advanceBinding(turn.sessionId, { phase: reusable ? "idle" : status });
        bindingSettled = true;
      } catch (error) {
        // Keep the launch record when binding phase was not persisted: background
        // recovery re-claims a fresh lease and reconciles the phase so the next
        // turn reservation is not blocked by a stale `active` binding.
        this.logger.warn(
          { projectionTurnId: turn.projectionTurnId, errorClass: errorClass(error) },
          "durable terminal binding update failed",
        );
      }
      try {
        await this.releaseWorkerTurn({
          conversationId: turn.conversationId,
          ownerId: turn.ownerId,
          harness: turn.harness,
          workspace: turn.workspace,
          serviceSessionId: turn.serviceSessionId,
          trace: { requestId: "durable-" + turn.projectionTurnId },
        }, turn.projectionTurnId, turn.gatewayLeaseId, turn.workerFence);
      } catch (error) {
        this.logger.warn(
          { projectionTurnId: turn.projectionTurnId, errorClass: errorClass(error) },
          "durable worker turn release failed",
        );
      }
      if (!reusable) {
        await supervisor.revokeSession(turn.sessionId, { reason: "turn_terminal" }).catch(() => undefined);
      }
      if (bindingSettled) {
        // The API may start queued work inside terminal delivery. Free the local turn first.
        await this.withLock(turn.conversationId, async () => {
          if (this.closed) return;
          await this.writeProjection(async () => {
            if (this.active.get(turn.conversationId) === turn) this.active.delete(turn.conversationId);
            await this.clearLaunchRecord(turn.conversationId, turn.projectionTurnId, turn.workerFence?.ownerLeaseEpoch);
          });
        });
      }
    } catch (error) {
      this.logger.warn(
        { projectionTurnId: turn.projectionTurnId, errorClass: errorClass(error) },
        "durable terminal cleanup failed",
      );
    } finally {
      if (this.active.get(turn.conversationId) === turn) this.active.delete(turn.conversationId);
      turn.resolveDone();
    }
  }

  private async getStartOperation(
    ctx: DurableTurnRequestContext,
    projectionTurnId: string,
  ): Promise<DurableTurnResponse | null> {
    return await this.withLock(ctx.conversationId, async () => {
      await this.bindConversation(ctx.conversationId, ctx.ownerId, ctx.serviceSessionId);
      const state = await this.operations.read(ctx.conversationId, projectionTurnId);
      if (!state) return null;
      try {
        await this.assertOperationIdentity(state, {
          ownerId: ctx.ownerId,
          harness: ctx.harness,
          runtimeGeneration: state.runtimeGeneration ?? "",
        });
      } catch (error) {
        if (error instanceof DurableHttpError) {
          return errorResponse(error.statusCode, error.errorCode);
        }
        throw error;
      }
      let current = state;
      if (state.status === "starting" && !await this.hasRecoverableLaunch(ctx.conversationId, projectionTurnId)) {
        current = await this.operations.update(state, {
          status: "failed",
          errorCode: await this.operations.isInterruptRequested(ctx.conversationId, projectionTurnId)
            ? "RUNNER_TURN_START_SEALED"
            : "RUNNER_TURN_START_FAILED",
        });
      }
      return { statusCode: 200, body: projectStartOperation(current) };
    });
  }

  private async sealStartOperation(
    ctx: DurableTurnRequestContext,
    projectionTurnId: string,
    body: DurableSealBody,
  ): Promise<DurableTurnResponse> {
    try {
      return await this.withLock(ctx.conversationId, async () => {
        await this.bindConversation(ctx.conversationId, ctx.ownerId, ctx.serviceSessionId);
        const existing = await this.operations.read(ctx.conversationId, projectionTurnId);
        if (existing) {
          await this.assertOperationIdentity(existing, {
            ownerId: body.ownerId,
            harness: ctx.harness,
            runtimeGeneration: body.expectedRuntimeGeneration,
          });
          if (existing.status === "starting") {
            if (await this.hasRecoverableLaunch(ctx.conversationId, projectionTurnId)) {
              return {
                statusCode: 202,
                body: projectStartOperation(existing),
              };
            }
            const updated = await this.operations.update(existing, {
              status: "failed",
              errorCode: await this.operations.isInterruptRequested(
                ctx.conversationId,
                existing.projectionTurnId,
              )
                ? "RUNNER_TURN_START_SEALED"
                : "RUNNER_TURN_START_FAILED",
            });
            return { statusCode: 200, body: projectStartOperation(updated) };
          }
          return { statusCode: 200, body: projectStartOperation(existing) };
        }
        const sealed = await this.operations.createSealed(
          ctx.conversationId,
          projectionTurnId,
          body.ownerId,
          body.expectedRuntimeGeneration,
          ctx.harness,
        );
        if (sealed) return { statusCode: 200, body: projectStartOperation(sealed) };
        const raced = await this.operations.read(ctx.conversationId, projectionTurnId);
        if (!raced) return errorResponse(503, "RUNNER_START_OPERATION_SEAL_UNAVAILABLE");
        return { statusCode: 200, body: projectStartOperation(raced) };
      });
    } catch (error) {
      if (error instanceof DurableHttpError) {
        return errorResponse(error.statusCode, error.errorCode);
      }
      this.logger.error(
        { conversationId: ctx.conversationId, errorClass: errorClass(error) },
        "durable start operation seal failed",
      );
      return errorResponse(503, "RUNNER_START_OPERATION_SEAL_UNAVAILABLE");
    }
  }

  /** Interrupt and runtime cleanup share one cancellation, even when an ACK is slow. */
  private async submitCancellation(active: ActiveDurableTurn): Promise<void> {
    if (active.cancelState === "requested" || active.cancelState === "submitted") return;
    const supervisor = this.getSupervisor();
    if (!supervisor) {
      active.cancelState = "failed";
      active.cancellation.abort();
      return;
    }
    active.cancelState = "requested";
    try {
      const result = await supervisor.cancel(active.sessionId, active.projectionTurnId);
      active.cancelState = "submitted";
      this.logger.info(
        { sessionId: active.sessionId, cancelSubmissionId: result.submissionId },
        "durable interrupt cancel submitted",
      );
    } catch (error) {
      active.cancelState = "failed";
      this.logger.warn(
        { sessionId: active.sessionId, errorClass: errorClass(error) },
        "durable interrupt cancel failed",
      );
    } finally {
      // Aborting the reader can finalize the binding before cancel checks ownership.
      active.cancellation.abort();
    }
  }

  private async interruptStartOperation(
    ctx: DurableTurnRequestContext,
    projectionTurnId: string,
    body: DurableSealBody,
  ): Promise<DurableTurnResponse | null> {
    const outcome = await this.withLock(ctx.conversationId, async () => {
      await this.bindConversation(ctx.conversationId, ctx.ownerId, ctx.serviceSessionId);
      const state = await this.operations.read(ctx.conversationId, projectionTurnId);
      if (!state) return null;
      await this.assertOperationIdentity(state, {
        ownerId: body.ownerId,
        harness: ctx.harness,
        runtimeGeneration: body.expectedRuntimeGeneration,
      });
      const pending = this.pending.get(ctx.conversationId);
      if (pending?.projectionTurnId === projectionTurnId) {
        pending.interrupted = true;
        await this.operations.requestInterrupt(ctx.conversationId, projectionTurnId);
        return "requested" as const;
      }
      const active = this.active.get(ctx.conversationId);
      if (
        active?.projectionTurnId === projectionTurnId &&
        !active.finishing
      ) {
        active.interrupted = true;
        await this.operations.requestInterrupt(ctx.conversationId, projectionTurnId);
        // The interrupt route acknowledges phase 1 without waiting for the provider.
        void this.submitCancellation(active);
        return "requested" as const;
      }
      if (await this.hasRecoverableLaunch(ctx.conversationId, projectionTurnId)) {
        await this.operations.requestInterrupt(ctx.conversationId, projectionTurnId);
        return "requested" as const;
      }
      if (state.status === "starting") {
        await this.operations.update(state, {
          status: "failed",
          errorCode: "RUNNER_TURN_START_SEALED",
        });
      }
      return "not_active" as const;
    });
    if (outcome === null) return null;
    return {
      statusCode: 200,
      body: {
        code: outcome === "requested"
          ? RUNNER_TURN_INTERRUPT_REQUESTED
          : RUNNER_TURN_INTERRUPT_NOT_ACTIVE,
      },
    };
  }

  private async harnessStatus(
    ctx: DurableTurnRequestContext,
    input: RunnerHarnessStatusInput,
  ): Promise<DurableTurnResponse | null> {
    return await this.withLock(ctx.conversationId, async () => {
      await this.bindConversation(ctx.conversationId, ctx.ownerId, ctx.serviceSessionId);
      const state = await this.operations.read(ctx.conversationId, input.projectionTurnId);
      if (!state) {
        // A turn started by the legacy Worker path keeps using Worker status.
        return null;
      }
      await this.assertOperationIdentity(state, {
        ownerId: input.ownerId,
        harness: input.harness,
        runtimeGeneration: input.expectedRuntimeGeneration,
      });
      const delivery = await this.eventSink.readHarnessDeliveryState(ctx.conversationId, input);
      if (delivery && delivery !== "pending") {
        return { statusCode: 200, body: { status: delivery } satisfies RunnerHarnessStatus };
      }
      if (delivery === "pending" || await this.hasRecoverableLaunch(ctx.conversationId, input.projectionTurnId)) {
        return { statusCode: 200, body: { status: "running" } satisfies RunnerHarnessStatus };
      }
      return { statusCode: 200, body: { status: "lost" } satisfies RunnerHarnessStatus };
    }).catch((error: unknown) => {
      if (error instanceof DurableHttpError) {
        return errorResponse(error.statusCode, error.errorCode);
      }
      throw error;
    });
  }

  private async steerTurn(
    ctx: DurableTurnRequestContext,
    rawBody: unknown,
  ): Promise<DurableTurnResponse | null> {
    const parsed = steerTurnBodySchema.safeParse(rawBody);
    if (!parsed.success) return errorResponse(400, "TURN_STEER_REQUEST_FAILED");
    const body = parsed.data;
    if (!("harness" in body)) return null;
    if (body.harness !== ctx.harness) {
      return errorResponse(409, "RUNNER_HARNESS_MISMATCH");
    }
    if (body.ownerId !== ctx.ownerId) return errorResponse(403, "RUNNER_OWNER_MISMATCH");
    const inputFingerprint = createHash("sha256").update(body.text).digest("hex");
    let state: AlternativeSteerOperationState;
    try {
      const created = await this.withLock(ctx.conversationId, async () => {
        await this.bindConversation(ctx.conversationId, ctx.ownerId, ctx.serviceSessionId);
        const previous = await this.steers.readAlternative(ctx.conversationId, body.operationId);
        if (previous) {
          if (
            previous.ownerId !== ctx.ownerId ||
            previous.harness !== body.harness ||
            previous.projectionTurnId !== body.projectionTurnId ||
            previous.inputFingerprint !== inputFingerprint
          ) {
            throw new DurableHttpError(409, "RUNNER_STEER_OPERATION_CONFLICT");
          }
          return { state: previous, created: false as const };
        }
        const current = this.active.get(ctx.conversationId);
        if (
          !current ||
          current.projectionTurnId !== body.projectionTurnId ||
          current.harness !== body.harness ||
          current.ownerId !== body.ownerId ||
          current.finishing ||
          current.interrupted
        ) {
          return null;
        }
        if (current.collaborationMode === "plan" || current.goal ||
            current.harness === "claude" || current.harness === "dsh") {
          throw new DurableHttpError(409, "AI_HARNESS_UNSUPPORTED");
        }
        const starting = await this.steers.createStarting({
          harness: body.harness,
          operationId: body.operationId,
          conversationId: ctx.conversationId,
          projectionTurnId: body.projectionTurnId,
          ownerId: body.ownerId,
          inputFingerprint,
          runtimeGeneration: current.runtimeGeneration,
        });
        if (!starting) throw new DurableHttpError(409, "RUNNER_STEER_OPERATION_CONFLICT");
        return { state: starting, sessionId: current.sessionId, created: true as const };
      });
      if (created === null) return null;
      if (!created.created) {
        return {
          statusCode: created.state.status === "starting" ? 202 : 200,
          body: projectSteerOperation(created.state),
        };
      }
      const supervisor = this.getSupervisor();
      if (!supervisor) {
        const failed = await this.withLock(ctx.conversationId, () =>
          this.steers.settleAlternative(created.state, "failed"));
        return { statusCode: 200, body: projectSteerOperation(failed) };
      }
      try {
        await supervisor.steer(created.sessionId, body.text);
        state = await this.withLock(ctx.conversationId, () =>
          this.steers.settleAlternative(created.state, "succeeded"));
      } catch (error) {
        this.logger.warn(
          {
            conversationId: ctx.conversationId,
            operationId: body.operationId,
            errorClass: errorClass(error),
          },
          "durable steer acknowledgement is uncertain",
        );
        state = await this.withLock(ctx.conversationId, () =>
          this.steers.settleAlternative(created.state, "uncertain"));
      }
      return {
        statusCode: state.status === "starting" ? 202 : 200,
        body: projectSteerOperation(state),
      };
    } catch (error) {
      if (error instanceof DurableHttpError) {
        return errorResponse(error.statusCode, error.errorCode);
      }
      this.logger.error(
        {
          conversationId: ctx.conversationId,
          operationId: body.operationId,
          errorClass: errorClass(error),
        },
        "durable steer operation failed",
      );
      // A storage failure may hide a previously accepted operation. The API
      // queries the original receipt on 503 instead of resending the input.
      return errorResponse(503, "TURN_STEER_REQUEST_UNCERTAIN");
    }
  }

  private async getSteerOperation(
    ctx: DurableTurnRequestContext,
    operationId: string,
  ): Promise<DurableTurnResponse | null> {
    return await this.withLock(ctx.conversationId, async () => {
      await this.bindConversation(ctx.conversationId, ctx.ownerId, ctx.serviceSessionId);
      const state = await this.steers.readAlternative(ctx.conversationId, operationId);
      if (!state) return null;
      if (
        state.harness !== ctx.harness ||
        state.ownerId !== ctx.ownerId
      ) {
        return errorResponse(409, "RUNNER_STEER_OPERATION_CONFLICT");
      }
      if (state.status !== "starting") {
        return { statusCode: 200, body: projectSteerOperation(state) };
      }
      const active = this.active.get(ctx.conversationId);
      if (active?.projectionTurnId === state.projectionTurnId) {
        return { statusCode: 202, body: projectSteerOperation(state) };
      }
      const settled = await this.steers.settleAlternative(state, "uncertain");
      return { statusCode: 200, body: projectSteerOperation(settled) };
    });
  }

  /**
   * Scans persisted launch records and resumes turns left behind by a
   * terminated Controller. A live lease owned by another Controller keeps the
   * record untouched until expiry; stale lease epochs are fenced by the API.
   */
  public async recoverPendingTurns(): Promise<void> {
    if (this.closed) return;
    if (this.recoveryRun) return await this.recoveryRun;
    this.recoveryRun = this.runRecovery().finally(() => {
      this.recoveryRun = undefined;
    });
    return await this.recoveryRun;
  }

  private async runRecovery(): Promise<void> {
    const supervisor = this.ensureSupervisorHook();
    if (!supervisor || this.closed) return;
    await this.ensureInitialized().catch(() => undefined);
    const conversations = await this.workspaceManager.listConversationIds();
    for (const conversationId of conversations) {
      if (this.closed) return;
      await this.withLock(conversationId, async () => {
        if (this.active.has(conversationId) || this.pending.has(conversationId)) return;
        const record = await this.readLaunchRecord(conversationId);
        if (!record) return;
        await this.recoverLaunchRecord(supervisor, record);
      }).catch((error: unknown) => {
        this.logger.warn(
          {
            conversationId,
            errorClass: errorClass(error),
          },
          "durable launch recovery failed",
        );
      });
    }
  }

  private async recoverLaunchRecord(
    supervisor: HarnessSupervisor,
    record: DurableLaunchRecord,
  ): Promise<void> {
    await this.bindConversation(
      record.conversationId,
      record.ownerId,
      record.serviceSessionId ?? undefined,
    );
    // An unacknowledged steer may or may not have reached the model. Preserve
    // that uncertainty instead of replaying it after a Controller restart.
    for (const steer of await this.steers
      .listAlternativeStarting(record.conversationId)
      .catch(() => [])) {
      if (steer.projectionTurnId !== record.projectionTurnId) continue;
      await this.steers
        .settleAlternative(steer, "uncertain")
        .catch(() => undefined);
    }
    const identity = {
      ownerId: record.ownerId,
      conversationId: record.conversationId,
      runtimeGeneration: record.runtimeGeneration,
      harness: record.harness,
      ...(record.serviceSessionId === null ? {} : { serviceSessionId: record.serviceSessionId }),
    };
    const { binding, acquired } = await supervisor.claimBinding({
      ...identity,
      projectionTurnId: record.projectionTurnId,
    });
    if (binding.projectionTurnId !== record.projectionTurnId ||
        binding.sessionId !== record.binding.sessionId) return;
    if (!acquired) {
      await this.clearLaunchRecord(record.conversationId, record.projectionTurnId, record.binding.ownerLeaseEpoch);
      return;
    }
    const fence = workerFenceForBinding(binding);
    if (!fence) throw new Error("durable recovery lease is missing");
    await this.writeLaunchRecord({
      ...record,
      binding: {
        ...record.binding,
        revision: binding.revision,
        ownerInstanceId: fence.ownerInstanceId,
        ownerLeaseEpoch: fence.ownerLeaseEpoch,
      },
    });

    const submissionId = record.submissionId ?? binding.submissionId;
    const projector = await DurableTurnProjector.open({
      conversationId: record.conversationId,
      harness: record.harness,
      runtimeGeneration: record.runtimeGeneration,
      turnId: record.projectionTurnId,
      submissionId,
      bindingLeaseEpoch: fence.ownerLeaseEpoch,
      sink: this.eventSink,
    });
    await this.eventSink.adoptDurableTurn(record.conversationId, {
      harness: record.harness,
      expectedRuntimeGeneration: record.runtimeGeneration,
      projectionTurnId: record.projectionTurnId,
    }, fence.ownerLeaseEpoch);
    const ctx: DurableTurnRequestContext = {
      ...identity,
      workspace: record.workspaceHeader ?? undefined,
      serviceSessionId: record.serviceSessionId ?? undefined,
      trace: { requestId: "durable-recovery-" + record.projectionTurnId },
    };
    const settle = async (phase: "idle" | "interrupted" | "failed") => {
      if (binding.phase !== phase) {
        await supervisor.updateBinding({
          ...identity,
          expectedRevision: binding.revision,
          expectedOwnerInstanceId: fence.ownerInstanceId,
          expectedLeaseEpoch: fence.ownerLeaseEpoch,
          projectionTurnId: record.projectionTurnId,
          phase,
        });
      }
      if (record.preparedTurn) {
        await this.releaseWorkerTurn(ctx, record.projectionTurnId, record.preparedTurn.gatewayLeaseId, fence);
      }
      await supervisor.releaseBinding(identity, binding);
      await this.clearLaunchRecord(record.conversationId, record.projectionTurnId, fence.ownerLeaseEpoch);
    };
    const interrupted = await this.operations.isInterruptRequested(record.conversationId, record.projectionTurnId);
    const operation = await this.operations.read(record.conversationId, record.projectionTurnId);
    if (projector.terminalStatus) {
      if (submissionId !== null && operation?.status === "starting") {
        await this.operations.update(operation, {
          status: "succeeded", result: { harness: record.harness, codexThreadId: null, codexTurnId: null, ...availableResources(record.preparedTurn) },
        });
      }
      const terminal = projector.terminalStatus;
      await settle(terminal === "completed" || projector.reusable ? "idle" : terminal);
      return;
    }
    if (interrupted || binding.phase !== "active" || submissionId === null ||
        record.resume === null || record.preparedTurn === null || record.opened === null) {
      if (operation?.status === "starting") {
        const submissionUnknown = record.phase === "submitting" && submissionId === null;
        await this.operations.update(operation, interrupted
          ? { status: "failed", errorCode: "RUNNER_TURN_START_SEALED" }
          : submissionUnknown
            ? { status: "uncertain", errorCode: "RUNNER_TURN_START_RESULT_UNCERTAIN" }
            : { status: "failed", errorCode: "RUNNER_TURN_START_FAILED" });
      } else if (interrupted && operation?.status === "succeeded") {
        await projector.complete(null, "interrupted");
      }
      await settle(interrupted ? "interrupted" : "failed");
      return;
    }

    const { resume, preparedTurn, opened: previousSession } = record;
    let prepared: z.infer<typeof recoveredWorkerTurnSchema> | undefined;
    try {
      if (attachmentPathsFingerprint(preparedTurn.readableAttachmentPaths) !==
          binding.executionScope?.readableAttachmentPathsFingerprint) {
        throw new DurableHttpError(409, "RUNNER_RUNTIME_GENERATION_MISMATCH");
      }
      const runtime = await this.bindingClient.recover({
        ...identity,
        projectionTurnId: record.projectionTurnId,
        ...fence,
        model: resume.model,
        reasoningEffort: resume.reasoningEffort,
      });
      // An old in-flight submission did not receive extensions. Re-attaching
      // must not grant it today's catalog, even when the API can resolve it.
      const recovery = {
        model: runtime.model, reasoningEffort: runtime.reasoningEffort, modelProvider: runtime.modelProvider,
        appServerProcessLimit: runtime.appServerProcessLimit,
        collaborationMode: resume.collaborationMode ?? "default",
        ...(resume.catalog ? {
          ...runtime, capabilityCatalog: true as const,
          priorityCapabilityIds: resume.catalog.priorityCapabilityIds,
          ...(resume.catalog.applicationScoped ? { applicationScoped: true as const } : {}),
        } : {}),
      };
      if (resume.catalog && (!runtime.capabilities || !preparedTurn.capabilityDigest ||
          durableTurnAuthorizationFingerprint(recovery, resume.organizationMemoryEnabled === true) !== resume.catalog.authorization)) {
        throw new DurableHttpError(409, "RUNNER_RUNTIME_GENERATION_MISMATCH");
      }
      prepared = recoveredWorkerTurnSchema.parse(await this.requestWorker(
        ctx,
        "/conversations/" + record.conversationId + "/turns/durable/recover",
        "POST",
        {
          ...recovery,
          ownerId: record.ownerId,
          harness: record.harness,
          projectionTurnId: record.projectionTurnId,
          expectedRuntimeGeneration: record.runtimeGeneration,
          collaborationMode: resume.collaborationMode ?? "default",
          organizationMemoryEnabled: resume.organizationMemoryEnabled === true,
          operationFingerprint: binding.operationFingerprint,
          readableAttachmentPaths: preparedTurn.readableAttachmentPaths,
        },
        120_000,
        fence,
      ));
      if (prepared.workspaceDirectory !== preparedTurn.workspaceDirectory ||
          prepared.workspacePath !== preparedTurn.workspacePath ||
          prepared.capabilityDigest !== preparedTurn.capabilityDigest) {
        throw new DurableHttpError(409, "RUNNER_RUNTIME_GENERATION_MISMATCH");
      }
      if (this.closed) throw new Error("durable turn controller is closing");
      // A replacement lease may reattach to an already finished submission
      // without another model request. Preserve its terminal provider signal
      // until the new launch record is durable. A later stop supersedes it.
      const previousReceipt = this.workerReceipt(ctx, preparedTurn.gatewayLeaseId);
      const previousFinish = prepared.gatewayLeaseId !== preparedTurn.gatewayLeaseId
        ? await previousReceipt.read() : undefined;
      if (previousFinish) await this.workerReceipt(ctx, prepared.gatewayLeaseId).record(previousFinish);
      const opened = await supervisor.openSession({
        ...identity,
        model: runtime.model,
        reasoningEffort: runtime.reasoningEffort,
        ...modelLimits(runtime.modelProvider),
        gatewayToken: prepared.gatewayToken,
        workspace: prepared.workspaceDirectory,
        workspaceHeader: prepared.workspacePath,
        organizationMemoryEnabled: resume.organizationMemoryEnabled === true,
        ...(resume.collaborationMode === undefined ? {} : { collaborationMode: resume.collaborationMode }),
        ...(resume.goal === undefined ? {} : { goal: resume.goal }),
        readableAttachmentPaths: preparedTurn.readableAttachmentPaths,
        mcpServers: this.coreMcpServers(record.ownerId, record.harness, ctx.serviceSessionId, prepared, fence),
        runIncarnationId: binding.runIncarnationId ?? previousSession.runIncarnationId,
        ...(binding.executionScope ? { executionScope: binding.executionScope } : {}),
      });
      if (operation?.status === "starting") {
        await this.operations.update(operation, {
          status: "succeeded", result: { harness: record.harness, codexThreadId: null, codexTurnId: null, ...availableResources(record.preparedTurn) },
        });
      }
      if (binding.submissionId === null) {
        await supervisor.advanceBinding(opened.sessionId, { submissionId });
      }
      await this.writeLaunchRecord({
        ...record,
        phase: "active",
        binding: {
          ...record.binding,
          revision: binding.revision,
          ownerInstanceId: fence.ownerInstanceId,
          ownerLeaseEpoch: fence.ownerLeaseEpoch,
        },
        preparedTurn: launchPreparedTurnOf({ ...prepared, readableAttachmentPaths: preparedTurn.readableAttachmentPaths }),
        submissionId,
        updatedAt: new Date().toISOString(),
      });
      if (previousFinish) await previousReceipt.clear();
      let resolveDone: () => void = () => undefined;
      const done = new Promise<void>((resolve) => { resolveDone = resolve; });
      const turn: ActiveDurableTurn = {
        workspaceDirectory: prepared.workspaceDirectory,
        ...ctx,
        runtimeGeneration: record.runtimeGeneration,
        projectionTurnId: record.projectionTurnId,
        sessionId: opened.sessionId,
        submissionId,
        gatewayLeaseId: prepared.gatewayLeaseId,
        workerFence: fence,
        collaborationMode: resume.collaborationMode ?? "default",
        goal: resume.goal !== undefined,
        requireFinalResponse: resume.requireFinalResponse === true,
        interrupted: false,
        cancelState: "none",
        finishing: false,
        cancellation: new AbortController(),
        done,
        resolveDone,
        projector,
        projectionChain: Promise.resolve(),
      };
      this.active.set(record.conversationId, turn);
      void this.runTurn(turn, projector).catch((error: unknown) => {
        this.logger.error(
          { projectionTurnId: record.projectionTurnId, errorClass: errorClass(error) },
          "recovered durable turn execution failed",
        );
      });
    } catch (error) {
      if (prepared) await this.releaseWorkerTurn(ctx, record.projectionTurnId, prepared.gatewayLeaseId, fence);
      await supervisor.revokeSession(binding.sessionId, { releaseLease: false, reason: "cleanup" }).catch(() => undefined);
      // Keep the original receipt for another scan on any inconclusive response.
      if (!permanentRecoveryFailure(error)) throw error;
      // An expired authorization or missing persisted workspace cannot safely resume.
      if (operation?.status === "starting") {
        await this.operations.update(operation, { status: "uncertain", errorCode: "RUNNER_TURN_START_RESULT_UNCERTAIN" });
      } else {
        await projector.complete(null, "failed");
      }
      await settle("failed");
    }
  }

  private hasControllerState(ownerId: string, conversationId: string, serviceSessionId?: string): boolean {
    try {
      if (this.workspaceManager.ownerFor(conversationId) !== ownerId ||
          this.serviceSessions.get(conversationId) !== serviceSessionId) {
        throw new RuntimeCleanupError("reconcile", "CLEANUP_PATH_BOUNDARY_INVALID");
      }
      return true;
    } catch (error) {
      if (error instanceof WorkspaceOwnerMismatchError) return false; // Worker-only conversation
      throw error;
    }
  }

  async cleanupConversation(
    ownerId: string, conversationId: string, serviceSessionId: string | undefined, removeServiceEnvironment: boolean,
  ): Promise<WorkerHttpResponse> {
    await this.closeConversation(ownerId, conversationId, serviceSessionId);
    return this.withLock(conversationId, async () => {
      if (this.pending.has(conversationId) || this.active.has(conversationId)) {
        throw new RuntimeCleanupError("stop_runtime", "CLEANUP_RUNTIME_ACTIVE");
      }
      const bound = this.hasControllerState(ownerId, conversationId, serviceSessionId);
      if (bound) {
        try {
          await assertTaskDirectoryParents(
            this.config.LINKSENSE_USER_DATA_ROOT, this.workspaceManager.pathsFor(conversationId).taskControl,
          );
        } catch (error) {
          if (error instanceof WorkspaceBoundaryError) {
            throw new RuntimeCleanupError("reconcile", "CLEANUP_PATH_BOUNDARY_INVALID");
          }
          throw error;
        }
      }
      const result = await this.workers.cleanupConversation(ownerId, conversationId, serviceSessionId, removeServiceEnvironment);
      if (!bound || result.statusCode !== 200) return result;
      try {
        z.object({ success: z.literal(true) }).parse(JSON.parse(result.body.toString("utf8")));
      } catch {
        throw new RuntimeCleanupError("reconcile", "CLEANUP_RUNTIME_STATE_UNCERTAIN");
      }
      await waitForRuntimeStop(this.eventSink.stopConversationDelivery(conversationId));
      await this.workspaceManager.removeConversation(conversationId);
      this.deferredTerminals.delete(conversationId);
      this.serviceSessions.delete(conversationId);
      return result;
    });
  }

  async closeConversation(ownerId: string, conversationId: string, serviceSessionId?: string): Promise<void> {
    await this.ensureInitialized();
    if (!this.hasControllerState(ownerId, conversationId, serviceSessionId)) return;
    const pending = this.pending.get(conversationId);
    if (pending) pending.interrupted = true;
    const active = this.active.get(conversationId);
    const supervisor = this.getSupervisor();
    if (!active) return;
    if (active.finishing) return waitForRuntimeStop(active.done);
    active.interrupted = true;
    const stop = async () => {
      await this.submitCancellation(active);
      if (!supervisor) return;
      // A late cancel must not revoke a replacement session.
      if (active.cancelState !== "requested" && this.active.get(conversationId) === active && !active.finishing) {
        await supervisor.revokeSession(active.sessionId, { reason: "session_revoked" }).catch(() => undefined);
      }
    };
    await waitForRuntimeStop(Promise.all([stop(), active.done]));
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.recoveryTimer);
    if (this.attachedSupervisor) {
      this.attachedSupervisor.setSessionRevokedHandler?.(undefined);
      this.attachedSupervisor = undefined;
    }
    // Shutdown detaches local readers. Persisted submissions are recovered by the next Controller.
    for (const turn of this.active.values()) {
      turn.cancellation.abort();
      turn.resolveDone();
    }
    await Promise.allSettled(this.projectionWrites);
    await this.eventSink.close().catch(() => undefined);
  }
}
