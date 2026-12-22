import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Logger } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import { parseRunnerConfig } from "../src/config.js";
import { buildControllerServer } from "../src/controller/server.js";
import {
  DurableTurnController,
  type DurableTurnRequestContext,
} from "../src/controller/durable-turn-controller.js";
import type { HarnessSupervisor } from "../src/controller/harness-supervisor.js";
import type { WorkerManager } from "../src/controller/worker-manager.js";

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
  root?: string;
  blocksReadStream?: boolean;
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
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url.endsWith("/internal/runner/events")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        events?: { deliveryId: string; event: Record<string, unknown> }[];
      };
      for (const entry of body.events ?? []) deliveredEvents.push(entry.event);
      return Response.json({
        data: {
          accepted_delivery_ids: (body.events ?? []).map((entry) => entry.deliveryId),
        },
      });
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
    if (requestPath.endsWith("/turns/durable/prepare")) {
      return {
        statusCode: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify({
          promptText: "run the durable turn",
          promptInitialText: "initial durable prompt",
          readableAttachmentPaths: [],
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
  const workers = { request } as unknown as WorkerManager;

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
  const supervisor = {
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
    logger: {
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
    advanceCalls,
  };
}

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
          },
        }),
        { submissionId: "submission-1" },
      ]));
      await vi.waitFor(() => {
        const terminal = deliveredEvents.find((event) =>
          event.eventType === "conversation.status.changed" &&
          (event.payload as { turn_status?: unknown }).turn_status === "completed");
        expect(terminal).toBeDefined();
        expect(workerRequests.map(({ path: requestPath }) => requestPath)).toEqual([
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
      const started = await first.controller.handleConversationRequest({
        method: "POST",
        pathname: `/conversations/${conversationId}/turns/start`,
        body: startBody(),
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
        ownerLeaseEpoch: 2,
        ownerLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        runIncarnationId: "inc-1",
        executionScope: {
          workspace: "/home/owner/workspace",
          workspaceHeader: "workspace",
          sandboxId,
          model: "test-model",
          modelProviderRevision: 1,
        },
        createdAt: "2026-12-22T00:00:00.000Z",
        updatedAt: "2026-12-22T00:00:00.000Z",
      };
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
        executionScope: {
          workspace: "/home/owner/workspace",
          workspaceHeader: "workspace",
          sandboxId,
          model: "test-model",
          modelProviderRevision: 1,
        },
      }));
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

  it("reconciles a crash during prompt submission without submitting twice when drive finds committed work", async () => {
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
          preparedTurn?: { promptInitialText?: string } | null;
        } | null>;
      }).readLaunchRecord(conversationId);
      expect(record?.phase).toBe("submitting");
      expect(record?.preparedTurn?.promptInitialText).toBe("initial durable prompt");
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
    const second = await createController({
      root: first.root,
      supervisorOverrides: { drive, prompt, readStream },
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
      expect(readStream).toHaveBeenCalledWith(sessionId, { type: "latest-api-response" });
      await vi.waitFor(async () => {
        await expect((second.controller as unknown as {
          readLaunchRecord(id: string): Promise<unknown>;
        }).readLaunchRecord(conversationId)).resolves.toBeNull();
      }, { timeout: 2_000 });
    } finally {
      await second.controller.close();
    }
  });

  it("submits once during crash reconciliation when drive proves no prompt was committed", async () => {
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
      await vi.waitFor(() => {
        const terminal = second.deliveredEvents.find((event) =>
          event.eventType === "conversation.status.changed" &&
          (event.payload as { turn_status?: unknown }).turn_status === "completed");
        expect(terminal).toBeDefined();
      }, { timeout: 5_000 });
      expect(prompt).toHaveBeenCalledTimes(1);
      expect(prompt).toHaveBeenCalledWith({
        sessionId,
        prompt: "initial durable prompt",
      });
      expect(drive.mock.calls.length).toBeGreaterThanOrEqual(2);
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
    const { controller, advanceCalls } = await createController({
      supervisorOverrides: {
        cancel,
        drive: vi.fn(async () => await driveResult),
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
      expect(cancel).toHaveBeenCalledTimes(1);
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
