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

async function createController() {
  const root = await mkdtemp(path.join(tmpdir(), "linksense-durable-controller-"));
  roots.push(root);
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
    openSession: vi.fn(async () => ({
      sessionId,
      sandboxId,
      runId: "run-1",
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
  };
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
        { runId: "run-1", phase: "active" },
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
