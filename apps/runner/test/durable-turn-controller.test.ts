import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { pino, type Logger } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import { parseRunnerConfig } from "../src/config.js";
import { HttpRunnerEventSink } from "../src/event-sink.js";
import { DurableTurnProjector } from "../src/harness/durable-projection.js";
import { modelFinishReceipt } from "../src/harness/model-finish.js";
import { buildControllerServer } from "../src/controller/server.js";
import {
  DurableTurnController,
  type DurableTurnRequestContext,
} from "../src/controller/durable-turn-controller.js";
import type { HarnessSupervisor } from "../src/controller/harness-supervisor.js";
import { WorkerManager } from "../src/controller/worker-manager.js";
import { deferred } from "./deferred.js";
import { RuntimeCleanupError } from "../src/runtime-cleanup.js";
import { RunnerEventOutboxStore } from "../src/workspace/event-outbox.js";
import { WorkspaceManager } from "../src/workspace/workspace-manager.js";
import { SteerOperationStore } from "../src/steer-operation.js";
import { LocalProcessWorkerProvider } from "../src/controller/local-process-worker-provider.js";
import { createLoggerOptions } from "../src/lib/logger.js";
import { harnessExecutionScopeSchema, runtimeServiceSessionHeader } from "@linksense/shared";

const ownerId = "01900000-0000-7000-8000-000000000002";
const conversationId = "01900000-0000-7000-8000-000000000001";
const projectionTurnId = "01900000-0000-7000-8000-000000000004";
const runtimeGeneration = "01900000-0000-7000-8000-000000000010";
const capabilityGeneration = "a".repeat(64);
const sessionId = "01900000-0000-7000-8000-000000000020";
const sandboxId = "01900000-0000-7000-8000-000000000021";
const gatewayLeaseId = "01900000-0000-7000-8000-000000000022";
const secret = "runner-555555555555555555555555555555";
const runnerInstanceId = "55555555-5555-4555-8555-555555555555";

const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function startBody(harness: "ai-sdk" | "dsh" = "ai-sdk") {
  return {
    harness,
    ownerId,
    projectionTurnId,
    appServerProcessLimit: 20,
    expectedRuntimeGeneration: runtimeGeneration,
    capabilityGeneration,
    model: "test-model",
    reasoningEffort: "medium" as const,
    modelProvider: {
      revision: 1,
      baseUrl: "https://models.example.test/v1",
      protocolMode: "native_responses" as const,
      apiKey: "test-provider-key",
    },
    context: {
      userInput: "run the durable turn",
      attachments: [],
      priorityPlugins: [],
      prioritySkills: [],
    },
    capabilities: [],
    environment: {},
  };
}

function context(): DurableTurnRequestContext {
  return {
    conversationId,
    ownerId,
    harness: "ai-sdk",
    workspace: "workspace",
    serviceSessionId: undefined,
    trace: { requestId: "request-1" },
  };
}

async function createController(options: {
  logger?: Logger;
  readableAttachmentPaths?: string[];
  recoveredCatalog?: Record<string, unknown>;
  workerCatalog?: { capabilityDigest: string; availableCapabilityIds: string[]; availableMcpServerIds: string[] };
  recoveredProvider?: ReturnType<typeof startBody>["modelProvider"] & {
    modelContextWindow?: number;
    modelAutoCompactTokenLimit?: number;
  };
  root?: string;
  blocksReadStream?: boolean;
  backend?: "legacy" | "world" | "unbound";
  holdEventDelivery?: boolean;
  minimumDeliveryEpoch?: number;
  supervisorOverrides?: Record<string, unknown>;
} = {}) {
  const root =
    options.root ??
    await mkdtemp(path.join(tmpdir(), "linksense-durable-controller-"));
  if (options.root === undefined) roots.push(root);
  const config = parseRunnerConfig({
    LINKSENSE_RUNNER_MODE: "controller",
    LINKSENSE_USER_DATA_ROOT: path.join(root, "users"),
    LINKSENSE_RUNNER_SHARED_SECRET: secret,
    LINKSENSE_RUNNER_INSTANCE_ID: runnerInstanceId,
    LINKSENSE_API_INTERNAL_URL: "http://api:4000",
    LINKSENSE_ENABLE_DEVELOPMENT_ENDPOINTS: "false",
  });
  const deliveredEvents: Record<string, unknown>[] = [];
  const terminalDelivered = deferred<void>();
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url.endsWith("/internal/runner/harness-sessions/route")) {
      return Response.json({ success: true, data: { backend: options.backend ?? "unbound" } });
    }
    if (url.endsWith("/internal/runner/harness-sessions/recover")) {
      return Response.json({
        success: true,
        data: {
          model: "test-model",
          reasoningEffort: "medium",
          modelProvider: options.recoveredProvider ?? startBody().modelProvider,
          ...options.recoveredCatalog,
          appServerProcessLimit: 20,
        },
      });
    }
    if (url.endsWith("/internal/runner/events")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        events?: { deliveryId: string; event: Record<string, unknown> }[];
      };
      const accepted = [];
      for (const entry of body.events ?? []) {
        const epoch = entry.event.bindingLeaseEpoch;
        if (options.holdEventDelivery ||
            (options.minimumDeliveryEpoch !== undefined && typeof epoch === "number" &&
              epoch < options.minimumDeliveryEpoch)) break;
        deliveredEvents.push(entry.event);
        accepted.push(entry.deliveryId);
        if (entry.event.eventType === statusEvent) terminalDelivered.resolve();
      }
      return Response.json({ data: { accepted_delivery_ids: accepted } });
    }
    return Response.json({ data: {} });
  });
  vi.stubGlobal("fetch", fetchMock);

  const workerRequests: {
    path: string;
    method: string;
    body: unknown;
  }[] = [];
  const request = vi.fn<WorkerManager["request"]>(async (
    _ownerId,
    requestPath,
    method,
    body,
  ) => {
    const parsed = body ? JSON.parse(body.toString("utf8")) : undefined;
    workerRequests.push({ path: requestPath, method, body: parsed });
    if (method === "GET") {
      return { statusCode: 404, headers: {}, body: Buffer.from(JSON.stringify({ error_code: "NOT_FOUND" })) };
    }
    if (requestPath.endsWith("/turns/durable/recover")) {
      return {
        statusCode: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify({
          workspacePath: "workspace",
          workspaceDirectory: "/home/owner/workspace",
          ...options.workerCatalog,
          mcpServerUrl: "http://replacement:8080/recovered-mcp",
          gatewayToken: "replacement-gateway-token",
          gatewayLeaseId: randomUUID(),
        })),
      };
    }
    if (requestPath.endsWith("/turns/durable/prepare")) {
      return {
        statusCode: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify({
          promptText: "run the durable turn",
          ...options.workerCatalog,
          promptInitialText: "initial durable prompt",
          readableAttachmentPaths: options.readableAttachmentPaths ?? [],
          workspacePath: "workspace",
          workspaceDirectory: "/home/owner/workspace",
          mcpServerUrl: `http://worker:8080/conversations/${conversationId}/internal/durable/mcp/${projectionTurnId}`,
          gatewayToken: "gateway-token",
          gatewayLeaseId,
        })),
      };
    }
    return {
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: Buffer.from(JSON.stringify({ released: true })),
    };
  });
  const cleanupConversation = vi.fn<WorkerManager["cleanupConversation"]>(async () => ({
    statusCode: 200, headers: {}, body: Buffer.from(JSON.stringify({ success: true })),
  }));
  const workers = { request, cleanupConversation } as unknown as WorkerManager;

  let revision = 1;
  const binding = {
    ownerId,
    conversationId,
    runtimeGeneration,
    harness: "ai-sdk" as const,
    agentId: "linksense-ai-sdk-v1",
    sessionId,
    sandboxId,
    runId: null as string | null,
    deploymentId: "deployment-test",
    projectionTurnId,
    submissionId: null as string | null,
    operationFingerprint: "f".repeat(64),
    phase: "reserved" as const,
    revision: 1,
    providerRevision: "1",
    capabilityGeneration,
    mcpGeneration: null,
    ownerInstanceId: "controller-1",
    ownerLeaseEpoch: 4,
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
  };
  const advanceCalls: { sessionId: string; update: Record<string, unknown> }[] = [];
  let sessionRevokedHandler:
    | ((event: { sessionId: string; conversationId: string; reason: string; interruptsTurn: boolean }) => void)
    | undefined;
  const supervisor = {
    setSessionRevokedHandler: vi.fn((handler: unknown) => {
      sessionRevokedHandler = handler as typeof sessionRevokedHandler;
    }),
    deploymentId: "deployment-test",
    reserveBinding: vi.fn(async (input: Record<string, unknown>) => ({
      binding: { ...binding, ...input, revision },
      created: true,
    })),
    openSession: vi.fn(async (input: { executionScope?: unknown } = {}) => ({
      sessionId,
      sandboxId,
      runId: "run-1",
      runIncarnationId: "inc-1",
      executionScope: input.executionScope ?? {
        workspace: "/home/owner/workspace",
        workspaceHeader: "workspace",
      },
    })),
    advanceBinding: vi.fn(async (targetSessionId: string, update: Record<string, unknown>) => {
      revision += 1;
      advanceCalls.push({ sessionId: targetSessionId, update });
      return {
        applied: true,
        binding: { ...binding, revision, ...update },
      };
    }),
    updateBinding: vi.fn(async (input: Record<string, unknown>) => {
      revision += 1;
      return { applied: true, binding: { ...binding, ...input, revision } };
    }),
    prompt: vi.fn(async () => ({ submissionId: "submission-1" })),
    drive: vi.fn(async () => "ran"),
    readStream: vi.fn(async () => {
      if (options.blocksReadStream) {
        return await new Promise<never>(() => undefined);
      }
      const parts = [
        { type: "text-delta", text: "Hello" },
        { type: "tool-call", toolCallId: "call-1", toolName: "file_read" },
        { type: "tool-result", toolCallId: "call-1", toolName: "file_read" },
        { type: "text-delta", text: " world" },
        { type: "finish", finishReason: "stop" },
      ];
      return {
        fullStream: {
          async *[Symbol.asyncIterator]() {
            for (const part of parts) yield part;
          },
        },
        text: Promise.resolve("Hello world"),
      };
    }),
    steer: vi.fn(async () => ({ submissionId: "steer-1" })),
    cancel: vi.fn(async () => ({ submissionId: "cancel-1" })),
    revokeSession: vi.fn(async () => undefined),
    claimBinding: vi.fn(async () => ({
      binding: { ...binding, phase: "active", runId: "run-1" },
      acquired: true,
    })),
    releaseBinding: vi.fn(async () => undefined),
  };
  Object.assign(supervisor, options.supervisorOverrides ?? {});
  const controller = new DurableTurnController({
    config,
    workers,
    getSupervisor: () => supervisor as unknown as HarnessSupervisor,
    logger: options.logger ?? {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    } as unknown as Logger,
  });
  return {
    root,
    config,
    controller,
    workers,
    request,
    supervisor,
    workerRequests,
    deliveredEvents,
    terminalDelivered: terminalDelivered.promise,
    advanceCalls,
    emitSessionRevoked: (event: {
      sessionId: string;
      conversationId: string;
      reason: string;
      interruptsTurn: boolean;
    }) => sessionRevokedHandler?.(event),
  };
}

