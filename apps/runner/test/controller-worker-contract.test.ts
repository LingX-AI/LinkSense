import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  imagePreviewRegistrationSchema,
  runnerPrivacyMaskingCaptureSchema,
  type RunnerPrivacyMaskingCapture,
} from "@linksense/shared";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseRunnerConfig } from "../src/config.js";
import { buildControllerServer } from "../src/controller/server.js";
import { ownerWorkerSecret } from "../src/controller/storage-key.js";
import { FetchWorkerTransport } from "../src/controller/worker-http-client.js";
import type { WorkerManager } from "../src/controller/worker-manager.js";
import { HttpRunnerEventSink } from "../src/event-sink.js";
import type {
  AppServerProcessPool,
  StartTurnInput,
} from "../src/process-pool.js";
import { buildRunnerServer } from "../src/server.js";
import { WorkspaceManager } from "../src/workspace/workspace-manager.js";

const ownerId = "01900000-0000-7000-8000-000000000002";
const conversationId = "01900000-0000-7000-8000-000000000003";
const projectionTurnId = "01900000-0000-7000-8000-000000000004";
const capabilityId = "01900000-0000-7000-8000-000000000005";
const globalSecret = "runner-contract-probe-secret-000000000000";

describe("controller and dynamic worker HTTP contracts", () => {
  let root: string;

  beforeEach(async () => {
    vi.stubEnv("LOG_LEVEL", "silent");
    root = await mkdtemp(
      path.join(tmpdir(), "linksense-controller-worker-contract-"),
    );
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  });

  it("sends origin-form requests to the worker without following redirects", async () => {
    const fetchWorker = vi.fn<typeof fetch>().mockResolvedValue(new Response("ok"));
    vi.stubGlobal("fetch", fetchWorker);
    const transport = new FetchWorkerTransport();
    const endpoint = "http://127.0.0.1:8080";

    const response = await transport.request(endpoint, "/health/state?detail=true", "GET", {});

    expect(response.statusCode).toBe(200);
    expect(fetchWorker).toHaveBeenCalledExactlyOnceWith(
      new URL("/health/state?detail=true", endpoint),
      expect.objectContaining({ redirect: "error" }),
    );
  });

  it("requires an origin-form path before invoking the worker transport", async () => {
    const fetchWorker = vi.fn<typeof fetch>().mockResolvedValue(new Response("ok"));
    vi.stubGlobal("fetch", fetchWorker);

    await expect(new FetchWorkerTransport().request(
      "http://127.0.0.1:8080", "health/state", "GET", {},
    )).rejects.toThrow("worker request path must stay on the worker origin");
    expect(fetchWorker).not.toHaveBeenCalled();
  });

  it.each([undefined, "01900000-0000-7000-8000-000000000006"])(
    "relays native image previews from the worker sink through the controller with service session %s",
    async (serviceSessionId) => {
      const fileId = "01900000-0000-7000-8000-000000000007";
      const input = {
        conversationId,
        turnId: "native-turn-1",
        workspaceRelativePath: ".linksense/inline-images/preview.png",
        displayName: "preview.png",
        mimeType: "image/png" as const,
      };
      const api = Fastify({ logger: false });
      const registerPreview = vi.fn((body: unknown) => {
        expect(imagePreviewRegistrationSchema.parse(body)).toEqual(input);
        return { file_id: fileId };
      });
      api.post("/internal/image-previews", async (request) => {
        expect(request.headers.authorization).toBe(`Bearer ${globalSecret}`);
        expect(request.headers["x-linksense-owner-id"]).toBe(ownerId);
        expect(request.headers["x-linksense-service-session"]).toBe(serviceSessionId);
        return registerPreview(request.body);
      });
      const apiUrl = await api.listen({ host: "127.0.0.1", port: 0 });
      const workers = { request: vi.fn<WorkerManager["request"]>() } as unknown as WorkerManager;
      const controller = buildControllerServer(parseRunnerConfig({
        LINKSENSE_RUNNER_MODE: "controller",
        LINKSENSE_USER_DATA_ROOT: path.join(root, "users"),
        LINKSENSE_RUNNER_SHARED_SECRET: globalSecret,
        LINKSENSE_API_INTERNAL_URL: apiUrl,
      }), workers);
      let sink: HttpRunnerEventSink | undefined;
      try {
        const controllerUrl = await controller.listen({ host: "127.0.0.1", port: 0 });
        const workspaceManager = new WorkspaceManager(path.join(root, "users"));
        workspaceManager.bindOwner(conversationId, ownerId);
        sink = new HttpRunnerEventSink(
          controllerUrl,
          ownerWorkerSecret(ownerId, globalSecret, serviceSessionId),
          workspaceManager,
          serviceSessionId ? { serviceSessionId } : {},
        );

        await expect(sink.registerImagePreview(input)).resolves.toEqual({ file_id: fileId });
        expect(registerPreview).toHaveBeenCalledExactlyOnceWith(input);
        expect(workers.request).not.toHaveBeenCalled();
      } finally {
        await sink?.close();
        await controller.close();
        await api.close();
      }
    },
  );

  it.each([
    { serviceSessionId: undefined, legacyApi: false },
    { serviceSessionId: "01900000-0000-7000-8000-000000000006", legacyApi: false },
    { serviceSessionId: undefined, legacyApi: true },
  ])(
    "relays privacy masking captures through the controller ($serviceSessionId, legacy API: $legacyApi)",
    async ({ serviceSessionId, legacyApi }) => {
      const capture: RunnerPrivacyMaskingCapture = {
        request_id: "01900000-0000-7000-8000-000000000020",
        owner_id: ownerId,
        conversation_id: conversationId,
        turn_id: null,
        model: "test-model",
        kinds: { TERM: 1 },
        masked_count: 1,
        hints: [{ kind: "TERM", length: 4, location: "prompt", count: 1 }],
        observed_at: "2026-11-20T00:00:00.000Z",
      };
      const api = Fastify({ logger: false });
      const record = vi.fn();
      api.post("/internal/runner/privacy-masking", async (request, reply) => {
        expect(request.headers.authorization).toBe(`Bearer ${globalSecret}`);
        expect(request.headers["x-linksense-owner-id"]).toBe(ownerId);
        expect(request.headers["x-linksense-service-session"]).toBe(serviceSessionId);
        if (legacyApi && Object.hasOwn(Object(request.body), "hints")) {
          return reply.code(400).send({ success: false, error_code: "VALIDATION_ERROR" });
        }
        record(runnerPrivacyMaskingCaptureSchema.parse(request.body));
        return { recorded: true };
      });
      const apiUrl = await api.listen({ host: "127.0.0.1", port: 0 });
      const workers = { request: vi.fn<WorkerManager["request"]>() } as unknown as WorkerManager;
      const controller = buildControllerServer(parseRunnerConfig({
        LINKSENSE_RUNNER_MODE: "controller",
        LINKSENSE_USER_DATA_ROOT: path.join(root, "users"),
        LINKSENSE_RUNNER_SHARED_SECRET: globalSecret,
        LINKSENSE_API_INTERNAL_URL: apiUrl,
      }), workers);
      let sink: HttpRunnerEventSink | undefined;
      try {
        const controllerUrl = await controller.listen({ host: "127.0.0.1", port: 0 });
        const workspaceManager = new WorkspaceManager(path.join(root, "users"));
        workspaceManager.bindOwner(conversationId, ownerId);
        sink = new HttpRunnerEventSink(
          controllerUrl,
          ownerWorkerSecret(ownerId, globalSecret, serviceSessionId),
          workspaceManager,
          serviceSessionId ? { serviceSessionId } : {},
        );

        await expect(sink.recordPrivacyMasking(capture)).resolves.toBeUndefined();
        expect(record).toHaveBeenCalledExactlyOnceWith(legacyApi ? { ...capture, hints: [] } : capture);
        expect(workers.request).not.toHaveBeenCalled();
      } finally {
        await sink?.close();
        await controller.close();
        await api.close();
      }
    },
  );

  it("uses a request-specific worker transport timeout when provided", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response("{}", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const transport = new FetchWorkerTransport(60_000);

    await transport.request(
      "http://127.0.0.1:4000",
      "/conversations/test/reconcile",
      "POST",
      { "content-type": "application/json" },
      Buffer.from("{}"),
      110_000,
    );

    expect(timeoutSpy).toHaveBeenCalledWith(110_000);
  });

  it("preserves capability metadata, the memory route and privacy masking over Fetch", async () => {
    const memoryExtraction = {
      model: "memory-model",
      reasoningEffort: "low",
      baseUrl: "https://memory.example.test/v1",
      protocolMode: "chat_completions_bridge",
      apiKey: "test-memory-key",
      pricing: {
        input_price_per_million: "0.2",
        cached_input_price_per_million: "0.02",
        output_price_per_million: "0.5",
      },
    };
    const privacyMasking = {
      revision: 3,
      secrets: true,
      personal: false,
      kinds: {},
      words: ["Nightjar"],
      words_any_case: true,
      words_whole: true,
      actions: {},
      allow: [],
      placeholder_key: "b".repeat(64),
    };
    const controllerConfig = parseRunnerConfig({
      LINKSENSE_RUNNER_MODE: "controller",
      LINKSENSE_USER_DATA_ROOT: path.join(root, "users"),
      LINKSENSE_RUNNER_SHARED_SECRET: globalSecret,
      LINKSENSE_API_INTERNAL_URL: "http://127.0.0.1:1",
    });
    const scopedSecret = ownerWorkerSecret(ownerId, globalSecret);
    const workerConfig = parseRunnerConfig({
      LINKSENSE_RUNNER_MODE: "worker",
      LINKSENSE_WORKER_OWNER_ID: ownerId,
      LINKSENSE_USER_DATA_ROOT: "/home/linksense",
      LINKSENSE_RUNNER_SHARED_SECRET: scopedSecret,
      LINKSENSE_API_INTERNAL_URL: "http://127.0.0.1:1",
    });

    let workerInput: StartTurnInput | undefined;
    let workerHeaders:
      | {
          authorization: string | undefined;
          ownerId: string | string[] | undefined;
          contentType: string | undefined;
        }
      | undefined;
    const pool = {
      runningCount: 0,
      size: 0,
      beginStartOperation: vi.fn(async (input: StartTurnInput) => {
        workerInput = input;
        const now = new Date().toISOString();
        return {
          conversationId: input.conversationId,
          projectionTurnId: input.projectionTurnId,
          ownerId: input.ownerId,
          status: "starting" as const,
          createdAt: now,
          updatedAt: now,
        };
      }),
    } as unknown as AppServerProcessPool;
    const workspaceManager = {
      bindOwner: vi.fn(),
    } as unknown as WorkspaceManager;
    const workerServer = buildRunnerServer(
      workerConfig,
      pool,
      workspaceManager,
    );
    workerServer.addHook("onRequest", async (request) => {
      if (!request.url.endsWith("/turns/start")) return;
      workerHeaders = {
        authorization: request.headers.authorization,
        ownerId: request.headers["x-linksense-owner-id"],
        contentType: request.headers["content-type"],
      };
    });
    await workerServer.listen({ host: "127.0.0.1", port: 0 });

    try {
      const address = workerServer.server.address();
      if (!address || typeof address === "string") {
        throw new Error("temporary worker address unavailable");
      }
      const transport = new FetchWorkerTransport(10_000);
      let forwardedBody: Record<string, unknown> | undefined;
      const workers = {
        health: vi.fn(),
        stopAllWorkers: vi.fn(),
        request: vi.fn(
          async (
            forwardedOwnerId: string,
            requestPath: string,
            method: string,
            body?: Buffer,
          ) => {
            expect(forwardedOwnerId).toBe(ownerId);
            forwardedBody = body
              ? (JSON.parse(body.toString("utf8")) as Record<string, unknown>)
              : undefined;
            return transport.request(
              `http://127.0.0.1:${address.port}`,
              requestPath,
              method,
              {
                authorization: `Bearer ${scopedSecret}`,
                "x-linksense-owner-id": ownerId,
                ...(body ? { "content-type": "application/json" } : {}),
              },
              body,
            );
          },
        ),
      } as unknown as WorkerManager;
      const controllerServer = buildControllerServer(controllerConfig, workers);
      try {
        const response = await controllerServer.inject({
          method: "POST",
          url: `/conversations/${conversationId}/turns/start`,
          headers: {
            authorization: `Bearer ${globalSecret}`,
            "x-linksense-owner-id": ownerId,
          },
          payload: {
            ownerId,
            projectionTurnId,
            appServerProcessLimit: 20,
            model: "test-model",
            reasoningEffort: "medium",
            modelProvider: {
              revision: 1,
              baseUrl: "https://models.example.test/v1",
              protocolMode: "native_responses",
              apiKey: "test-provider-key",
              memoryExtraction,
              privacyMasking,
            },
            expectedRuntimeGeneration: "01900000-0000-7000-8000-000000000010",
            capabilityGeneration: "a".repeat(64),
            codexThreadId: null,
            context: {
              userInput: "Use the selected PDF plugin.",
              requireFinalResponse: true,
              selectedKnowledgeBases: [{ id: "10000000-0000-4000-8000-000000000001", name: "Knowledge base" }],
              attachments: [],
              priorityPlugins: [
                {
                  id: capabilityId,
                  name: "pdf",
                  description: null,
                },
              ],
              prioritySkills: [],
            },
            capabilities: [
              {
                id: capabilityId,
                name: "pdf",
                type: "plugin",
                revision: "2026-07-19T00:00:00.000Z",
              },
            ],
          },
        });

        expect(response.statusCode).toBe(202);
        expect(response.body).not.toContain(memoryExtraction.apiKey);
        expect(workerHeaders).toEqual({
          authorization: `Bearer ${scopedSecret}`,
          ownerId,
          contentType: "application/json",
        });
        expect(forwardedBody?.environment).toEqual({});
        expect(forwardedBody?.context).toMatchObject({
          requireFinalResponse: true,
          selectedKnowledgeBases: [{ id: "10000000-0000-4000-8000-000000000001", name: "Knowledge base" }],
        });
        expect(workerInput).toMatchObject({
          ownerId,
          conversationId,
          projectionTurnId,
          expectedRuntimeGeneration: "01900000-0000-7000-8000-000000000010",
          capabilityGeneration: "a".repeat(64),
          codexThreadId: null,
          environment: {},
          modelProvider: { memoryExtraction, privacyMasking },
          context: {
            requireFinalResponse: true,
            selectedKnowledgeBases: [{ id: "10000000-0000-4000-8000-000000000001", name: "Knowledge base" }],
            priorityPlugins: [
              {
                id: capabilityId,
                name: "pdf",
                description: null,
              },
            ],
          },
          capabilities: [
            {
              id: capabilityId,
              name: "pdf",
              type: "plugin",
              revision: "2026-07-19T00:00:00.000Z",
            },
          ],
        });
        expect(forwardedBody).not.toHaveProperty("capabilities.0.sourcePath");
      } finally {
        await controllerServer.close();
      }
    } finally {
      await workerServer.close();
    }
  });
});
