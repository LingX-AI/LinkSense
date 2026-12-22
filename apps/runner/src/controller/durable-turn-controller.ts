import { createHash } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";
import type { Logger } from "pino";
import {
  AI_HARNESS_TURN_FAILED,
  RUNNER_HARNESS_MISMATCH,
  aiHarnessKindSchema,
  RUNNER_TURN_INTERRUPT_NOT_ACTIVE,
  RUNNER_TURN_INTERRUPT_REQUESTED,
  coreMcpServerKey,
  reasoningEffortSchema,
  runnerHarnessStatusInputSchema,
  runtimeAiHarnessHeader,
  runtimeBindingOwnerHeader,
  runtimeBindingEpochHeader,
  runtimeServiceSessionHeader,
  runtimeWorkspaceHeader,
  type AiHarnessKind,
  type HarnessExecutionScope,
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
import { DurableTurnProjector } from "../harness/durable-projection.js";
import { durableTurnRequestFingerprint } from "../harness/durable-request-fingerprint.js";
import { HttpRunnerEventSink } from "../event-sink.js";
import { WorkspaceManager } from "../workspace/workspace-manager.js";
import { HarnessBindingClientError } from "../harness/binding-client.js";
import { HarnessSupervisorUnavailableError } from "./harness-supervisor.js";
import type { HarnessSupervisor } from "./harness-supervisor.js";
import type { WorkerManager } from "./worker-manager.js";
import type { WorkerRequestTrace } from "./worker-lifecycle.js";
import { ownerWorkerSecret } from "./storage-key.js";

const preparedDurableTurnSchema = z.strictObject({
  promptText: z.string(),
  promptInitialText: z.string(),
  readableAttachmentPaths: z.array(z.string()),
  workspacePath: z.string().min(1),
  workspaceDirectory: z.string().min(1),
  mcpServerUrl: z.string().min(1),
  gatewayToken: z.string().min(1),
  gatewayLeaseId: z.uuid(),
});
type PreparedDurableTurn = z.infer<typeof preparedDurableTurnSchema>;

const controllerMetaSchema = z.strictObject({
  serviceSessionId: z.uuid().nullable(),
});

const launchPreparedTurnSchema = preparedDurableTurnSchema.pick({
  readableAttachmentPaths: true,
  workspacePath: true,
  workspaceDirectory: true,
  mcpServerUrl: true,
  gatewayToken: true,
  gatewayLeaseId: true,
}).extend({
  // Persisted by newer Controllers so an unproved submit can be reconciled
  // after a crash without calling the Worker prepare boundary again.
  promptText: z.string().optional(),
  promptInitialText: z.string().optional(),
});
type LaunchPreparedTurn = z.infer<typeof launchPreparedTurnSchema>;

const launchResumeSchema = z.strictObject({
  model: z.string().min(1),
  modelProviderRevision: z.number().int().positive(),
  reasoningEffort: reasoningEffortSchema,
  collaborationMode: z.enum(["default", "plan"]).optional(),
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

function launchPreparedTurnOf(prepared: PreparedDurableTurn): LaunchPreparedTurn {
  return {
    promptText: prepared.promptText,
    promptInitialText: prepared.promptInitialText,
    readableAttachmentPaths: prepared.readableAttachmentPaths,
    workspacePath: prepared.workspacePath,
    workspaceDirectory: prepared.workspaceDirectory,
    mcpServerUrl: prepared.mcpServerUrl,
    gatewayToken: prepared.gatewayToken,
    gatewayLeaseId: prepared.gatewayLeaseId,
  };
}

function launchResumeOf(
  body: z.infer<typeof startTurnBodySchema>,
): z.infer<typeof launchResumeSchema> {
  return {
    model: body.model,
    modelProviderRevision: body.modelProvider.revision,
    reasoningEffort: body.reasoningEffort,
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
  conversationId: string;
  workspace: string | undefined;
  projectionTurnId: string;
  ownerId: string;
  harness: AiHarnessKind;
  runtimeGeneration: string;
  serviceSessionId: string | undefined;
  sessionId: string;
  runId: string;
  submissionId: string | null;
  gatewayLeaseId: string;
  workerFence: DurableWorkerFence | undefined;
  interrupted: boolean;
  /** Two-phase interrupt: request accepted locally, provider cancel submitted. */
  cancelState: "none" | "requested" | "submitted" | "failed";
  finishing: boolean;
  cancellation: AbortController;
  done: Promise<void>;
  resolveDone: () => void;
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

function durableStartFingerprint(body: DurableHarnessTurnBody): string {
  return durableTurnRequestFingerprint(body);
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
 * back through the Controller event outbox. DSH and deployments without a
 * ready Supervisor keep proxying to the existing Worker implementation.
 */
export class DurableTurnController {
  private readonly config: RunnerConfig;
  private readonly workers: WorkerManager;
  private readonly getSupervisor: () => HarnessSupervisor | undefined;
  private readonly logger: Logger;
  private readonly stateRoot: string;
  private readonly workspaceManager: WorkspaceManager;
  private readonly operations: StartOperationStore;
  private readonly steers: SteerOperationStore;
  private readonly eventSink: HttpRunnerEventSink;
  private readonly locks = new Map<string, Promise<void>>();
  private readonly pending = new Map<string, PendingDurableStart>();
  private readonly active = new Map<string, ActiveDurableTurn>();
  private readonly serviceSessions = new Map<string, string>();
  private initialization: Promise<void> | undefined;
  private recoveryRun: Promise<void> | undefined;
  private readonly recoveryTimer: ReturnType<typeof setInterval>;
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
        serviceSessionIdForConversation: (conversationId) =>
          this.serviceSessions.get(conversationId),
      },
    );
    this.recoveryTimer = setInterval(() => {
      if (this.closed || !this.getSupervisor()) return;
      void this.recoverPendingTurns().catch((error: unknown) => {
        this.logger.warn(
          { errorClass: error instanceof Error ? error.name : "unknown" },
          "durable controller recovery scan failed",
        );
      });
    }, 5_000);
    this.recoveryTimer.unref?.();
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
    const temporary = `${filePath}.tmp-${process.pid}`;
    await writeFile(temporary, JSON.stringify(record), { mode: 0o600 });
    await rename(temporary, filePath);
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
        { conversationId, errorClass: error instanceof Error ? error.name : "unknown" },
        "durable launch record is unavailable",
      );
      return null;
    }
  }

  private async clearLaunchRecord(conversationId: string): Promise<void> {
    try {
      await unlink(this.launchRecordPath(conversationId));
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        this.logger.warn(
          { conversationId, errorClass: error instanceof Error ? error.name : "unknown" },
          "durable launch record cleanup failed",
        );
      }
    }
  }

  private coreMcpServers(
    ownerId: string,
    harness: AiHarnessKind,
    serviceSessionId: string | undefined,
    prepared: Pick<LaunchPreparedTurn, "mcpServerUrl" | "workspacePath">,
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
      for (const conversationId of conversations) {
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
              { conversationId, errorClass: error instanceof Error ? error.name : "unknown" },
              "durable controller metadata is unavailable",
            );
          }
        }
      }
      try {
        await this.eventSink.restore();
      } catch (error) {
        this.logger.warn(
          { errorClass: error instanceof Error ? error.name : "unknown" },
          "durable controller outbox restoration failed",
        );
      }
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
    if (this.closed) return null;
    const base = `/conversations/${input.ctx.conversationId}`;
    if (!input.pathname.startsWith(base)) return null;
    const relative = input.pathname.slice(base.length);
    const { ctx } = input;

    if (input.method === "POST" && relative === "/turns/start") {
      if (!this.readySupervisor(ctx.harness)) return null;
      const parsed = startTurnBodySchema.safeParse(input.body);
      if (!parsed.success) return errorResponse(400, "RUNNER_TURN_START_INVALID");
      if (parsed.data.harness !== ctx.harness) {
        return errorResponse(409, RUNNER_HARNESS_MISMATCH);
      }
      return await this.startTurn(ctx, parsed.data);
    }
    const startMatch = /^\/turns\/start\/([0-9a-f-]{36})$/u.exec(relative);
    if (input.method === "GET" && startMatch?.[1]) {
      if (!this.readySupervisor(ctx.harness)) return null;
      return await this.getStartOperation(ctx, startMatch[1]);
    }
    const sealMatch = /^\/turns\/start\/([0-9a-f-]{36})\/seal$/u.exec(relative);
    if (input.method === "POST" && sealMatch?.[1]) {
      if (!this.readySupervisor(ctx.harness)) return null;
      const parsed = sealStartOperationBodySchema.safeParse(input.body);
      if (!parsed.success) return errorResponse(400, "RUNNER_TURN_START_INVALID");
      return await this.sealStartOperation(ctx, sealMatch[1], parsed.data);
    }
    const interruptMatch = /^\/turns\/start\/([0-9a-f-]{36})\/interrupt$/u.exec(relative);
    if (input.method === "POST" && interruptMatch?.[1]) {
      if (!this.readySupervisor(ctx.harness)) return null;
      const parsed = sealStartOperationBodySchema.safeParse(input.body);
      if (!parsed.success) return errorResponse(400, "TURN_INTERRUPT_REQUEST_FAILED");
      return await this.interruptStartOperation(ctx, interruptMatch[1], parsed.data);
    }
    if (input.method === "POST" && relative === "/harness/status") {
      if (!this.readySupervisor(ctx.harness)) return null;
      const parsed = runnerHarnessStatusInputSchema.safeParse(input.body);
      if (!parsed.success) return errorResponse(400, "RUNNER_RECOVERY_INVALID");
      if (parsed.data.harness !== ctx.harness) {
        return errorResponse(409, RUNNER_HARNESS_MISMATCH);
      }
      return await this.harnessStatus(ctx, parsed.data);
    }
    if (input.method === "POST" && relative === "/turns/steer") {
      if (!this.readySupervisor(ctx.harness)) return null;
      return await this.steerTurn(ctx, input.body);
    }
    const steerMatch = /^\/turns\/steer\/([0-9a-f-]{36})$/u.exec(relative);
    if (input.method === "GET" && steerMatch?.[1]) {
      if (!this.readySupervisor(ctx.harness)) return null;
      return await this.getSteerOperation(ctx, steerMatch[1]);
    }
    return null;
  }

  private async startTurn(
    ctx: DurableTurnRequestContext,
    body: DurableHarnessTurnBody,
  ): Promise<DurableTurnResponse> {
    const supervisor = this.readySupervisor(body.harness);
    if (!supervisor) return { statusCode: 200, body: { error_code: "RUNNER_START_OPERATION_UNAVAILABLE" } };
    const fingerprint = durableStartFingerprint(body);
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
          const pending = this.pending.get(ctx.conversationId);
          const active = this.active.get(ctx.conversationId);
          if (
            existing.status === "starting" &&
            (pending?.projectionTurnId === existing.projectionTurnId ||
              active?.projectionTurnId === existing.projectionTurnId)
          ) {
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
        { conversationId: ctx.conversationId, errorClass: error instanceof Error ? error.name : "unknown" },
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
        gatewayToken: preparedTurn.gatewayToken,
        workspace: preparedTurn.workspaceDirectory,
        workspaceHeader: preparedTurn.workspacePath,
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
          model: body.model,
          modelProviderRevision: body.modelProvider.revision,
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
      const submittingRecord = activeLaunchRecord();
      await this.writeLaunchRecord({
        ...submittingRecord,
        phase: "submitting",
        binding: {
          ...submittingRecord.binding,
          // Preserve whether this session had a prior run so recovery can
          // choose the initial vs. resumed prompt exactly as the first attempt.
          runId: binding!.runId,
        },
        updatedAt: new Date().toISOString(),
      });
      const submitted = await supervisor.prompt({
        sessionId: opened.sessionId,
        prompt,
      });
      const submissionId = submitted.submissionId;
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
            errorClass: error instanceof Error ? error.name : "unknown",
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
          },
        });
        let resolveDone: () => void = () => undefined;
        const done = new Promise<void>((resolve) => {
          resolveDone = resolve;
        });
        const interrupted = this.pending.get(ctx.conversationId)?.interrupted ??
          await this.operations.isInterruptRequested(ctx.conversationId, body.projectionTurnId);
        const entry: ActiveDurableTurn = {
          conversationId: ctx.conversationId,
          workspace: ctx.workspace,
          projectionTurnId: body.projectionTurnId,
          ownerId: body.ownerId,
          harness: body.harness,
          runtimeGeneration: body.expectedRuntimeGeneration,
          serviceSessionId: ctx.serviceSessionId,
          sessionId: opened.sessionId,
          runId: opened.runId,
          submissionId,
          gatewayLeaseId: preparedForTurn.gatewayLeaseId,
          workerFence: workerFenceForBinding(binding),
          interrupted,
          cancelState: "none",
          finishing: false,
          cancellation: new AbortController(),
          done,
          resolveDone,
        };
        this.pending.delete(ctx.conversationId);
        this.active.set(ctx.conversationId, entry);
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
        return { entry, state: succeeded };
      });
      state = activeEntry.state;
      const activeTurn = activeEntry.entry;
      const activeProjector = projector;
      projector = undefined;
      void this.runTurn(activeTurn, activeProjector).catch((error: unknown) => {
        this.logger.error(
          {
            conversationId: activeTurn.projectionTurnId,
            errorClass: error instanceof Error ? error.name : "unknown",
          },
          "durable turn projection crashed",
        );
      });
      return { statusCode: 200, body: projectStartOperation(state) };
    } catch (error) {
      if (projector && !openedSession) {
        // Nothing was projected before the session was attached.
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
      });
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
          errorClass: error instanceof Error ? error.name : "unknown",
          err: error,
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
            errorClass: error instanceof Error ? error.name : "unknown",
          },
          "durable failed-start binding cleanup failed",
        );
      }
      if (openedSession) {
        await supervisor.revokeSession(openedSession.sessionId).catch(() => undefined);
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
          await this.operations.update(latest, {
            status: "failed",
            errorCode: input.interrupted
              ? "RUNNER_TURN_START_SEALED"
              : "RUNNER_TURN_START_FAILED",
          });
        }
      } catch (error) {
        this.logger.warn(
          {
            conversationId: ctx.conversationId,
            projectionTurnId: body.projectionTurnId,
            errorClass: error instanceof Error ? error.name : "unknown",
          },
          "durable failed-start operation cleanup failed",
        );
      }
    });
    await this.clearLaunchRecord(ctx.conversationId);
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
          errorClass: error instanceof Error ? error.name : "unknown",
        },
        "durable worker turn release failed",
      );
    }
  }

  private async runTurn(
    turn: ActiveDurableTurn,
    projector: DurableTurnProjector,
    options: { replayOnly?: boolean } = {},
  ): Promise<void> {
    const supervisor = this.getSupervisor();
    const replayOnly = options.replayOnly === true;
    let status: "completed" | "interrupted" | "failed" =
      turn.interrupted ? "interrupted" : "completed";
    let fullText = "";
    let streamError: unknown;
    try {
      if (!supervisor) throw new Error("durable supervisor is unavailable");
      if (turn.interrupted && !replayOnly) {
        await supervisor.cancel(turn.sessionId).catch((error: unknown) => {
          this.logger.warn(
            { sessionId: turn.sessionId, errorClass: error instanceof Error ? error.name : "unknown" },
            "durable turn cancel failed",
          );
        });
      }
      let stream: Awaited<ReturnType<HarnessSupervisor["readStream"]>>;
      if (replayOnly) {
        stream = await supervisor.readStream(turn.sessionId, {
          type: "latest-api-response",
        });
      } else {
        if (turn.submissionId === null) {
          throw new Error("durable turn has no submission id");
        }
        stream = await supervisor.readStream(turn.sessionId, {
          type: "submission",
          submissionId: turn.submissionId,
        });
      }
      const drivePromise = replayOnly
        ? undefined
        : supervisor.drive(turn.sessionId, turn.cancellation.signal);
      let driveError: unknown;
      try {
        for await (const rawPart of stream.fullStream) {
          const part = rawPart as {
            type?: unknown;
            text?: unknown;
            toolCallId?: unknown;
            toolName?: unknown;
            error?: unknown;
            finishReason?: unknown;
          };
          const type = String(part.type ?? "");
          if (type === "text-delta") {
            const delta = typeof part.text === "string" ? part.text : "";
            if (delta.length > 0) {
              fullText += delta;
              await projector.pushText(fullText);
            }
          } else if (type === "tool-call") {
            await projector.toolStarted(
              String(part.toolCallId ?? ""),
              String(part.toolName ?? "tool"),
            );
          } else if (
            type === "tool-result" || type === "tool-error" || type === "tool-output-denied"
          ) {
            await projector.toolCompleted(
              String(part.toolCallId ?? ""),
              String(part.toolName ?? "tool"),
            );
          } else if (type === "error") {
            streamError = part.error ?? new Error("durable harness stream error");
            status = turn.interrupted ? "interrupted" : "failed";
            turn.cancellation.abort();
          } else if (type === "finish") {
            if (part.finishReason === "error" || part.finishReason === "content-filter") {
              status = turn.interrupted ? "interrupted" : "failed";
            }
          }
        }
      } catch (error) {
        streamError = error;
        status = turn.interrupted ? "interrupted" : "failed";
        turn.cancellation.abort();
      }
      if (drivePromise !== undefined) {
        try {
          await drivePromise;
        } catch (error) {
          driveError = error;
          status = turn.interrupted ? "interrupted" : "failed";
        }
      }
      if (streamError || driveError) {
        this.logger.warn(
          {
            sessionId: turn.sessionId,
            projectionTurnId: turn.projectionTurnId,
            errorClass: streamError instanceof Error
              ? streamError.name
              : driveError instanceof Error
                ? driveError.name
                : "unknown",
            err: streamError ?? driveError,
          },
          "durable turn stream ended with an error",
        );
      }
      if (turn.interrupted) status = "interrupted";
      let finalText = fullText;
      if (finalText.length === 0) {
        try {
          finalText = await stream.text;
        } catch {
          finalText = "";
        }
      }
      const terminal = await projector.complete(
        finalText.length > 0 ? finalText : null,
        status,
      );
      if (!terminal) {
        this.logger.warn(
          { sessionId: turn.sessionId, projectionTurnId: turn.projectionTurnId },
          "durable projector was already terminal with a different status",
        );
      }
      await this.eventSink.flushConversation(turn.conversationId, 60_000).catch((error: unknown) => {
        this.logger.warn(
          {
            conversationId: turn.conversationId,
            errorClass: error instanceof Error ? error.name : "unknown",
          },
          "durable terminal event flush failed",
        );
      });
    } catch (error) {
      status = turn.interrupted ? "interrupted" : "failed";
      this.logger.error(
        {
          sessionId: turn.sessionId,
          projectionTurnId: turn.projectionTurnId,
          errorClass: error instanceof Error ? error.name : "unknown",
        },
        "durable turn execution failed",
      );
      try {
        await projector.complete(fullText.length > 0 ? fullText : null, status);
        await this.eventSink.flushConversation(turn.conversationId, 30_000);
      } catch (projectorError) {
        this.logger.warn(
          {
            conversationId: turn.conversationId,
            errorClass: projectorError instanceof Error ? projectorError.name : "unknown",
          },
          "durable failure projection failed",
        );
      }
    }
    await this.finalizeTurn(turn, status);
  }

  private async finalizeTurn(
    turn: ActiveDurableTurn,
    status: "completed" | "interrupted" | "failed",
  ): Promise<void> {
    turn.finishing = true;
    const supervisor = this.getSupervisor();
    if (supervisor) {
      try {
        await supervisor.advanceBinding(turn.sessionId, {
          phase: status === "completed" ? "idle" : status,
        });
      } catch (error) {
        this.logger.warn(
          {
            conversationId: turn.conversationId,
            projectionTurnId: turn.projectionTurnId,
            errorClass: error instanceof Error ? error.name : "unknown",
          },
          "durable terminal binding update failed",
        );
      }
    }
    const ctx: DurableTurnRequestContext = {
      conversationId: turn.conversationId,
      ownerId: turn.ownerId,
      harness: turn.harness,
      workspace: turn.workspace,
      serviceSessionId: turn.serviceSessionId,
      trace: { requestId: `durable-${turn.projectionTurnId}` },
    };
    await this.releaseWorkerTurn(
      ctx,
      turn.projectionTurnId,
      turn.gatewayLeaseId || undefined,
      turn.workerFence,
    );
    await this.withLock(turn.conversationId, async () => {
      if (this.active.get(turn.conversationId) === turn) {
        this.active.delete(turn.conversationId);
      }
      await this.clearLaunchRecord(turn.conversationId);
    });
    if (status !== "completed" && supervisor) {
      await supervisor.revokeSession(turn.sessionId).catch(() => undefined);
    }
    turn.resolveDone();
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
      if (current.status === "starting") {
        const pending = this.pending.get(ctx.conversationId);
        const active = this.active.get(ctx.conversationId);
        if (
          pending?.projectionTurnId !== current.projectionTurnId &&
          active?.projectionTurnId !== current.projectionTurnId
        ) {
          current = await this.operations.update(current, {
            status: "failed",
            errorCode: await this.operations.isInterruptRequested(
              ctx.conversationId,
              current.projectionTurnId,
            )
              ? "RUNNER_TURN_START_SEALED"
              : "RUNNER_TURN_START_FAILED",
          });
        }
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
          const pending = this.pending.get(ctx.conversationId);
          const active = this.active.get(ctx.conversationId);
          if (existing.status === "starting") {
            if (
              pending?.projectionTurnId === existing.projectionTurnId ||
              active?.projectionTurnId === existing.projectionTurnId
            ) {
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
        { conversationId: ctx.conversationId, errorClass: error instanceof Error ? error.name : "unknown" },
        "durable start operation seal failed",
      );
      return errorResponse(503, "RUNNER_START_OPERATION_SEAL_UNAVAILABLE");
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
        active.cancellation.abort();
        // Phase 1 acknowledges the stop request; phase 2 submits and confirms
        // the provider cancellation exactly once. A retry only re-submits when
        // the prior submission explicitly failed, never duplicating a stop.
        if (active.cancelState === "none" || active.cancelState === "failed") {
          active.cancelState = "requested";
          const supervisor = this.getSupervisor();
          if (supervisor) {
            void supervisor
              .cancel(active.sessionId)
              .then(async (result) => {
                active.cancelState = "submitted";
                this.logger.info(
                  {
                    sessionId: active.sessionId,
                    cancelSubmissionId: result.submissionId,
                  },
                  "durable interrupt cancel submitted",
                );
              })
              .catch((error: unknown) => {
                active.cancelState = "failed";
                this.logger.warn(
                  { sessionId: active.sessionId, errorClass: error instanceof Error ? error.name : "unknown" },
                  "durable interrupt cancel failed",
                );
              });
          } else {
            active.cancelState = "failed";
          }
        }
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
      const active = this.active.get(ctx.conversationId);
      if (active?.projectionTurnId === input.projectionTurnId) {
        return { statusCode: 200, body: { status: "running" } satisfies RunnerHarnessStatus };
      }
      if (delivery === "pending") {
        await this.eventSink.publishBatch(ctx.conversationId, [{
          harness: input.harness,
          runtimeGeneration: input.expectedRuntimeGeneration,
          turnId: input.projectionTurnId,
          eventType: "conversation.status.changed",
          visibility: "user_visible",
          payload: {
            schema_version: 1,
            turn_status: "failed",
            error_code: AI_HARNESS_TURN_FAILED,
          },
        }]);
        return { statusCode: 200, body: { status: "failed" } satisfies RunnerHarnessStatus };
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
    const active = this.active.get(ctx.conversationId);
    if (
      !active ||
      active.projectionTurnId !== body.projectionTurnId ||
      active.harness !== body.harness ||
      active.ownerId !== body.ownerId ||
      active.finishing ||
      active.interrupted
    ) {
      return null;
    }
    if (active.harness === "claude" || active.harness === "dsh") {
      return errorResponse(409, "AI_HARNESS_UNSUPPORTED");
    }
    const inputFingerprint = createHash("sha256").update(body.text).digest("hex");
    let state: AlternativeSteerOperationState;
    try {
      const created = await this.withLock(ctx.conversationId, async () => {
        await this.bindConversation(ctx.conversationId, ctx.ownerId, ctx.serviceSessionId);
        const previous = await this.steers.readAlternative(ctx.conversationId, body.operationId);
        if (previous) {
          if (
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
        return { state: starting, created: true as const };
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
        await supervisor.steer(active.sessionId, body.text);
        state = await this.withLock(ctx.conversationId, () =>
          this.steers.settleAlternative(created.state, "succeeded"));
      } catch (error) {
        this.logger.warn(
          {
            conversationId: ctx.conversationId,
            operationId: body.operationId,
            errorClass: error instanceof Error ? error.name : "unknown",
          },
          "durable steer failed",
        );
        state = await this.withLock(ctx.conversationId, () =>
          this.steers.settleAlternative(created.state, "failed"));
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
          errorClass: error instanceof Error ? error.name : "unknown",
        },
        "durable steer operation failed",
      );
      return errorResponse(409, "TURN_STEER_REQUEST_FAILED");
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
    const supervisor = this.getSupervisor();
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
            errorClass: error instanceof Error ? error.name : "unknown",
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
      ...(record.serviceSessionId === null
        ? {}
        : { serviceSessionId: record.serviceSessionId }),
    };
    let claimed: { binding: HarnessSessionBinding; acquired: boolean };
    try {
      claimed = await supervisor.claimBinding(identity);
    } catch (error) {
      if (error instanceof HarnessBindingClientError && error.statusCode === 409) {
        this.logger.debug(
          {
            conversationId: record.conversationId,
            projectionTurnId: record.projectionTurnId,
          },
          "durable launch recovery skipped: lease is held by another owner",
        );
        return;
      }
      this.logger.warn(
        {
          conversationId: record.conversationId,
          projectionTurnId: record.projectionTurnId,
          errorClass: error instanceof Error ? error.name : "unknown",
        },
        "durable launch recovery could not claim binding lease",
      );
      return;
    }
    const binding = claimed.binding;
    if (!claimed.acquired) {
      await this.cleanupRecoveredLaunch(supervisor, record, binding, false);
      return;
    }
    const submitting =
      record.phase === "submitting" &&
      record.submissionId === null &&
      record.preparedTurn !== null &&
      record.resume !== null &&
      record.opened !== null;
    const resumable =
      binding.phase === "active" &&
      (submitting ||
        ((record.phase === "submitted" || record.phase === "active") &&
          record.submissionId !== null &&
          record.preparedTurn !== null &&
          record.resume !== null &&
          record.opened !== null));
    if (!resumable) {
      await this.cleanupRecoveredLaunch(supervisor, record, binding, true);
      return;
    }
    const prepared = record.preparedTurn!;
    const resume = record.resume!;
    try {
      const opened = await supervisor.openSession({
        ...identity,
        model: resume.model,
        reasoningEffort: resume.reasoningEffort,
        gatewayToken: prepared.gatewayToken,
        workspace: prepared.workspaceDirectory,
        workspaceHeader: prepared.workspacePath,
        ...(resume.collaborationMode === undefined
          ? {}
          : { collaborationMode: resume.collaborationMode }),
        ...(resume.goal === undefined ? {} : { goal: resume.goal }),
        readableAttachmentPaths: prepared.readableAttachmentPaths,
        mcpServers: this.coreMcpServers(
          record.ownerId,
          record.harness,
          record.serviceSessionId ?? undefined,
          prepared,
          workerFenceForBinding(binding),
        ),
        runIncarnationId: binding.runIncarnationId ?? record.opened!.runIncarnationId,
        executionScope: {
          workspace: prepared.workspaceDirectory,
          workspaceHeader: prepared.workspacePath,
          sandboxId: binding.sandboxId,
          model: resume.model,
          modelProviderRevision: resume.modelProviderRevision,
        },
      });
      const submissionId = submitting ? null : record.submissionId!;
      const projector = await DurableTurnProjector.open({
        conversationId: record.conversationId,
        harness: record.harness,
        runtimeGeneration: record.runtimeGeneration,
        turnId: record.projectionTurnId,
        submissionId,
        bindingLeaseEpoch: binding.ownerLeaseEpoch ?? 0,
        sink: this.eventSink,
      });
      if (!submitting) {
        const latest = await this.operations.read(
          record.conversationId,
          record.projectionTurnId,
        ).catch(() => null);
        if (latest?.status === "starting") {
          await this.operations.update(latest, {
            status: "succeeded",
            result: {
              harness: record.harness,
              codexThreadId: null,
              codexTurnId: null,
            },
          }).catch(() => undefined);
        }
      }
      const interrupted = await this.operations
        .isInterruptRequested(record.conversationId, record.projectionTurnId)
        .catch(() => false);
      let cancelState: ActiveDurableTurn["cancelState"] = "none";
      if (interrupted && !submitting) {
        // A stop request that survived the crash is re-submitted before the
        // recovered stream is driven, so the native provider is actually fenced.
        cancelState = "requested";
        try {
          await supervisor.cancel(opened.sessionId);
          cancelState = "submitted";
        } catch (error) {
          cancelState = "failed";
          this.logger.warn(
            {
              sessionId: opened.sessionId,
              projectionTurnId: record.projectionTurnId,
              errorClass: error instanceof Error ? error.name : "unknown",
            },
            "recovered durable interrupt cancel failed",
          );
        }
      }
      let resolveDone: () => void = () => undefined;
      const done = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
      const turn: ActiveDurableTurn = {
        conversationId: record.conversationId,
        workspace: prepared.workspaceDirectory,
        projectionTurnId: record.projectionTurnId,
        ownerId: record.ownerId,
        harness: record.harness,
        runtimeGeneration: record.runtimeGeneration,
        serviceSessionId: record.serviceSessionId ?? undefined,
        sessionId: opened.sessionId,
        runId: opened.runId,
        submissionId,
        gatewayLeaseId: prepared.gatewayLeaseId,
        workerFence: workerFenceForBinding(binding),
        interrupted,
        cancelState,
        finishing: false,
        cancellation: new AbortController(),
        done,
        resolveDone,
      };
      await this.writeLaunchRecord({
        ...record,
        phase: submitting ? "submitting" : "active",
        workspaceHeader: prepared.workspacePath,
        binding: {
          sessionId: opened.sessionId,
          sandboxId: binding.sandboxId,
          runId: submitting ? record.binding.runId : opened.runId,
          revision: binding.revision,
          ownerInstanceId: binding.ownerInstanceId ?? null,
          ownerLeaseEpoch: binding.ownerLeaseEpoch ?? 0,
        },
        opened: {
          sessionId: opened.sessionId,
          runId: opened.runId,
          runIncarnationId: opened.runIncarnationId,
        },
        updatedAt: new Date().toISOString(),
      });
      this.active.set(record.conversationId, turn);
      if (submitting) {
        void this.reconcileSubmittingTurn(
          supervisor,
          record,
          binding,
          prepared,
          projector,
          turn,
        ).catch((error: unknown) => {
          this.logger.error(
            {
              conversationId: record.conversationId,
              projectionTurnId: record.projectionTurnId,
              errorClass: error instanceof Error ? error.name : "unknown",
            },
            "recovered durable submission reconciliation crashed",
          );
        });
      } else if (projector.terminalStatus) {
        await this.finalizeTurn(turn, projector.terminalStatus);
      } else {
        void this.runTurn(turn, projector).catch((error: unknown) => {
          this.logger.error(
            {
              conversationId: record.conversationId,
              projectionTurnId: record.projectionTurnId,
              errorClass: error instanceof Error ? error.name : "unknown",
            },
            "recovered durable turn execution crashed",
          );
        });
      }
    } catch (error) {
      this.logger.warn(
        {
          conversationId: record.conversationId,
          projectionTurnId: record.projectionTurnId,
          errorClass: error instanceof Error ? error.name : "unknown",
        },
        "durable launch recovery could not resume session",
      );
      await this.cleanupRecoveredLaunch(supervisor, record, binding, true);
    }
  }

  private async settleRecoveredStartOperation(
    record: DurableLaunchRecord,
    outcome:
      | { status: "succeeded" }
      | {
          status: "failed";
          errorCode: "RUNNER_TURN_START_FAILED" | "RUNNER_TURN_START_SEALED";
        }
      | {
          status: "uncertain";
          errorCode: "RUNNER_TURN_START_RESULT_UNCERTAIN";
        },
  ): Promise<void> {
    try {
      const latest = await this.operations.read(
        record.conversationId,
        record.projectionTurnId,
      );
      if (latest?.status !== "starting") return;
      if (outcome.status === "succeeded") {
        await this.operations.update(latest, {
          status: "succeeded",
          result: {
            harness: record.harness,
            codexThreadId: null,
            codexTurnId: null,
          },
        });
      } else if (outcome.status === "failed") {
        await this.operations.update(latest, {
          status: "failed",
          errorCode: outcome.errorCode,
        });
      } else {
        await this.operations.update(latest, {
          status: "uncertain",
          errorCode: outcome.errorCode,
        });
      }
    } catch (error) {
      this.logger.warn(
        {
          conversationId: record.conversationId,
          projectionTurnId: record.projectionTurnId,
          errorClass: error instanceof Error ? error.name : "unknown",
        },
        "recovered durable start operation settlement failed",
      );
    }
  }

  private async reconcileSubmittingTurn(
    supervisor: HarnessSupervisor,
    record: DurableLaunchRecord,
    binding: HarnessSessionBinding,
    prepared: LaunchPreparedTurn,
    projector: DurableTurnProjector,
    turn: ActiveDurableTurn,
  ): Promise<void> {
    try {
      const outcome = await supervisor.drive(turn.sessionId, turn.cancellation.signal);
      if (outcome === "skipped") {
        const interrupted = turn.interrupted || await this.operations
          .isInterruptRequested(record.conversationId, record.projectionTurnId)
          .catch(() => false);
        if (interrupted) {
          turn.interrupted = true;
          await this.settleRecoveredStartOperation(record, {
            status: "failed",
            errorCode: "RUNNER_TURN_START_SEALED",
          });
          await projector.complete(null, "interrupted");
          await this.eventSink.flushConversation(record.conversationId, 30_000).catch(() => undefined);
          await this.finalizeTurn(turn, "interrupted");
          return;
        }
        // drive() proved there is neither a committed prompt nor an unfinished
        // turn in the durable session, so submitting it now cannot duplicate.
        const prompt = record.binding.runId === null
          ? prepared.promptInitialText
          : prepared.promptText;
        if (prompt === undefined) {
          throw new Error("durable launch record has no prompt payload");
        }
        const submitted = await supervisor.prompt({
          sessionId: turn.sessionId,
          prompt,
        });
        turn.submissionId = submitted.submissionId;
        await this.writeLaunchRecord({
          ...record,
          phase: "submitted",
          workspaceHeader: prepared.workspacePath,
          binding: {
            sessionId: turn.sessionId,
            sandboxId: binding.sandboxId,
            runId: turn.runId,
            revision: binding.revision,
            ownerInstanceId: binding.ownerInstanceId ?? null,
            ownerLeaseEpoch: binding.ownerLeaseEpoch ?? 0,
          },
          opened: {
            sessionId: turn.sessionId,
            runId: turn.runId,
            runIncarnationId: record.opened?.runIncarnationId ?? binding.runIncarnationId ?? "",
          },
          submissionId: submitted.submissionId,
          updatedAt: new Date().toISOString(),
        });
        await this.settleRecoveredStartOperation(record, { status: "succeeded" });
        await supervisor.advanceBinding(turn.sessionId, {
          submissionId: submitted.submissionId,
        }).catch((error: unknown) => {
          this.logger.warn(
            {
              conversationId: record.conversationId,
              projectionTurnId: record.projectionTurnId,
              errorClass: error instanceof Error ? error.name : "unknown",
            },
            "recovered durable submission binding update failed",
          );
        });
        await this.runTurn(turn, projector);
        return;
      }
      // A committed prompt or unfinished turn was driven to completion by
      // drive(); replay the latest durable response without submitting again.
      await this.settleRecoveredStartOperation(record, { status: "succeeded" });
      await this.runTurn(turn, projector, { replayOnly: true });
    } catch (error) {
      const status = turn.interrupted ? "interrupted" : "failed";
      this.logger.error(
        {
          conversationId: record.conversationId,
          projectionTurnId: record.projectionTurnId,
          errorClass: error instanceof Error ? error.name : "unknown",
        },
        "recovered durable submission reconciliation failed",
      );
      if (turn.interrupted) {
        await this.settleRecoveredStartOperation(record, {
          status: "failed",
          errorCode: "RUNNER_TURN_START_SEALED",
        });
      } else {
        await this.settleRecoveredStartOperation(record, {
          status: "uncertain",
          errorCode: "RUNNER_TURN_START_RESULT_UNCERTAIN",
        });
      }
      try {
        await projector.complete(null, status);
        await this.eventSink.flushConversation(record.conversationId, 30_000);
      } catch {
        // best-effort terminal projection
      }
      await this.finalizeTurn(turn, status);
    }
  }

  private async cleanupRecoveredLaunch(
    supervisor: HarnessSupervisor,
    record: DurableLaunchRecord,
    binding: HarnessSessionBinding,
    ownsLease: boolean,
  ): Promise<void> {
    const interrupted = await this.operations
      .isInterruptRequested(record.conversationId, record.projectionTurnId)
      .catch(() => false);
    if (ownsLease && (binding.phase === "reserved" || binding.phase === "active")) {
      try {
        await supervisor.updateBinding({
          ownerId: record.ownerId,
          conversationId: record.conversationId,
          runtimeGeneration: record.runtimeGeneration,
          harness: record.harness,
          ...(record.serviceSessionId === null
            ? {}
            : { serviceSessionId: record.serviceSessionId }),
          expectedRevision: binding.revision,
          ...(binding.ownerInstanceId
            ? { expectedOwnerInstanceId: binding.ownerInstanceId }
            : {}),
          ...(binding.ownerLeaseEpoch === undefined
            ? {}
            : { expectedLeaseEpoch: binding.ownerLeaseEpoch }),
          projectionTurnId: record.projectionTurnId,
          phase: interrupted ? "interrupted" : "failed",
        });
      } catch (error) {
        this.logger.warn(
          {
            conversationId: record.conversationId,
            projectionTurnId: record.projectionTurnId,
            errorClass: error instanceof Error ? error.name : "unknown",
          },
          "recovered launch binding cleanup failed",
        );
      }
    }
    if (ownsLease) {
      await supervisor.revokeSession(binding.sessionId).catch(() => undefined);
      await supervisor.releaseBinding(
        {
          ownerId: record.ownerId,
          conversationId: record.conversationId,
          runtimeGeneration: record.runtimeGeneration,
          harness: record.harness,
          ...(record.serviceSessionId === null
            ? {}
            : { serviceSessionId: record.serviceSessionId }),
        },
        binding,
      ).catch(() => undefined);
    }
    if (ownsLease && record.preparedTurn) {
      await this.releaseWorkerTurn(
        {
          conversationId: record.conversationId,
          ownerId: record.ownerId,
          harness: record.harness,
          workspace: record.workspaceHeader ?? undefined,
          serviceSessionId: record.serviceSessionId ?? undefined,
          trace: { requestId: `durable-recovery-${record.projectionTurnId}` },
        },
        record.projectionTurnId,
        record.preparedTurn.gatewayLeaseId,
        workerFenceForBinding(binding),
      );
    }
    try {
      const latest = await this.operations.read(
        record.conversationId,
        record.projectionTurnId,
      );
      if (latest?.status === "starting") {
        await this.operations.update(latest, {
          status: "failed",
          errorCode: interrupted
            ? "RUNNER_TURN_START_SEALED"
            : "RUNNER_TURN_START_FAILED",
        });
      }
    } catch {
      // best effort operation settlement
    }
    await this.clearLaunchRecord(record.conversationId);
  }

  async closeConversation(ownerId: string, conversationId: string): Promise<void> {
    await this.ensureInitialized().catch(() => undefined);
    try {
      if (this.workspaceManager.ownerFor(conversationId) !== ownerId) return;
    } catch {
      this.workspaceManager.bindOwner(conversationId, ownerId);
    }
    const pending = this.pending.get(conversationId);
    if (pending) pending.interrupted = true;
    const active = this.active.get(conversationId);
    const supervisor = this.getSupervisor();
    if (active) {
      active.interrupted = true;
      active.cancellation.abort();
      if (supervisor) {
        await supervisor.cancel(active.sessionId).catch(() => undefined);
        await supervisor.revokeSession(active.sessionId).catch(() => undefined);
      }
      await Promise.race([
        active.done,
        new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
      ]);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.recoveryTimer);
    const activeTurns = [...this.active.values()];
    for (const turn of activeTurns) {
      if (!turn.finishing) {
        turn.interrupted = true;
        turn.cancellation.abort();
      }
    }
    const supervisor = this.getSupervisor();
    if (supervisor) {
      for (const turn of activeTurns) {
        if (!turn.finishing) {
          await supervisor.cancel(turn.sessionId).catch(() => undefined);
        }
      }
    }
    await Promise.allSettled(activeTurns.map((turn) => turn.done));
    await this.eventSink.close().catch(() => undefined);
  }
}