const start = {
  method: "POST",
  pathname: "/conversations/" + conversationId + "/turns/start",
  ctx: context(),
  body: startBody(),
};
const statusEvent = "conversation.status.changed";

it("keeps final tool outcomes, ignoring preliminary results and duplicate calls", async () => {
  const readStream = async () => ({
    fullStream: {
      async *[Symbol.asyncIterator]() {
        const call = { toolCallId: "call-1", toolName: "grep", input: { pattern: "cart", extra: "private" } };
        yield { type: "tool-call", ...call };
        yield { type: "tool-result", ...call, preliminary: true };
        yield { type: "tool-error", ...call, error: new Error("private") };
        yield { type: "tool-call", ...call };
        yield { type: "tool-output-denied", toolCallId: "call-2", toolName: "shell" };
        yield { type: "tool-result", toolCallId: "call-3", toolName: "shell", output: { exitCode: 7, output: "private" } };
        const artifact = { toolCallId: "call-4", toolName: "mcp__linksense_core__register_artifact" };
        yield { type: "tool-call", ...artifact, input: {
          workspace_relative_path: "private/report.html", display_name: "report.html", web_root_relative_path: "private",
        } };
        yield { type: "tool-result", ...artifact, output: { isError: true,
          content: [{ type: "text", text: JSON.stringify({ code: "WEB_SITE_RESOURCES_MISSING", message: "private" }) }] } };
        yield { type: "finish", finishReason: "stop" };
      },
    },
    text: Promise.resolve("Recovered"),
  });
  const { controller, deliveredEvents, terminalDelivered } = await createController({
    supervisorOverrides: { readStream },
  });
  try {
    expect((await controller.handleConversationRequest(start))?.statusCode).toBe(200);
    await terminalDelivered;
    expect(deliveredEvents.filter(e => typeof e.eventType === "string" && e.eventType.startsWith("conversation.tool."))).toMatchObject([
      { eventType: "conversation.tool.started", payload: { activity: "search", preview: {
        type: "commandExecution", commandActions: [{ type: "search", query: "cart" }],
      } } },
      { eventType: "conversation.tool.completed", payload: { activity: "search", outcome: "failed" } },
      { eventType: "conversation.tool.completed", payload: { activity: "command", outcome: "denied" } },
      { eventType: "conversation.tool.completed", payload: { activity: "command", outcome: "failed" } },
      { eventType: "conversation.tool.started", payload: { activity: "artifact", artifact_ref: {
        key: expect.stringMatching(/^[0-9a-f]{64}$/u), web_bundle: true, display_name: "report.html",
      } } },
      { eventType: "conversation.tool.completed", payload: { activity: "artifact", outcome: "failed", artifact_failure: "resources" } },
    ]);
    expect(JSON.stringify(deliveredEvents)).not.toContain("private");
    expect(deliveredEvents.at(-1)).toMatchObject({ payload: { turn_status: "completed" } });
  } finally {
    await controller.close();
  }
});

it("converges an active turn when its durable session lease is revoked even if stream and drive hang", async () => {
  const readStream = vi.fn(async () => ({
    fullStream: {
      [Symbol.asyncIterator]() {
        return { next: () => new Promise<never>(() => undefined) };
      },
    },
    text: Promise.resolve(""),
  }));
  const drive = vi.fn(() => new Promise<never>(() => undefined));
  const { controller, supervisor, deliveredEvents, emitSessionRevoked } = await createController({
    supervisorOverrides: { readStream, drive },
  });
  try {
    expect((await controller.handleConversationRequest(start))?.statusCode).toBe(200);
    await vi.waitFor(() => expect(drive).toHaveBeenCalledTimes(1));

    // Non-interrupting handoff or a different session id must not touch the active turn.
    emitSessionRevoked({ sessionId, conversationId, reason: "replaced", interruptsTurn: false });
    emitSessionRevoked({ sessionId: randomUUID(), conversationId, reason: "lease_lost", interruptsTurn: true });
    expect(supervisor.advanceBinding).not.toHaveBeenCalledWith(sessionId, { phase: "interrupted" });

    emitSessionRevoked({ sessionId, conversationId, reason: "lease_lost", interruptsTurn: true });
    await vi.waitFor(() => {
      expect(deliveredEvents).toContainEqual(expect.objectContaining({
        eventType: statusEvent,
        turnId: projectionTurnId,
        payload: expect.objectContaining({ turn_status: "interrupted" }),
      }));
    }, { timeout: 3_000 });
    await vi.waitFor(() => {
      expect(supervisor.revokeSession).toHaveBeenCalledWith(
        sessionId,
        expect.objectContaining({ reason: "turn_terminal" }),
      );
    }, { timeout: 3_000 });
  } finally {
    await controller.close();
  }
});

it("serializes natural completion and revocation convergence into a single projector terminal write", async () => {
  const originalComplete = DurableTurnProjector.prototype.complete;
  let completedEntered!: () => void;
  const completedEnteredPromise = new Promise<void>((resolve) => { completedEntered = resolve; });
  const releaseCompleted = deferred<void>();
  let activeCompletes = 0;
  let maxConcurrentCompletes = 0;
  const completeSpy = vi.spyOn(DurableTurnProjector.prototype, "complete").mockImplementation(async function (
    this: DurableTurnProjector,
    ...args: Parameters<DurableTurnProjector["complete"]>
  ) {
    activeCompletes += 1;
    maxConcurrentCompletes = Math.max(maxConcurrentCompletes, activeCompletes);
    try {
      if (args[1] === "completed") {
        completedEntered();
        await releaseCompleted.promise;
      }
      return await originalComplete.apply(this, args);
    } finally {
      activeCompletes -= 1;
    }
  });
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger;
  const { controller, deliveredEvents, emitSessionRevoked } = await createController({ logger });
  try {
    void controller.handleConversationRequest(start);
    await completedEnteredPromise;
    emitSessionRevoked({ sessionId, conversationId, reason: "lease_lost", interruptsTurn: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    releaseCompleted.resolve();
    await vi.waitFor(() => {
      expect(deliveredEvents.filter((event) => event.eventType === statusEvent)).toHaveLength(1);
    }, { timeout: 3_000 });
    // Give the losing convergence branch time to run if it was not serialized.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(maxConcurrentCompletes).toBe(1);
    const statusEvents = deliveredEvents.filter((event) => event.eventType === statusEvent);
    expect(statusEvents).toHaveLength(1);
    expect((statusEvents[0]!.payload as { turn_status: string }).turn_status).toBe("completed");
    expect(completeSpy.mock.calls.some((call) => call[1] === "interrupted")).toBe(false);
  } finally {
    releaseCompleted.resolve();
    completeSpy.mockRestore();
    await controller.close();
  }
});

it("unblocks a hanging drive promise after revocation cancellation without reporting a stream error", async () => {
  const readStream = vi.fn(async (_id: string, _start: unknown, signal?: AbortSignal) => ({
    fullStream: {
      [Symbol.asyncIterator]() {
        return {
          next: () => new Promise<IteratorResult<never>>((resolve) => {
            const finish = () => resolve({ done: true, value: undefined });
            if (signal?.aborted) return finish();
            signal?.addEventListener("abort", finish, { once: true });
          }),
        };
      },
    },
    text: Promise.resolve(""),
  }));
  const drive = vi.fn(() => new Promise<never>(() => undefined));
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger;
  const completeSpy = vi.spyOn(DurableTurnProjector.prototype, "complete");
  const { controller, deliveredEvents, emitSessionRevoked } = await createController({
    supervisorOverrides: { readStream, drive },
    logger,
  });
  try {
    void controller.handleConversationRequest(start);
    await vi.waitFor(() => expect(drive).toHaveBeenCalledTimes(1));
    emitSessionRevoked({ sessionId, conversationId, reason: "lease_lost", interruptsTurn: true });
    await vi.waitFor(() => {
      // Both convergeRevokedTurn and runTurn must reach completion (serialized) rather than runTurn
      // staying suspended forever on `await drive`.
      expect(completeSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    }, { timeout: 2_000 });
    await vi.waitFor(() => {
      expect(deliveredEvents.filter((event) => event.eventType === statusEvent)).toHaveLength(1);
    });
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.anything(),
      "durable turn stream ended with an error",
    );
  } finally {
    completeSpy.mockRestore();
    await controller.close();
  }
});

it("reconciles binding phase through recovery when lease revocation prevents advanceBinding", async () => {
  const readStream = vi.fn(async () => ({
    fullStream: {
      [Symbol.asyncIterator]() {
        return { next: () => new Promise<never>(() => undefined) };
      },
    },
    text: Promise.resolve(""),
  }));
  const drive = vi.fn(() => new Promise<never>(() => undefined));
  const { controller, supervisor, deliveredEvents, emitSessionRevoked } = await createController({
    supervisorOverrides: { readStream, drive },
  });
  try {
    expect((await controller.handleConversationRequest(start))?.statusCode).toBe(200);
    await vi.waitFor(() => expect(drive).toHaveBeenCalledTimes(1));
    vi.mocked(supervisor.advanceBinding).mockRejectedValue(new Error("Durable harness session is unavailable"));
    emitSessionRevoked({ sessionId, conversationId, reason: "lease_expired", interruptsTurn: true });
    // Even with advanceBinding failing, automatic recovery settles binding phase and flushes deferred terminal.
    await vi.waitFor(() => {
      expect(supervisor.updateBinding).toHaveBeenCalledWith(
        expect.objectContaining({ phase: "interrupted" }),
      );
      expect(deliveredEvents).toContainEqual(expect.objectContaining({
        eventType: statusEvent,
        payload: expect.objectContaining({ turn_status: "interrupted" }),
      }));
    }, { timeout: 5_000, interval: 50 });
  } finally {
    await controller.close();
  }
});

it.each(["ack", "receipt"])("keeps a dispatched steer uncertain after %s loss", async (lost) => {
  const steer = vi.fn(async () => {
    if (lost === "ack") throw new Error("ack lost");
    return { submissionId: "accepted" };
  });
  const { controller } = await createController({ blocksReadStream: true, supervisorOverrides: { steer } });
  const request = {
    ...start,
    pathname: "/conversations/" + conversationId + "/turns/steer",
    body: { ownerId, projectionTurnId, operationId: randomUUID(), harness: "ai-sdk", text: "fixture" },
  };
  const settle = vi.spyOn(SteerOperationStore.prototype, "settleAlternative");
  if (lost === "receipt") settle.mockRejectedValueOnce(new Error("receipt failed"));
  try {
    expect((await controller.handleConversationRequest(start))?.statusCode).toBe(200);
    for (const attempt of [1, 2]) {
      const response = await controller.handleConversationRequest(request);
      expect(response?.body, "attempt " + attempt).toMatchObject({ status: "uncertain" });
    }
    expect(steer).toHaveBeenCalledExactlyOnceWith(sessionId, "fixture");
  } finally {
    settle.mockRestore();
    await controller.close();
  }
});

it.each([
  "offline", "malformed", "busy", "unknown-404", "conflict", "updating", "mismatched-status", "worker-fenced", "worker-rate-limited",
])("re-attaches the original submission when recovery was %s", async (kind) => {
  const first = await createController({ blocksReadStream: true });
  expect((await first.controller.handleConversationRequest(start))?.statusCode).toBe(200);
  await first.controller.close();
  const { controller, supervisor, deliveredEvents, terminalDelivered, request } = await createController({
    root: first.root, backend: "world",
  });
  const workerFailure = kind === "worker-fenced" || kind === "worker-rate-limited";
  try {
    if (kind === "offline") {
      vi.mocked(fetch).mockRejectedValueOnce(new TypeError("connection reset"));
    } else if (kind === "conflict") {
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ success: false, error_code: "CONFLICT" }, { status: 409 }));
    } else if (kind === "updating") {
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ success: false, error_code: "APPLICATION_RUNTIME_UPDATING" }, { status: 409 }));
    } else if (kind === "mismatched-status") {
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ success: false, error_code: "CAPABILITY_NOT_FOUND" }, { status: 503 }));
    } else if (workerFailure) {
      const fenced = kind === "worker-fenced";
      request.mockResolvedValueOnce({
        statusCode: fenced ? 409 : 429,
        headers: {},
        body: Buffer.from(JSON.stringify({
          error_code: fenced ? "RUNNER_DURABLE_TURN_FENCED" : "RUNNER_DURABLE_TURN_RATE_LIMITED",
        })),
      });
    } else {
      const status = kind === "busy" ? 429 : kind === "unknown-404" ? 404 : 200;
      vi.mocked(fetch).mockResolvedValueOnce(new Response("invalid reply", { status }));
    }
    await controller.recoverPendingTurns();
    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toContain("/harness-sessions/recover");
    if (workerFailure) {
      expect(request.mock.calls[0]?.[1]).toBe(`/conversations/${conversationId}/turns/durable/recover`);
    }
    expect(supervisor.updateBinding).not.toHaveBeenCalled();
    expect(supervisor.openSession).not.toHaveBeenCalled();
    await controller.recoverPendingTurns();
    await terminalDelivered;
    expect(deliveredEvents).toContainEqual(expect.objectContaining({
      eventType: statusEvent, turnId: projectionTurnId, payload: expect.objectContaining({ turn_status: "completed" }),
    }));
    expect(supervisor.readStream).toHaveBeenCalledExactlyOnceWith(
      sessionId, { type: "submission", submissionId: "submission-1" }, expect.any(AbortSignal),
    );
    expect(supervisor.prompt).not.toHaveBeenCalled();
  } finally {
    await controller.close();
  }
});

