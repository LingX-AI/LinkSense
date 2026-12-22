import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";
import type { Logger } from "pino";
import {
  AI_HARNESS_TURN_FAILED,
  RUNNER_HARNESS_MISMATCH,
  RUNNER_TURN_INTERRUPT_NOT_ACTIVE,
  RUNNER_TURN_INTERRUPT_REQUESTED,
  coreMcpServerKey,
  runnerHarnessStatusInputSchema,
  runtimeAiHarnessHeader,
  runtimeServiceSessionHeader,
  runtimeWorkspaceHeader,
  type AiHarnessKind,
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
  submissionId: string;
  gatewayLeaseId: string;
  interrupted: boolean;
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
  return createHash("sha256").update(JSON.stringify([
    body.context.userInput,
    body.model,
    body.reasoningEffort,
    body.modelProvider.revision,
    body.modelProvider.baseUrl,
    body.modelProvider.protocolMode,
    body.modelProvider.modelContextWindow,
    body.modelProvider.pricing,
    body.modelProvider.privacyMasking?.revision ?? null,
    body.context.attachments,
    body.context.selectedKnowledgeBases ?? [],
    ...(body.context.applicationInstructions === undefined
      ? [] : [body.context.applicationInstructions]),
    ...(body.collaborationMode === "plan" ? [{ collaborationMode: "plan" }] : []),
    ...(body.goal
      ? [{ objective: body.goal.objective, tokenBudget: body.goal.tokenBudget ?? null }]
      : []),
    ...(body.context.approvedPlanText ? [{ approvedPlanText: body.context.approvedPlanText }] : []),
    ...(body.operationKind === "compact" ? [{ operationKind: "compact" }] : []),
  ])).digest("hex");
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
    let openedSession: { sessionId: string; runId: string } | undefined;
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

      const workerResponse = await this.requestWorker(
        ctx,
        `/conversations/${ctx.conversationId}/turns/durable/prepare`,
        "POST",
        body,
        120_000,
      );
      preparedTurn = preparedDurableTurnSchema.parse(workerResponse);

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
        mcpServers: {
          [coreMcpServerKey]: {
            type: "http",
            url: preparedTurn.mcpServerUrl,
            headers: {
              authorization: `Bearer ${ownerWorkerSecret(
                body.ownerId,
                this.config.LINKSENSE_RUNNER_SHARED_SECRET,
                ctx.serviceSessionId,
              )}`,
              "x-linksense-owner-id": body.ownerId,
              [runtimeAiHarnessHeader]: body.harness,
              [runtimeWorkspaceHeader]: preparedTurn.workspacePath,
              ...(ctx.serviceSessionId === undefined
                ? {} : { [runtimeServiceSessionHeader]: ctx.serviceSessionId }),
            },
          },
        },
      });
      openedSession = { sessionId: opened.sessionId, runId: opened.runId };
      await supervisor.advanceBinding(opened.sessionId, {
        runId: opened.runId,
        phase: "active",
      });

      projector = await DurableTurnProjector.open({
        conversationId: ctx.conversationId,
        harness: body.harness,
        runtimeGeneration: body.expectedRuntimeGeneration,
        turnId: body.projectionTurnId,
        submissionId: null,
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
      const submitted = await supervisor.prompt({
        sessionId: opened.sessionId,
        prompt,
      });
      const submissionId = submitted.submissionId;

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
          interrupted,
          finishing: false,
          cancellation: new AbortController(),
          done,
          resolveDone,
        };
        this.pending.delete(ctx.conversationId);
        this.active.set(ctx.conversationId, entry);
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
  }

  private async requestWorker(
    ctx: DurableTurnRequestContext,
    requestPath: string,
    method: string,
    payload?: unknown,
    timeoutMs?: number,
  ): Promise<unknown> {
    const response = await this.workers.request(
      ctx.ownerId,
      requestPath,
      method,
      payload === undefined ? undefined : Buffer.from(JSON.stringify(payload)),
      timeoutMs,
      ctx.workspace,
      ctx.serviceSessionId,
      ctx.trace,
      ctx.harness,
    );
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
  ): Promise<void> {
    try {
      await this.workers.request(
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
      );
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
  ): Promise<void> {
    const supervisor = this.getSupervisor();
    let status: "completed" | "interrupted" | "failed" =
      turn.interrupted ? "interrupted" : "completed";
    let fullText = "";
    let streamError: unknown;
    try {
      if (!supervisor) throw new Error("durable supervisor is unavailable");
      if (turn.interrupted) {
        await supervisor.cancel(turn.sessionId).catch((error: unknown) => {
          this.logger.warn(
            { sessionId: turn.sessionId, errorClass: error instanceof Error ? error.name : "unknown" },
            "durable turn cancel failed",
          );
        });
      }
      const stream = await supervisor.readStream(turn.sessionId, {
        type: "submission",
        submissionId: turn.submissionId,
      });
      const drivePromise = supervisor.drive(turn.sessionId, turn.cancellation.signal);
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
      try {
        await drivePromise;
      } catch (error) {
        driveError = error;
        status = turn.interrupted ? "interrupted" : "failed";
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
    );
    await this.withLock(turn.conversationId, async () => {
      if (this.active.get(turn.conversationId) === turn) {
        this.active.delete(turn.conversationId);
      }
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
        const supervisor = this.getSupervisor();
        if (supervisor) {
          void supervisor.cancel(active.sessionId).catch((error: unknown) => {
            this.logger.warn(
              { sessionId: active.sessionId, errorClass: error instanceof Error ? error.name : "unknown" },
              "durable interrupt cancel failed",
            );
          });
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