it.each([
  [403, "FORBIDDEN"],
  [403, "USER_DISABLED"],
  [403, "APPLICATION_CENTER_UNAVAILABLE"],
  [404, "CAPABILITY_NOT_FOUND"],
  [409, "APPLICATION_INSTALLATION_REQUIRED"],
  [410, "APPLICATION_DELETED"],
  [422, "MCP_CREDENTIAL_REQUIRED"],
  [409, "APPLICATION_DEPENDENCY_UNAVAILABLE"],
  [409, "CREDENTIAL_BINDING_REQUIRED"],
  [409, "CREDENTIAL_BINDING_CONFLICT"],
  [409, "RUNNER_RUNTIME_GENERATION_MISMATCH"],
] as const)("settles a confirmed %i %s denial without resubmitting", async (status, denial) => {
  const first = await createController({ blocksReadStream: true });
  expect((await first.controller.handleConversationRequest(start))?.statusCode).toBe(200);
  await first.controller.close();
  const { controller, supervisor, request } = await createController({ root: first.root, backend: "world" });
  try {
    if (denial !== "RUNNER_RUNTIME_GENERATION_MISMATCH") {
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ success: false, error_code: denial }, { status }));
    } else {
      request.mockResolvedValueOnce({
        statusCode: status, headers: {}, body: Buffer.from(JSON.stringify({ error_code: denial })),
      });
    }
    await controller.recoverPendingTurns();
    await controller.recoverPendingTurns();
    expect(supervisor.updateBinding).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ phase: "failed" }));
    expect(supervisor.openSession).not.toHaveBeenCalled();
    expect(supervisor.prompt).not.toHaveBeenCalled();
  } finally {
    await controller.close();
  }
});

function streamResult(deltas: string[], text: string, finishReason?: string) {
  return {
    fullStream: {
      async *[Symbol.asyncIterator]() {
        for (const value of deltas) yield { type: "text-delta", text: value };
        if (finishReason) yield { type: "finish", finishReason };
      },
    },
    text: Promise.resolve(text),
  };
}

it("keeps adjacent tool calls within the SDK step and accepts only successful plan updates", async () => {
  const readStream = async () => ({
    fullStream: {
      async *[Symbol.asyncIterator]() {
        for (const id of ["a","b","c"]) {
          yield { type:"tool-call", toolName:"TodoWrite", toolCallId:id,
            input:{todos:[{content:"Review "+id,status:"in_progress",private:"ignored"}]} };
          yield id === "a" ? {type:"tool-error", toolCallId:id, toolName:"TodoWrite"} :
            {type:"tool-result",toolCallId:id,toolName:"TodoWrite"};
          if (id === "b") yield {type:"finish-step"};
        }
        yield { type:"text-delta", text:"Done" };
        yield { type:"finish", finishReason:"stop" };
      },
    }, text: Promise.resolve("Done"),
  });
  const { controller, deliveredEvents, terminalDelivered } = await createController({ supervisorOverrides:{ readStream } });
  try {
    expect((await controller.handleConversationRequest(start))?.statusCode).toBe(200);
    await terminalDelivered;
    expect(deliveredEvents.filter(event => event.eventType === "conversation.tool.started")).toMatchObject([
      {payload:{step:1}}, {payload:{step:1}}, {payload:{step:2}},
    ]);
    const activities = deliveredEvents.filter(event => event.eventType === "conversation.harness.activity");
    expect(activities).toMatchObject(["b","c"].map(id => ({
      payload:{kind:"plan",plan:[{step:"Review "+id,status:"inProgress"}]},
    })));
    expect(JSON.stringify(activities)).not.toContain("ignored");
  } finally {
    await controller.close();
  }
});

it("delivers the first text immediately, coalesces a burst while writing, and flushes before a tool", async () => {
  const release = deferred<void>();
  const burstRead = vi.fn();
  const firstWritten = deferred<void>();
  const burst = "后续🚲".repeat(120);
  const readStream = async () => ({
    fullStream: {
      async *[Symbol.asyncIterator]() {
        yield { type: "text-delta", text: "首" };
        await firstWritten.promise;
        for (const text of burst) yield { type: "text-delta", text };
        burstRead();
        yield { type: "tool-call", toolCallId: "file", toolName: "read" };
        yield { type: "tool-result", toolCallId: "file", toolName: "read" };
        yield { type: "reasoning-delta", id: "a", text: "Checking " };
        yield { type: "reasoning-delta", id: "a", text: "the output" };
        yield { type: "reasoning-end", id: "a" };
        yield { type: "text-delta", text: "末" };
        yield { type: "finish", finishReason: "stop" };
      },
    },
    text: Promise.resolve("首" + burst + "末"),
  });
  const { controller, deliveredEvents, terminalDelivered } = await createController({ supervisorOverrides: { readStream } });
  const publish = HttpRunnerEventSink.prototype.publishBatchWithDeliveryIds;
  const spy = vi.spyOn(HttpRunnerEventSink.prototype, "publishBatchWithDeliveryIds")
    .mockImplementationOnce(async function (this: HttpRunnerEventSink, ...args) {
      expect(args[1][0]?.event).toMatchObject({ payload: { delta: "首" } });
      firstWritten.resolve();
      await release.promise;
      await publish.apply(this, args);
    });
  try {
    expect((await controller.handleConversationRequest(start))?.statusCode).toBe(200);
    await firstWritten.promise;
    await vi.waitFor(() => expect(burstRead).toHaveBeenCalledOnce());
    expect(spy).toHaveBeenCalledOnce();
    release.resolve();
    await terminalDelivered;
    expect(deliveredEvents).toMatchObject([
      { eventType: "conversation.message.delta", payload: { delta: "首" } },
      { eventType: "conversation.message.delta", payload: { delta: burst } },
      { eventType: "conversation.harness.activity", payload: { kind: "commentary", text: "首" + burst } },
      { eventType: "conversation.tool.started" },
      { eventType: "conversation.tool.completed" },
      { eventType: "conversation.harness.activity", payload: { kind: "reasoning", text: "Checking", streaming: true } },
      { eventType: "conversation.harness.activity", payload: { kind: "reasoning", text: "Checking the output", streaming: false } },
      { eventType: "conversation.message.delta", payload: { delta: "末" } },
      { eventType: "conversation.message.completed", payload: { text: "末" } },
      { eventType: statusEvent, payload: { turn_status: "completed" } },
    ]);
  } finally {
    release.resolve();
    await controller.close();
    spy.mockRestore();
  }
});

it("flushes already received text before a stream failure without completing a draft", async () => {
  const readStream = async () => ({
    fullStream: {
      async *[Symbol.asyncIterator]() {
        for (const text of ["start", " middle", " end"]) yield { type: "text-delta", text };
        throw new Error("fixture stream failure");
      },
    },
    text: Promise.resolve("unused"),
  });
  const { controller, deliveredEvents, terminalDelivered } = await createController({ supervisorOverrides: { readStream } });
  try {
    expect((await controller.handleConversationRequest(start))?.statusCode).toBe(200);
    await terminalDelivered;
    expect(deliveredEvents).toMatchObject([
      { eventType: "conversation.message.delta", payload: { delta: "start" } },
      { eventType: "conversation.message.delta", payload: { delta: " middle end" } },
      { eventType: statusEvent, payload: { turn_status: "failed" } },
    ]);
  } finally {
    await controller.close();
  }
});

it.each(["Recovered complete answer.", ""])("corrects a withdrawn draft with final text %j", async (text) => {
  const readStream = async () => streamResult(["Withdrawn draft.", text], text, "stop");
  const { controller, deliveredEvents } = await createController({ supervisorOverrides: { readStream } });
  try {
    expect((await controller.handleConversationRequest(start))?.statusCode).toBe(200);
    await vi.waitFor(() => expect(deliveredEvents.some((e) => e.eventType === statusEvent)).toBe(true));
    expect(deliveredEvents.find((e) => e.eventType === "conversation.message.completed")?.payload).toMatchObject({ text });
  } finally {
    await controller.close();
  }
});

it.each([true, false])("uses the last Worker request when the SDK normalizes truncation to stop (recovered %s)", async recovered => {
  const readStream = async () => streamResult(["Partial"], "Partial", "stop");
  const { controller, config, supervisor, deliveredEvents, terminalDelivered } = await createController({ supervisorOverrides: { readStream } });
  const manager = new WorkspaceManager(config.LINKSENSE_USER_DATA_ROOT);
  manager.bindOwner(conversationId, ownerId);
  await mkdir(manager.pathsFor(conversationId).taskControl, { recursive: true, mode: 0o700 });
  const receipt = modelFinishReceipt(manager.pathsFor(conversationId).taskControl, gatewayLeaseId);
  supervisor.drive.mockImplementationOnce(async () => {
    await receipt.record("max_output_tokens");
    if (recovered) await receipt.record("stop");
    return "ran";
  });
  try {
    await controller.handleConversationRequest(start);
    await terminalDelivered;
    expect(deliveredEvents.at(-1)?.payload).toMatchObject(recovered
      ? { turn_status: "completed" }
      : { turn_status: "failed", error_code: "AI_HARNESS_OUTPUT_LIMIT", finish_reason: "max_output_tokens" });
    await vi.waitFor(async () => expect(await receipt.read()).toBeUndefined());
  } finally { await controller.close(); }
});

it.each([false, true])("uses the Worker diagnosis on a generic SDK failure and clears it on recovery (recovered %s)", async recovered => {
  const readStream = async () => ({
    fullStream: { async *[Symbol.asyncIterator]() {
      yield { type: "error", error: { code: "context_length_exceeded", message: "private" } };
    } },
    text: Promise.resolve(""),
  });
  const c = await createController({ supervisorOverrides: { readStream } });
  const manager = new WorkspaceManager(c.config.LINKSENSE_USER_DATA_ROOT);
  manager.bindOwner(conversationId, ownerId);
  const directory = manager.pathsFor(conversationId).taskControl;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const receipt = modelFinishReceipt(directory, gatewayLeaseId);
  try {
    await receipt.record("model_request_context_exceeded");
    if (recovered) await receipt.record("stop");
    await c.controller.handleConversationRequest(start);
    await c.terminalDelivered;
    expect(c.deliveredEvents.at(-1)?.payload).toMatchObject({
      turn_status: "failed", error_code: recovered ? "context_length_exceeded" : "model_request_context_exceeded",
    });
    expect(JSON.stringify(c.deliveredEvents)).not.toContain("private");
    expect(c.supervisor.prompt).toHaveBeenCalledOnce();
    await vi.waitFor(async () => expect(await receipt.read()).toBeUndefined());
  } finally { await c.controller.close(); }
});

it("retains a durable native session when an SDK error follows the provider limit and drive settles", async () => {
  const { controller, config, supervisor, deliveredEvents, terminalDelivered } = await createController({
    supervisorOverrides: { readStream: async () => ({
      fullStream: { async *[Symbol.asyncIterator]() {
        yield { type: "text-delta", text: "Draft" };
        yield { type: "error", error: new Error("SDK stopped at limit") };
      } },
      text: Promise.resolve(""),
    }) },
  });
  const manager = new WorkspaceManager(config.LINKSENSE_USER_DATA_ROOT);
  manager.bindOwner(conversationId, ownerId);
  const directory = manager.pathsFor(conversationId).taskControl;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await modelFinishReceipt(directory, gatewayLeaseId).record("max_output_tokens");
  try {
    await controller.handleConversationRequest(start);
    await terminalDelivered;
    expect(deliveredEvents.at(-1)?.payload).toMatchObject({
      turn_status: "failed", error_code: "AI_HARNESS_OUTPUT_LIMIT", can_continue: true,
    });
    expect(supervisor.advanceBinding).toHaveBeenCalledWith(expect.any(String), { phase: "idle" });
    expect(supervisor.prompt).toHaveBeenCalledTimes(1);
  } finally { await controller.close(); }
});

it("keeps visible text when the SDK fails after a length finish without a reusable session", async () => {
  const readStream = async () => streamResult(["Partial"], "Partial", "length");
  const { controller, supervisor, deliveredEvents, terminalDelivered } = await createController({ supervisorOverrides: { readStream } });
  supervisor.drive.mockRejectedValueOnce(new Error("session terminated"));
  try {
    await controller.handleConversationRequest(start);
    await terminalDelivered;
    expect(deliveredEvents.slice(-2)).toMatchObject([
      { eventType: "conversation.message.completed", payload: { text: "Partial", partial: true } },
      { eventType: "conversation.status.changed", payload: {
        turn_status: "failed", error_code: "AI_HARNESS_OUTPUT_LIMIT", finish_reason: "length",
      } },
    ]);
    expect(deliveredEvents.at(-1)?.payload).not.toHaveProperty("can_continue");
    expect(supervisor.advanceBinding).toHaveBeenCalledWith(expect.any(String), { phase: "failed" });
    expect(supervisor.prompt).toHaveBeenCalledTimes(1);
  } finally { await controller.close(); }
});

it("keeps the last Worker finish across a lease replacement without a new prompt", async () => {
  const first = await createController({ blocksReadStream: true });
  const manager = new WorkspaceManager(first.config.LINKSENSE_USER_DATA_ROOT);
  manager.bindOwner(conversationId, ownerId);
  const directory = manager.pathsFor(conversationId).taskControl;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const receipt = modelFinishReceipt(directory, gatewayLeaseId);
  try {
    await first.controller.handleConversationRequest(start);
    await receipt.record("max_tokens");
  } finally { await first.controller.close(); }
  const second = await createController({ root: first.root, supervisorOverrides: {
    readStream: async () => streamResult(["Partial"], "Partial", "stop"),
  } });
  try {
    await second.controller.recoverPendingTurns();
    await second.terminalDelivered;
    expect(second.supervisor.prompt).not.toHaveBeenCalled();
    expect(second.deliveredEvents.at(-1)?.payload).toMatchObject({
      turn_status: "failed", error_code: "AI_HARNESS_OUTPUT_LIMIT", finish_reason: "max_tokens", can_continue: true,
    });
    await vi.waitFor(async () => expect(await receipt.read()).toBeUndefined());
  } finally { await second.controller.close(); }
});

it.each(["", "Partial answer"])("settles a length finish with %j without discarding the session or resubmitting", async (text) => {
  const readStream = async () => streamResult(text ? [text] : [], text, "length");
  const { controller, supervisor, deliveredEvents, terminalDelivered } = await createController({ supervisorOverrides: { readStream } });
  try {
    await controller.handleConversationRequest(start);
    await terminalDelivered;
    expect(deliveredEvents.at(-1)?.payload).toMatchObject({
      turn_status: "failed", error_code: "AI_HARNESS_OUTPUT_LIMIT", finish_reason: "length", can_continue: true,
    });
    expect(deliveredEvents.filter(e => e.eventType === "conversation.message.completed").map(e => e.payload))
      .toMatchObject(text ? [{ text }] : []);
    expect(supervisor.advanceBinding).toHaveBeenCalledWith(expect.any(String), { phase: "idle" });
    expect(supervisor.revokeSession).not.toHaveBeenCalled();
    expect(supervisor.drive).toHaveBeenCalledTimes(1);
  } finally { await controller.close(); }
});

it("does not count reasoning as a reply after a clean empty stop", async () => {
  const readStream = async () => streamResult([], "", "stop");
  const { controller, supervisor, deliveredEvents, terminalDelivered } = await createController({ supervisorOverrides: { readStream } });
  try {
    await controller.handleConversationRequest(start);
    await terminalDelivered;
    expect(deliveredEvents.at(-1)?.payload).toMatchObject({ turn_status: "failed", error_code: "AI_HARNESS_NO_OUTPUT" });
    expect(supervisor.advanceBinding).toHaveBeenCalledWith(expect.any(String), { phase: "idle" });
  } finally { await controller.close(); }
});

it("accepts a complete final answer after an earlier model step reached its limit", async () => {
  const readStream = async () => ({
    fullStream: {
      async *[Symbol.asyncIterator]() {
        yield { type: "finish-step", finishReason: "length" };
        yield { type: "text-delta", id: "final", text: "Recovered" };
        yield { type: "finish-step", finishReason: "stop" };
        yield { type: "finish", finishReason: "stop" };
      },
    }, text: Promise.resolve("Recovered"),
  });
  const { controller, deliveredEvents, terminalDelivered } = await createController({ supervisorOverrides: { readStream } });
  try {
    await controller.handleConversationRequest(start);
    await terminalDelivered;
    expect(deliveredEvents.at(-1)?.payload).toMatchObject({ turn_status: "completed", finish_reason: "stop" });
  } finally { await controller.close(); }
});

it.each(["plan", "goal", "default"])("respects the finish reason for a truncated %s response", async (mode) => {
  const text = mode === "goal"
    ? "Progress.\n<goal_outcome>continue</goal_outcome>"
    : "<proposed_plan>\n# Plan\n## Changes\nUpdate.\n## Files\nRead.\n## Risks\nCheck.\n## Tests\nRun.\n</proposed_plan>";
  const readStream = async () => streamResult([text], text, "length");
  const { controller, deliveredEvents } = await createController({ supervisorOverrides: { readStream } });
  try {
    const body = mode === "goal"
      ? { ...startBody(), goal: { objective: "Complete fixture", tokenBudget: 2000 } }
      : { ...startBody(), collaborationMode: mode };
    expect((await controller.handleConversationRequest({ ...start, body }))?.statusCode).toBe(200);
    const event = (name: string) => deliveredEvents.find((e) => e.eventType === name)?.payload;
    await vi.waitFor(() => expect(event(statusEvent)).toMatchObject({
      turn_status: "failed", error_code: "AI_HARNESS_OUTPUT_LIMIT", finish_reason: "length",
    }));
    expect(event(statusEvent)).not.toHaveProperty("goal_outcome");
    if (mode !== "default") expect(event("conversation.message.completed")).toBeUndefined();
  } finally {
    await controller.close();
  }
});

it("reattaches after a skipped drive without finish and corrects a divergent replay once", async () => {
  const readStream = vi.fn()
    .mockResolvedValueOnce(streamResult(["Old"], "Old"))
    .mockResolvedValueOnce(streamResult(["Ne", "w"], "New", "stop"));
  const { controller, supervisor, deliveredEvents } = await createController({
    supervisorOverrides: { readStream, drive: async () => "skipped" },
  });
  try {
    expect((await controller.handleConversationRequest(start))?.statusCode).toBe(200);
    await vi.waitFor(async () => {
      await controller.recoverPendingTurns();
      expect(deliveredEvents.some((e) => e.eventType === statusEvent)).toBe(true);
    }, { timeout: 3_000 });
    expect(supervisor.prompt).toHaveBeenCalledTimes(1);
    expect(readStream).toHaveBeenCalledTimes(2);
    expect(readStream.mock.calls.map(([, from]) => from)).toEqual(
      Array(2).fill({ type: "submission", submissionId: "submission-1" }),
    );
    expect(deliveredEvents.map((e) => e.eventType)).toEqual([
      "conversation.message.delta", "conversation.message.completed", statusEvent,
    ]);
    expect(deliveredEvents[1]?.payload).toMatchObject({ text: "New" });
  } finally {
    await controller.close();
  }
});

it("passes the authorized model limits to Pi on initial open and recovery", async () => {
  const first = await createController({ blocksReadStream: true });
  const modelProvider = { ...start.body.modelProvider, modelContextWindow: 32_000, modelAutoCompactTokenLimit: 27_200 };
  const limits = { contextWindow: 32_000, modelAutoCompactTokenLimit: 27_200 };
  try {
    const result = await first.controller.handleConversationRequest({
      ...start,
      body: { ...start.body, harness: "pi", modelProvider },
      ctx: { ...context(), harness: "pi" },
    });
    expect(result?.statusCode).toBe(200);
    expect(first.supervisor.openSession.mock.calls[0]?.[0]).toMatchObject(limits);
  } finally {
    await first.controller.close();
  }
  const recovered = await createController({ root: first.root, recoveredProvider: modelProvider, blocksReadStream: true });
  try {
    await recovered.controller.recoverPendingTurns();
    expect(recovered.supervisor.openSession.mock.calls[0]?.[0]).toMatchObject(limits);
    expect(recovered.supervisor.prompt).not.toHaveBeenCalled();
  } finally {
    await recovered.controller.close();
  }
});

it.each(["renew", "revoked", "changed tools", "old turn"])(
  "only reattaches the admitted capability set without persisting credentials or resubmitting (%s)", async scenario => {
    const source = "LINKSENSE_MCP_CREDENTIAL_" + "A".repeat(32);
    const id = randomUUID();
    const server = {
      id, name: "Reports", serverKey: "user_" + id.replaceAll("-", ""), revision: "1",
      transport: "streamable_http", url: "https://reports.example.test/mcp",
      credential: { type: "bearer", source }, startupTimeoutSeconds: 5, toolTimeoutSeconds: 10,
    };
    const catalog = { capabilities: [], capabilityGeneration, mcpGeneration: "b".repeat(64), mcpServers: [server] };
    const workerCatalog = {
      capabilityDigest: "c".repeat(64), availableCapabilityIds: [], availableMcpServerIds: [id],
    };
    const old = scenario === "old turn";
    const first = await createController({ blocksReadStream: true, ...(!old ? { workerCatalog } : {}) });
    try {
      const response = await first.controller.handleConversationRequest({
        ...start, body: old ? start.body : {
          ...start.body, ...catalog, capabilityCatalog: true, environment: { [source]: "old-value" },
        },
      });
      expect(response?.statusCode).toBe(200);
      if (!old) expect(response?.body).toMatchObject({ result: { availableMcpServerIds: [id] } });
      const storage = new WorkspaceManager(path.join(first.config.LINKSENSE_USER_DATA_ROOT, ".harness-controller"));
      storage.bindOwner(conversationId, ownerId);
      const launch = await readFile(path.join(storage.pathsFor(conversationId).taskControl, "durable-launch.json"), "utf8");
      expect(launch).not.toContain("old-value");
      expect(launch).not.toContain(server.url);
      expect(launch).not.toContain(source);
    } finally {
      await first.controller.close();
    }

    const recovered = await createController({
      root: first.root, blocksReadStream: true,
      recoveredCatalog: {
        ...catalog, environment: { [source]: "new-value" },
        ...(scenario === "revoked" ? { mcpServers: [], environment: {} } : {}),
      },
      ...(!old ? { workerCatalog: {
        ...workerCatalog, ...(scenario === "changed tools" ? { capabilityDigest: "d".repeat(64) } : {}),
      } } : {}),
    });
    try {
      await recovered.controller.recoverPendingTurns();
      const forwarded = recovered.workerRequests.find(entry => entry.path.endsWith("/durable/recover"));
      if (scenario === "revoked") expect(forwarded).toBeUndefined();
      else if (old) {
        expect(forwarded).toBeDefined();
        expect(forwarded?.body).not.toHaveProperty("capabilityCatalog");
        expect(forwarded?.body).not.toHaveProperty("environment");
      } else expect(forwarded?.body).toMatchObject({ capabilityCatalog: true, environment: { [source]: "new-value" } });
      expect(recovered.supervisor.openSession).toHaveBeenCalledTimes(scenario === "renew" || old ? 1 : 0);
      expect(JSON.stringify(recovered.supervisor.openSession.mock.calls)).not.toContain("new-value");
      expect(recovered.supervisor.prompt).not.toHaveBeenCalled();
    } finally {
      await recovered.controller.close();
    }
  },
);

it.each([false, true])("only restores Worker attachment paths verified by the binding (changed=%s)", async (changed) => {
  const paths = ["/home/owner/attachments/approved.txt"];
  const first = await createController({ blocksReadStream: true, readableAttachmentPaths: paths });
  expect((await first.controller.handleConversationRequest(start))?.statusCode).toBe(200);
  const scope = harnessExecutionScopeSchema.parse(first.supervisor.openSession.mock.calls[0]?.[0]?.executionScope);
  await first.controller.close();
  expect(scope.readableAttachmentPathsFingerprint).toMatch(/^[a-f0-9]{64}$/u);
  expect(JSON.stringify(scope)).not.toContain(paths[0]);
  const binding = (await first.supervisor.claimBinding()).binding;
  const executionScope = changed ? { ...scope, readableAttachmentPathsFingerprint: "0".repeat(64) } : scope;
  const recovered = await createController({
    root: first.root,
    blocksReadStream: true,
    supervisorOverrides: { claimBinding: async () => ({ binding: { ...binding, executionScope }, acquired: true }) },
  });
  try {
    await recovered.controller.recoverPendingTurns();
    const request = recovered.workerRequests.find((entry) => entry.path.endsWith("/durable/recover"));
    if (changed) {
      expect(request).toBeUndefined();
      expect(recovered.supervisor.openSession).not.toHaveBeenCalled();
    } else {
      expect(request?.body).toMatchObject({ readableAttachmentPaths: paths });
      expect(recovered.supervisor.openSession.mock.calls[0]?.[0]).toMatchObject({ readableAttachmentPaths: paths });
    }
    expect(recovered.supervisor.prompt).not.toHaveBeenCalled();
  } finally {
    await recovered.controller.close();
  }
});

it("rejects reuse of a turn ID with a different Office selection", async () => {
  const c = await createController({ blocksReadStream: true });
  const post = (selection: string) =>
    c.controller.handleConversationRequest({
      ...start,
      body: {
        ...start.body,
        context: { ...start.body.context, officeSelectionContext: selection },
      },
    });
  try {
    expect((await post("selection 1"))?.statusCode).toBe(200);
    expect((await post("selection 2"))?.statusCode).toBe(409);
  } finally {
    await c.controller.close();
  }
});

it.each([false, true])("removes only authorized runtime state on deletion, preserving close and retry (service=%s)", async (service) => {
  const serviceSessionId = service ? randomUUID() : undefined;
  const c = await createController();
  const logger = pino({ level: "silent" });
  const manager = new WorkerManager(
    c.config,
    new LocalProcessWorkerProvider(c.config, logger),
    { request: vi.fn() },
    logger,
  );
  const server = buildControllerServer(
    c.config,
    manager,
    undefined,
    { status: "disabled" },
    { getSupervisor: () => undefined },
  );
  try {
    const ctx = { ...context(), serviceSessionId };
    expect((await c.controller.handleConversationRequest({ ...start, ctx }))?.statusCode).toBe(200);
    await vi.waitFor(() => expect(c.deliveredEvents.some((e) => e.eventType === statusEvent)).toBe(true));
    await c.controller.closeConversation(ownerId, conversationId, serviceSessionId);
    expect((await c.controller.handleConversationRequest({ ...start, ctx }))?.statusCode).toBe(200);
    expect(c.supervisor.prompt).toHaveBeenCalledTimes(1);
    await c.controller.close();
    const control = path.join(
      c.config.LINKSENSE_USER_DATA_ROOT,
      ".harness-controller",
      ownerId,
      "control",
      "workspaces",
      conversationId,
      "durable-projections",
    );
    const [filename] = await readdir(control);
    if (!filename) throw Error("not persisted");
    const file = path.join(control, filename);
    const url = "/conversations/" + conversationId + "/runtime";
    const ownerHeaders = { authorization: "Bearer " + secret, "x-linksense-owner-id": ownerId };
    const headers = serviceSessionId ? { ...ownerHeaders, [runtimeServiceSessionHeader]: serviceSessionId } : ownerHeaders;
    if (service) expect((await server.inject({ method: "DELETE", url, headers: ownerHeaders })).statusCode).toBe(503);
    for (const mismatch of [{ "x-linksense-owner-id": randomUUID() }, { [runtimeServiceSessionHeader]: randomUUID() }]) {
      expect((await server.inject({ method: "DELETE", url, headers: { ...headers, ...mismatch } })).statusCode).toBe(503);
    }
    expect((await server.inject({ method: "POST", url: url + "/close", headers })).statusCode).toBe(200);
    vi.spyOn(manager, "cleanupConversation")
      .mockResolvedValueOnce({ statusCode: 503, headers: {}, body: Buffer.from("{}") })
      .mockResolvedValueOnce({ statusCode: 200, headers: {}, body: Buffer.from("malformed") });
    expect((await server.inject({ method: "DELETE", url, headers })).statusCode).toBe(503);
    const invalidReceipt = await server.inject({ method: "DELETE", url, headers });
    expect(invalidReceipt.statusCode).toBe(503);
    expect(invalidReceipt.json()).toMatchObject({ error_code: "CLEANUP_RUNTIME_STATE_UNCERTAIN" });
    const removal = vi.spyOn(WorkspaceManager.prototype, "removeConversation")
      .mockRejectedValueOnce(new RuntimeCleanupError("delete_control", "CLEANUP_PERMISSION_DENIED"));
    try {
      const failure = await server.inject({ method: "DELETE", url, headers });
      expect(failure.statusCode).toBe(503);
      expect(failure.json()).toMatchObject({ error_code: "CLEANUP_PERMISSION_DENIED" });
    } finally {
      removal.mockRestore();
    }
    expect(JSON.parse(await readFile(file, "utf8")).confirmedText).toBe("Hello world");
    for (const attempt of [1, 2]) {
      const result = await server.inject({ method: "DELETE", url, headers });
      expect(result.statusCode, "attempt " + attempt).toBe(200);
      expect(result.json()).toMatchObject({ success: true });
      await expect(readdir(path.dirname(control))).rejects.toMatchObject({ code: "ENOENT" });
    }
  } finally {
    await server.close();
    await c.controller.close();
  }
});

it("does not erase active writes when cancellation stalls during deletion", async () => {
  const cancellation = deferred<void>();
  const cancel = vi.fn(() => cancellation.promise);
  const { controller, workers } = await createController({
    blocksReadStream: true, supervisorOverrides: { cancel },
  });
  try {
    expect((await controller.handleConversationRequest(start))?.statusCode).toBe(200);
    vi.useFakeTimers();
    for (const attempt of [1, 2]) {
      const cleanup = controller.cleanupConversation(ownerId, conversationId, undefined, false);
      const result = expect(cleanup, "attempt " + attempt).rejects.toMatchObject({ reasonCode: "CLEANUP_RUNTIME_STATE_UNCERTAIN" });
      await vi.advanceTimersByTimeAsync(5_001);
      await result;
    }
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(workers.cleanupConversation).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    cancellation.resolve();
    await controller.close();
  }
});

it("stops the pending stream reader if the local drive rejects without writing a finish record", async () => {
  const readerClosed = vi.fn();
  const readStream = async (_sessionId: string, _start: unknown, signal: AbortSignal) => ({
    fullStream: { async *[Symbol.asyncIterator]() {
      if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      readerClosed();
      yield { type: "abort" };
    } },
    text: Promise.resolve(""),
  });
  const drive = vi.fn(async () => { throw new Error("unexpected status 504 Gateway Timeout"); });
  const c = await createController({ supervisorOverrides: { readStream, drive } });
  try {
    await c.controller.handleConversationRequest(start);
    await vi.waitFor(() => expect(readerClosed).toHaveBeenCalledOnce());
    await c.terminalDelivered;
    expect(c.deliveredEvents.filter(e => e.eventType === statusEvent)).toMatchObject([
      { payload: { turn_status: "failed", error_code: "model_provider_timeout" } },
    ]);
    expect(c.supervisor.prompt).toHaveBeenCalledOnce();
    expect(drive).toHaveBeenCalledOnce();
  } finally {
    await c.controller.close();
  }
});

it("reports only the model failure code when a durable stream fails after a tool call", async () => {
  const readStream = async () => ({
    fullStream: { async *[Symbol.asyncIterator]() {
      yield { type: "tool-call", toolName: "shell", toolCallId: "call" };
      yield { type: "error", error: { message: 'unexpected status 502 Bad Gateway: {"error":{"code":"model_provider_unavailable","message":"private"}}' } };
    } },
    text: Promise.resolve(""),
  });
  const c = await createController({ supervisorOverrides: { readStream } });
  try {
    await c.controller.handleConversationRequest(start);
    await c.terminalDelivered;
    expect(c.deliveredEvents.filter(e => e.eventType === statusEvent)).toMatchObject([
      { payload: { turn_status: "failed", error_code: "model_provider_unavailable" } },
    ]);
    expect(JSON.stringify(c.deliveredEvents)).not.toContain("private");
    expect(c.supervisor.prompt).toHaveBeenCalledTimes(1);
  } finally {
    await c.controller.close();
  }
});

it.each(["start", "stream", "drive"])("omits provider details from %s error logs", async (phase) => {
  const logs: string[] = [];
  const logger = pino(createLoggerOptions({ pretty: false, level: "info" }), {
    write(line: string) { logs.push(line); },
  });
  const marker = "fixture-response-" + randomUUID();
  const error = Object.assign(new Error(marker), { name: marker, responseBody: marker });
  const fail = async () => { throw error; };
  const readStream = async () => ({
    fullStream: { async *[Symbol.asyncIterator]() { yield { type: "error", error }; } },
    text: Promise.resolve(""),
  });
  const supervisorOverrides = phase === "start" ? { openSession: fail } : phase === "drive" ? { drive: fail } : { readStream };
  const c = await createController({ logger, supervisorOverrides });
  try {
    expect((await c.controller.handleConversationRequest(start))?.statusCode).toBe(phase === "start" ? 503 : 200);
    await vi.waitFor(() => expect(logs.join("")).toContain(projectionTurnId));
    expect(logs.join("")).not.toContain(marker);
  } finally {
    await c.controller.close();
  }
});

describe("durable production turn controller", () => {
  it("orchestrates reserve, Worker prepare, Supervisor open/prompt/drive and projection", async () => {
    const { controller, supervisor, workerRequests, deliveredEvents, advanceCalls } =
      await createController();
    try {
      const response = await controller.handleConversationRequest({
        method: "POST",
        pathname: `/conversations/${conversationId}/turns/start`,
        body: startBody(),
        ctx: context(),
      });
      expect(response?.statusCode).toBe(200);
      expect(response?.body).toMatchObject({
        conversationId,
        projectionTurnId,
        status: "succeeded",
        result: { harness: "ai-sdk", codexThreadId: null, codexTurnId: null },
      });
      expect(supervisor.reserveBinding).toHaveBeenCalledWith(expect.objectContaining({
        ownerId,
        conversationId,
        runtimeGeneration,
        harness: "ai-sdk",
        projectionTurnId,
        providerRevision: "1",
        capabilityGeneration,
      }));
      expect(supervisor.openSession).toHaveBeenCalledWith(expect.objectContaining({
        workspace: "/home/owner/workspace",
        workspaceHeader: "workspace",
        gatewayToken: "gateway-token",
        mcpServers: expect.objectContaining({
          linksense_core: expect.objectContaining({
            type: "http",
            url: expect.stringContaining(`/internal/durable/mcp/${projectionTurnId}`),
          }),
        }),
      }));
      expect(supervisor.prompt).toHaveBeenCalledWith({
        sessionId,
        prompt: "initial durable prompt",
      });
      expect(advanceCalls.map(({ update }) => update)).toEqual(expect.arrayContaining([
        expect.objectContaining({
          runId: "run-1",
          runIncarnationId: "inc-1",
          phase: "active",
          executionScope: {
            workspace: "/home/owner/workspace",
            workspaceHeader: "workspace",
            sandboxId,
            model: "test-model",
            modelProviderRevision: 1,
            privacyMaskingRevision: null,
          },
        }),
        { submissionId: "submission-1" },
      ]));
      await vi.waitFor(() => {
        const terminal = deliveredEvents.find((event) =>
          event.eventType === "conversation.status.changed" &&
          (event.payload as { turn_status?: unknown }).turn_status === "completed");
        expect(terminal).toBeDefined();
        expect(workerRequests.filter(({ method }) => method === "POST").map(({ path: requestPath }) => requestPath)).toEqual([
          `/conversations/${conversationId}/turns/durable/prepare`,
          `/conversations/${conversationId}/turns/durable/release`,
        ]);
      }, { timeout: 5_000 });
      const eventTypes = deliveredEvents.map((event) => event.eventType);
      expect(deliveredEvents.every((event) =>
        "bindingLeaseEpoch" in (event as unknown as Record<string, unknown>)
          ? (event as unknown as { bindingLeaseEpoch?: number }).bindingLeaseEpoch === 4
          : true,
      )).toBe(true);
      expect(eventTypes).toContain("conversation.message.delta");
      expect(eventTypes).toContain("conversation.tool.started");
      expect(eventTypes).toContain("conversation.tool.completed");
      expect(eventTypes).toContain("conversation.message.completed");
      expect(advanceCalls.at(-1)?.update).toEqual({ phase: "idle" });
      expect(supervisor.revokeSession).not.toHaveBeenCalled();

      const status = await controller.handleConversationRequest({
        method: "POST",
        pathname: `/conversations/${conversationId}/harness/status`,
        body: {
          ownerId,
          projectionTurnId,
          expectedRuntimeGeneration: runtimeGeneration,
          harness: "ai-sdk",
        },
        ctx: context(),
      });
      expect(status?.body).toEqual({ status: "completed" });
    } finally {
      await controller.close();
    }
  });

  it("keeps DSH and unavailable Supervisors on the legacy Worker proxy path", async () => {
    const { controller } = await createController();
    try {
      expect(await controller.handleConversationRequest({
        method: "POST",
        pathname: `/conversations/${conversationId}/turns/start`,
        body: startBody("dsh"),
        ctx: { ...context(), harness: "dsh" },
      })).toBeNull();
    } finally {
      await controller.close();
    }
    const legacy = new DurableTurnController({
      config: (await createController()).config,
      workers: { request: vi.fn() } as unknown as WorkerManager,
      getSupervisor: () => undefined,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger,
    });
    try {
      expect(await legacy.handleConversationRequest({
        method: "POST",
        pathname: `/conversations/${conversationId}/turns/start`,
        body: startBody(),
        ctx: context(),
      })).toBeNull();
    } finally {
      await legacy.close();
    }
  });

  it("recovers an active durable turn from a persisted launch record after Controller restart", async () => {
    const first = await createController({ blocksReadStream: true });
    try {
      const body = startBody();
      const started = await first.controller.handleConversationRequest({
        method: "POST",
        pathname: `/conversations/${conversationId}/turns/start`,
        body: { ...body, context: { ...body.context, organizationMemoryEnabled: true } },
        ctx: context(),
      });
      expect(started?.statusCode).toBe(200);

      const activeBinding = {
        ownerId,
        conversationId,
        runtimeGeneration,
        harness: "ai-sdk" as const,
        agentId: "linksense-ai-sdk-v1",
        sessionId,
        sandboxId,
        runId: "run-1",
        deploymentId: "deployment-test",
        projectionTurnId,
        submissionId: "submission-1",
        operationFingerprint: "f".repeat(64),
        phase: "active" as const,
        revision: 7,
        providerRevision: "1",
        capabilityGeneration,
        mcpGeneration: null,
        ownerInstanceId: "recovery-owner",
        ownerLeaseEpoch: 5,
        ownerLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        runIncarnationId: "inc-1",
        executionScope: {
          workspace: "/home/owner/workspace",
          workspaceHeader: "workspace",
          sandboxId,
          model: "test-model",
          modelProviderRevision: 1,
          privacyMaskingRevision: null,
        },
        createdAt: "2026-12-22T00:00:00.000Z",
        updatedAt: "2026-12-22T00:00:00.000Z",
      };
      // Simulate a crash after the outbox rename and before the range was
      // recorded. A restarted SDK can replay "Hello" in a different chunk.
      const storage = new WorkspaceManager(path.join(first.config.LINKSENSE_USER_DATA_ROOT, ".harness-controller"));
      storage.bindOwner(conversationId, ownerId);
      await new RunnerEventOutboxStore(storage).appendBatchWithDeliveryIds(conversationId, [{
        deliveryId: randomUUID(),
        event: {
          harness: "ai-sdk", runtimeGeneration, turnId: projectionTurnId, bindingLeaseEpoch: 4,
          eventType: "conversation.message.delta", visibility: "user_visible",
          payload: { schema_version: 1, item_id: projectionTurnId, delta: "Hel" },
        },
      }]);
      const recoveryAdvance = vi.fn(async (
        _sessionId: string,
        update: Record<string, unknown>,
      ) => ({
        applied: true,
        binding: { ...activeBinding, ...update, revision: activeBinding.revision + 1 },
      }));
      const claimBinding = vi.fn(async () => ({
        binding: activeBinding,
        acquired: true,
      }));
      const openSession = vi.fn(async (input: { executionScope?: unknown }) => ({
        sessionId,
        sandboxId,
        runId: "run-1",
        runIncarnationId: "inc-1",
        executionScope: input.executionScope,
      }));
      const second = await createController({
        root: first.root,
        supervisorOverrides: {
          claimBinding,
          openSession,
          advanceBinding: recoveryAdvance,
        },
      });

      // Simulate a steer that was accepted locally but never acknowledged
      // before the crash: recovery must keep it uncertain instead of replaying.
      (second.controller as unknown as {
        workspaceManager: { bindOwner(conversationId: string, ownerId: string): void };
      }).workspaceManager.bindOwner(conversationId, ownerId);
      const steerId = randomUUID();
      const steerStore = (second.controller as unknown as {
        steers: {
          createStarting(input: Record<string, unknown>): Promise<unknown>;
          readAlternative(conversationId: string, operationId: string): Promise<{ status: string } | null>;
        };
      }).steers;
      await steerStore.createStarting({
        harness: "ai-sdk",
        operationId: steerId,
        conversationId,
        projectionTurnId,
        ownerId,
        inputFingerprint: "e".repeat(64),
        runtimeGeneration,
      });

      await second.controller.recoverPendingTurns();
      await vi.waitFor(() => {
        const terminal = second.deliveredEvents.find((event) =>
          event.eventType === "conversation.status.changed" &&
          (event.payload as { turn_status?: unknown }).turn_status === "completed");
        expect(terminal).toBeDefined();
        expect(recoveryAdvance).toHaveBeenCalledWith(sessionId, { phase: "idle" });
      }, { timeout: 5_000 });

      expect(claimBinding).toHaveBeenCalledWith(expect.objectContaining({
        ownerId,
        conversationId,
        harness: "ai-sdk",
      }));
      expect(openSession).toHaveBeenCalledWith(expect.objectContaining({
        runIncarnationId: "inc-1",
        organizationMemoryEnabled: true,
        gatewayToken: "replacement-gateway-token",
        mcpServers: expect.objectContaining({
          linksense_core: expect.objectContaining({ url: "http://replacement:8080/recovered-mcp" }),
        }),
        executionScope: activeBinding.executionScope,
      }));
      expect(second.deliveredEvents.filter(event => event.eventType === "conversation.message.delta"))
        .toMatchObject([
          { bindingLeaseEpoch: 5, payload: { delta: "Hel" } },
          { bindingLeaseEpoch: 5, payload: { delta: "lo" } },
          { bindingLeaseEpoch: 5, payload: { delta: " world" } },
        ]);
      expect(second.workerRequests.filter(({ method }) => method === "POST")[0]?.path).toContain("/turns/durable/recover");
      expect(second.workerRequests.find(({ path }) => path.endsWith("/turns/durable/recover"))?.body)
        .toMatchObject({ organizationMemoryEnabled: true });
      expect(second.supervisor.prompt).not.toHaveBeenCalled();
      expect(recoveryAdvance).toHaveBeenCalledWith(sessionId, { phase: "idle" });
      expect((await steerStore.readAlternative(conversationId, steerId))?.status).toBe("uncertain");
      const readLaunchRecord = (second.controller as unknown as {
        readLaunchRecord(id: string): Promise<unknown>;
      }).readLaunchRecord.bind(second.controller);
      expect(await readLaunchRecord(conversationId)).toBeNull();
      await second.controller.close();
    } finally {
      // The crashed controller is intentionally not closed: its pending read
      // models a terminated process whose in-memory state never resumes.
    }
  });

  it("recovers the recorded submission if the binding has the original receipt", async () => {
    const first = await createController({
      supervisorOverrides: {
        prompt: vi.fn(() => new Promise<never>(() => undefined)),
      },
    });
    const startPromise = first.controller.handleConversationRequest({
      method: "POST",
      pathname: `/conversations/${conversationId}/turns/start`,
      body: startBody(),
      ctx: context(),
    });
    void startPromise;
    await vi.waitFor(async () => {
      const record = await (first.controller as unknown as {
        readLaunchRecord(id: string): Promise<{
          phase?: string;
          preparedTurn?: Record<string, unknown> | null;
        } | null>;
      }).readLaunchRecord(conversationId);
      expect(record?.phase).toBe("submitting");
      expect(record?.preparedTurn).not.toHaveProperty("promptInitialText");
      expect(record?.preparedTurn).not.toHaveProperty("gatewayToken");
    }, { timeout: 2_000 });

    const drive = vi.fn(async () => "ran" as const);
    const prompt = vi.fn(async () => ({ submissionId: "must-not-submit" }));
    const readStream = vi.fn(async () => ({
      fullStream: {
        async *[Symbol.asyncIterator]() {
          yield { type: "text-delta", text: "Recovered" };
          yield { type: "finish", finishReason: "stop" };
        },
      },
      text: Promise.resolve("Recovered"),
    }));
    const original = await first.supervisor.claimBinding();
    const second = await createController({
      root: first.root,
      supervisorOverrides: {
        drive, prompt, readStream,
        claimBinding: vi.fn(async () => ({
          ...original,
          binding: { ...original.binding, submissionId: "original-submission" },
        })),
      },
    });
    (second.controller as unknown as {
      workspaceManager: { bindOwner(conversationId: string, ownerId: string): void };
    }).workspaceManager.bindOwner(conversationId, ownerId);
    try {
      await second.controller.recoverPendingTurns();
      await vi.waitFor(() => {
        const terminal = second.deliveredEvents.find((event) =>
          event.eventType === "conversation.status.changed" &&
          (event.payload as { turn_status?: unknown }).turn_status === "completed");
        expect(terminal).toBeDefined();
      }, { timeout: 5_000 });
      expect(prompt).not.toHaveBeenCalled();
      expect(drive).toHaveBeenCalledWith(sessionId, expect.any(AbortSignal));
      expect(readStream).toHaveBeenCalledWith(
        sessionId, { type: "submission", submissionId: "original-submission" }, expect.any(AbortSignal),
      );
      await vi.waitFor(async () => {
        await expect((second.controller as unknown as {
          readLaunchRecord(id: string): Promise<unknown>;
        }).readLaunchRecord(conversationId)).resolves.toBeNull();
      }, { timeout: 2_000 });
    } finally {
      await second.controller.close();
    }
  });

  it("keeps an unproved submission uncertain without driving or resubmitting it", async () => {
    const first = await createController({
      supervisorOverrides: {
        prompt: vi.fn(() => new Promise<never>(() => undefined)),
      },
    });
    const startPromise = first.controller.handleConversationRequest({
      method: "POST",
      pathname: `/conversations/${conversationId}/turns/start`,
      body: startBody(),
      ctx: context(),
    });
    void startPromise;
    await vi.waitFor(async () => {
      const record = await (first.controller as unknown as {
        readLaunchRecord(id: string): Promise<{ phase?: string } | null>;
      }).readLaunchRecord(conversationId);
      expect(record?.phase).toBe("submitting");
    }, { timeout: 2_000 });

    const drive = vi.fn(async () => "skipped" as const);
    const prompt = vi.fn(async () => ({ submissionId: "reconciled-submission" }));
    const second = await createController({
      root: first.root,
      supervisorOverrides: { drive, prompt },
    });
    (second.controller as unknown as {
      workspaceManager: { bindOwner(conversationId: string, ownerId: string): void };
    }).workspaceManager.bindOwner(conversationId, ownerId);
    try {
      await second.controller.recoverPendingTurns();
      const status = await second.controller.handleConversationRequest({
        method: "GET",
        pathname: "/conversations/" + conversationId + "/turns/start/" + projectionTurnId,
        body: undefined,
        ctx: context(),
      });
      expect(status?.body).toMatchObject({
        status: "uncertain", errorCode: "RUNNER_TURN_START_RESULT_UNCERTAIN",
      });
      expect(prompt).not.toHaveBeenCalled();
      expect(drive).not.toHaveBeenCalled();
    } finally {
      await second.controller.close();
    }
  });

  it("acknowledges interrupt phase 1 once and does not duplicate the provider cancel on retry", async () => {
    let resolveCancel: (value: { submissionId: string }) => void = () => undefined;
    const cancelResult = new Promise<{ submissionId: string }>((resolve) => {
      resolveCancel = resolve;
    });
    let releaseDrive: (value: string) => void = () => undefined;
    const driveResult = new Promise<string>((resolve) => {
      releaseDrive = resolve;
    });
    const cancel = vi.fn(async () => await cancelResult);
    const drive = vi.fn<(sessionId: string, signal: AbortSignal) => Promise<string>>(() => driveResult);
    const { controller, advanceCalls } = await createController({
      supervisorOverrides: {
        cancel,
        drive,
      },
    });
    try {
      const started = await controller.handleConversationRequest({
        method: "POST",
        pathname: `/conversations/${conversationId}/turns/start`,
        body: startBody(),
        ctx: context(),
      });
      expect(started?.statusCode).toBe(200);
      await vi.waitFor(() => expect(drive).toHaveBeenCalledOnce());
      const interruptBody = {
        ownerId,
        expectedRuntimeGeneration: runtimeGeneration,
      };
      const first = await controller.handleConversationRequest({
        method: "POST",
        pathname: `/conversations/${conversationId}/turns/start/${projectionTurnId}/interrupt`,
        body: interruptBody,
        ctx: context(),
      });
      expect(first?.statusCode).toBe(200);
      expect(first?.body).toMatchObject({ code: "TURN_INTERRUPT_REQUESTED" });
      expect(cancel).toHaveBeenCalledExactlyOnceWith(sessionId, projectionTurnId);
      // Keep the active binding until the native cancel has checked its lease.
      expect(drive.mock.calls[0]?.[1].aborted).toBe(false);
      // Retry while the provider cancel is still unacknowledged.
      const retryPending = await controller.handleConversationRequest({
        method: "POST",
        pathname: `/conversations/${conversationId}/turns/start/${projectionTurnId}/interrupt`,
        body: interruptBody,
        ctx: context(),
      });
      expect(retryPending?.body).toMatchObject({ code: "TURN_INTERRUPT_REQUESTED" });
      expect(cancel).toHaveBeenCalledTimes(1);
      resolveCancel({ submissionId: "cancel-1" });
      await cancelResult;
      await Promise.resolve();
      const retrySubmitted = await controller.handleConversationRequest({
        method: "POST",
        pathname: `/conversations/${conversationId}/turns/start/${projectionTurnId}/interrupt`,
        body: interruptBody,
        ctx: context(),
      });
      expect(retrySubmitted?.body).toMatchObject({ code: "TURN_INTERRUPT_REQUESTED" });
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(drive.mock.calls[0]?.[1].aborted).toBe(true);
      releaseDrive("aborted");
      await vi.waitFor(() => {
        expect(advanceCalls.map(({ update }) => update)).toContainEqual({ phase: "interrupted" });
      }, { timeout: 2_000 });
    } finally {
      resolveCancel({ submissionId: "cancel-cleanup" });
      releaseDrive("cleanup");
      await controller.close();
    }
  });

  it("routes controller /conversations traffic through durable orchestration when ready", async () => {
    const { config, request, supervisor } = await createController();
    const server = buildControllerServer(
      config,
      { request } as unknown as WorkerManager,
      undefined,
      () => ({ status: "ready", deploymentId: "deployment-test", agentIds: ["linksense-ai-sdk-v1"] }),
      { getSupervisor: () => supervisor as unknown as HarnessSupervisor },
    );
    try {
      const response = await server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/start`,
        headers: {
          authorization: `Bearer ${secret}`,
          "x-linksense-owner-id": ownerId,
          "x-linksense-ai-harness": "ai-sdk",
          "x-linksense-workspace": "workspace",
        },
        payload: startBody(),
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        status: "succeeded",
        result: { harness: "ai-sdk", codexThreadId: null, codexTurnId: null },
      });
      expect(request).toHaveBeenCalledWith(
        ownerId,
        `/conversations/${conversationId}/turns/durable/prepare`,
        "POST",
        expect.any(Buffer),
        120_000,
        "workspace",
        undefined,
        expect.any(Object),
        "ai-sdk",
        { ownerInstanceId: "controller-1", ownerLeaseEpoch: 4 },
      );
      expect(request).not.toHaveBeenCalledWith(
        expect.anything(),
        `/conversations/${conversationId}/turns/start`,
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
      );
    } finally {
      await server.close();
    }
  });
});

describe("durable turn production regressions", () => {
  it("waits for an in-progress projection write before closing the event sink", async () => {
    const fixture = await createController();
    const started = deferred<void>();
    const release = deferred<void>();
    const written = deferred<void>();
    const write = HttpRunnerEventSink.prototype.writeDurableProjection;
    const writeSpy = vi.spyOn(HttpRunnerEventSink.prototype, "writeDurableProjection")
      .mockImplementationOnce(async function (this: HttpRunnerEventSink, ...args) {
        started.resolve();
        await release.promise;
        try {
          await write.apply(this, args);
        } finally {
          written.resolve();
        }
      });
    const closeSink = vi.spyOn(HttpRunnerEventSink.prototype, "close");
    let closing: Promise<void> | undefined;
    try {
      expect(await fixture.controller.handleConversationRequest({
        method: "POST",
        pathname: `/conversations/${conversationId}/turns/start`,
        body: startBody(),
        ctx: context(),
      })).toMatchObject({ statusCode: 200 });
      await started.promise;
      closing = fixture.controller.close();
      expect(closeSink).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await (closing ?? fixture.controller.close());
      if (writeSpy.mock.calls.length > 0) await written.promise;
      writeSpy.mockRestore();
      closeSink.mockRestore();
    }
  });

  it("preserves a submitted turn on Controller shutdown without recording an interrupt", async () => {
    const fixture = await createController({ blocksReadStream: true });
    const response = await fixture.controller.handleConversationRequest({
      method: "POST",
      pathname: "/conversations/" + conversationId + "/turns/start",
      body: startBody(),
      ctx: context(),
    });
    expect(response?.statusCode).toBe(200);
    const closing = fixture.controller.close();
    const result = await Promise.race([
      closing.then(() => "closed"),
      new Promise((resolve) => setTimeout(() => resolve("waiting for the original turn"), 1000)),
    ]);
    expect(result).toBe("closed");
    expect(fixture.supervisor.cancel).not.toHaveBeenCalled();
    const record = await (fixture.controller as unknown as {
      readLaunchRecord(id: string): Promise<{ submissionId?: string } | null>;
    }).readLaunchRecord(conversationId);
    expect(record?.submissionId).toBe("submission-1");
  });

  it("keeps a bound World conversation off the legacy Worker when the Supervisor is unavailable", async () => {
    const legacy = await createController({ backend: "legacy" });
    const request = { method: "POST", pathname: "/conversations/" + conversationId + "/turns/start",
      body: startBody(), ctx: context() };
    try {
      expect(await legacy.controller.handleConversationRequest(request)).toBeNull();
      expect(legacy.supervisor.reserveBinding).not.toHaveBeenCalled();
    } finally {
      await legacy.controller.close();
    }

    const world = await createController({ backend: "world" });
    const unready = new DurableTurnController({
      config: world.config,
      workers: world.workers,
      getSupervisor: () => undefined,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger,
    });
    try {
      expect(await unready.handleConversationRequest(request)).toMatchObject({ statusCode: 503 });
      expect(world.request).not.toHaveBeenCalled();
    } finally {
      await unready.close();
      await world.controller.close();
    }
  });

  it("settles a terminal projection after recovery without holding its own lock", async () => {
    const first = await createController({ blocksReadStream: true, holdEventDelivery: true });
    const started = await first.controller.handleConversationRequest({
      method: "POST",
      pathname: "/conversations/" + conversationId + "/turns/start",
      body: startBody(),
      ctx: context(),
    });
    expect(started?.statusCode).toBe(200);
    const { DurableTurnProjector } = await import("../src/harness/durable-projection.js");
    const sink = (first.controller as unknown as {
      eventSink: import("../src/event-sink.js").HttpRunnerEventSink;
    }).eventSink;
    const projector = await DurableTurnProjector.open({
      conversationId,
      harness: "ai-sdk",
      runtimeGeneration,
      turnId: projectionTurnId,
      submissionId: "submission-1",
      bindingLeaseEpoch: 4,
      sink,
    });
    await projector.complete("The fixture reply", "completed");
    await sink.close(0);

    const claimed = await first.supervisor.claimBinding();
    const restarted = await createController({
      root: first.root,
      minimumDeliveryEpoch: 5,
      supervisorOverrides: {
        claimBinding: vi.fn(async () => ({
          ...claimed,
          binding: { ...claimed.binding, ownerLeaseEpoch: 5 },
        })),
      },
    });
    try {
      const outcome = await Promise.race([
        restarted.controller.recoverPendingTurns().then(() => "recovered"),
        new Promise((resolve) => setTimeout(() => resolve("blocked"), 500)),
      ]);
      expect(outcome).toBe("recovered");
      await vi.waitFor(() => {
        expect(restarted.deliveredEvents).toEqual(expect.arrayContaining([
          expect.objectContaining({ eventType: "conversation.message.completed", bindingLeaseEpoch: 5 }),
          expect.objectContaining({ eventType: "conversation.status.changed", bindingLeaseEpoch: 5 }),
        ]));
      });
      expect(restarted.supervisor.drive).not.toHaveBeenCalled();
      expect(restarted.supervisor.openSession).not.toHaveBeenCalled();
      await restarted.controller.close();
    } finally {
      // The original controller is intentionally left at the crash boundary.
    }
  });

  it("leaves a persisted start in progress until recovery can take the prior lease", async () => {
    const first = await createController({
      supervisorOverrides: {
        prompt: vi.fn(() => new Promise<never>(() => undefined)),
      },
    });
    void first.controller.handleConversationRequest({
      method: "POST",
      pathname: "/conversations/" + conversationId + "/turns/start",
      body: startBody(),
      ctx: context(),
    });
    await vi.waitFor(() => expect(first.supervisor.prompt).toHaveBeenCalledTimes(1));

    const restarted = await createController({ root: first.root });
    try {
      const response = await restarted.controller.handleConversationRequest({
        method: "GET",
        pathname: "/conversations/" + conversationId + "/turns/start/" + projectionTurnId,
        body: undefined,
        ctx: context(),
      });
      expect(response?.body).toMatchObject({ status: "starting" });
    } finally {
      await restarted.controller.close();
    }
  });

  it("projects the goal outcome and removes the control tag from user-visible text", async () => {
    const text = "Made progress.\n<goal_outcome>continue</goal_outcome>";
    const readStream = vi.fn(async () => ({
      fullStream: {
        async *[Symbol.asyncIterator]() {
          yield { type: "text-delta", text };
          yield { type: "finish", finishReason: "stop" };
        },
      },
      text: Promise.resolve(text),
    }));
    const { controller, deliveredEvents } = await createController({ supervisorOverrides: { readStream } });
    try {
      const response = await controller.handleConversationRequest({
        method: "POST",
        pathname: "/conversations/" + conversationId + "/turns/start",
        body: { ...startBody(), goal: { objective: "Complete the fixture", tokenBudget: 2000 } },
        ctx: context(),
      });
      expect(response?.statusCode).toBe(200);
      await vi.waitFor(() => {
        const message = deliveredEvents.find((event) => event.eventType === "conversation.message.completed");
        const terminal = deliveredEvents.find((event) => event.eventType === "conversation.status.changed");
        expect(message?.payload).toMatchObject({ text: "Made progress." });
        expect(terminal?.payload).toMatchObject({ turn_status: "completed", goal_outcome: "continue" });
        expect(deliveredEvents.some((event) => event.eventType === "conversation.message.delta")).toBe(false);
      });
    } finally {
      await controller.close();
    }
  });
});
