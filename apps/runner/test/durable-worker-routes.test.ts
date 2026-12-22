import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { parseRunnerConfig } from "../src/config.js";
import type { HarnessRuntime } from "../src/harness/runtime.js";
import type { ModelGatewayLease, ModelGatewayLeaseInput } from "../src/model-gateway/model-gateway.js";
import type { AppServerProcessPool } from "../src/process-pool.js";
import { buildRunnerServer } from "../src/server.js";
import { WorkspaceManager } from "../src/workspace/workspace-manager.js";

const ownerId = "01900000-0000-7000-8000-000000000002";
const conversationId = "01900000-0000-7000-8000-000000000001";
const projectionTurnId = "01900000-0000-7000-8000-000000000004";
const runtimeGeneration = "01900000-0000-7000-8000-000000000010";
const capabilityGeneration = "a".repeat(64);
const workerSecret = "runner-555555555555555555555555555555";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function startBody(collaborationMode: "default" | "plan" = "default") {
  return {
    harness: "ai-sdk",
    ownerId,
    projectionTurnId,
    appServerProcessLimit: 20,
    expectedRuntimeGeneration: runtimeGeneration,
    capabilityGeneration,
    collaborationMode,
    model: "test-model",
    reasoningEffort: "medium" as const,
    modelProvider: {
      revision: 3,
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

async function createWorker() {
  const root = await mkdtemp(path.join(tmpdir(), "linksense-durable-worker-routes-"));
  roots.push(root);
  const config = parseRunnerConfig({
    LINKSENSE_RUNNER_MODE: "worker",
    LINKSENSE_WORKER_OWNER_ID: ownerId,
    LINKSENSE_USER_DATA_ROOT: path.join(root, "users"),
    LINKSENSE_RUNNER_SHARED_SECRET: workerSecret,
    LINKSENSE_API_INTERNAL_URL: "http://127.0.0.1:4000",
  });
  const workspaceManager = new WorkspaceManager(config.LINKSENSE_USER_DATA_ROOT, undefined, {
    fixedOwnerId: ownerId,
  });
  workspaceManager.bindOwner(conversationId, ownerId);
  const paths = await workspaceManager.ensureConversation(conversationId);
  const releaseLease = vi.fn();
  const lease: ModelGatewayLease = {
    token: "gateway-lease-token",
    setTurnCorrelation: vi.fn(),
    release: releaseLease,
  } as unknown as ModelGatewayLease;
  const issueLease = vi.fn((input: ModelGatewayLeaseInput) => {
    expect(input.conversationId).toBe(conversationId);
    expect(input.ownerId).toBe(ownerId);
    expect(input.model).toBe("test-model");
    expect(input.revision).toBe(3);
    return lease;
  });
  const modelGateway = {
    baseUrl: "http://127.0.0.1:4010",
    issueLease,
  };
  const publishBatch = vi.fn(async () => undefined);
  const prepareDurableTurn = vi.fn(async () => ({
    promptText: "durable prompt",
    promptInitialText: "initial durable prompt",
    readableAttachmentPaths: [],
    workspacePath: "workspace",
    workspaceDirectory: paths.workspace,
  }));
  const releaseDurableTurn = vi.fn(() => true);
  const durableCoreToolEnvironment = vi.fn<() => Record<string, string> | null>(() => ({
    LINKSENSE_CONVERSATION_ID: conversationId,
    LINKSENSE_COLLABORATION_MODE: "default",
    LINKSENSE_CORE_TOOL_PROFILE: "harness",
    LINKSENSE_CORE_TOOL_WORKSPACE_PATH: "workspace",
  }));
  const runtime = {
    size: 1,
    prepareDurableTurn,
    releaseDurableTurn,
    durableCoreToolEnvironment,
    withIdleConversation: async (
      _conversationId: string,
      action: () => Promise<void>,
    ) => await action(),
    closeAll: async () => undefined,
  } as unknown as HarnessRuntime;
  const server = buildRunnerServer(
    config,
    { closeConversation: vi.fn(async () => undefined) } as unknown as AppServerProcessPool,
    workspaceManager,
    undefined,
    undefined,
    undefined,
    { publishBatch },
    { "ai-sdk": runtime },
    modelGateway,
  );
  return {
    server,
    paths,
    issueLease,
    releaseLease,
    publishBatch,
    prepareDurableTurn,
    releaseDurableTurn,
    durableCoreToolEnvironment,
  };
}

describe("worker durable harness HTTP routes", () => {
  it("prepares a durable turn with a scoped model lease and releases it", async () => {
    const worker = await createWorker();
    const headers = {
      authorization: `Bearer ${workerSecret}`,
      "x-linksense-owner-id": ownerId,
      "x-linksense-ai-harness": "ai-sdk",
      "x-linksense-workspace": "workspace",
    };
    try {
      const prepared = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/durable/prepare`,
        headers,
        payload: startBody(),
      });
      expect(prepared.statusCode).toBe(200);
      expect(prepared.json()).toMatchObject({
        promptText: "durable prompt",
        promptInitialText: "initial durable prompt",
        readableAttachmentPaths: [],
        workspacePath: "workspace",
        workspaceDirectory: worker.paths.workspace,
        gatewayToken: "gateway-lease-token",
      });
      expect(prepared.json().mcpServerUrl).toContain(
        `/conversations/${conversationId}/internal/durable/mcp/${projectionTurnId}`,
      );
      expect(prepared.json().gatewayLeaseId).toMatch(/^[0-9a-f-]{36}$/u);
      expect(worker.prepareDurableTurn).toHaveBeenCalledOnce();
      expect(worker.issueLease).toHaveBeenCalledWith(expect.objectContaining({
        conversationId,
        ownerId,
        model: "test-model",
        revision: 3,
        protocolMode: "native_responses",
        toolPolicy: "harness-builtin",
        onHarnessUsage: expect.any(Function),
      }));

      const plan = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/durable/prepare`,
        headers,
        payload: startBody("plan"),
      });
      expect(plan.statusCode).toBe(200);
      expect(worker.issueLease).toHaveBeenLastCalledWith(expect.objectContaining({
        toolPolicy: "harness-plan",
      }));
      expect(worker.releaseLease).toHaveBeenCalled();

      const released = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/durable/release`,
        headers,
        payload: {
          projectionTurnId,
          gatewayLeaseId: plan.json().gatewayLeaseId,
        },
      });
      expect(released.statusCode).toBe(200);
      expect(released.json()).toEqual({ released: true });
      expect(worker.releaseDurableTurn).toHaveBeenCalledWith(conversationId, projectionTurnId);
    } finally {
      await worker.server.close();
    }
  });

  it("serves stateless core MCP requests for an active durable turn and rejects inactive turns", async () => {
    const worker = await createWorker();
    const headers = {
      authorization: `Bearer ${workerSecret}`,
      "x-linksense-owner-id": ownerId,
      "x-linksense-ai-harness": "ai-sdk",
      "x-linksense-workspace": "workspace",
    };
    try {
      worker.durableCoreToolEnvironment.mockReturnValue(null);
      const inactive = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/internal/durable/mcp/${projectionTurnId}`,
        headers: {
          ...headers,
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        payload: {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "test", version: "1.0.0" },
          },
        },
      });
      expect(inactive.statusCode).toBe(403);
      expect(inactive.json()).toEqual({ error_code: "DURABLE_HARNESS_TURN_INACTIVE" });

      const wrongMethod = await worker.server.inject({
        method: "GET",
        url: `/conversations/${conversationId}/internal/durable/mcp/${projectionTurnId}`,
        headers,
      });
      expect(wrongMethod.statusCode).toBe(405);

      worker.durableCoreToolEnvironment.mockReturnValue({
        LINKSENSE_CONVERSATION_ID: conversationId,
        LINKSENSE_COLLABORATION_MODE: "plan",
        LINKSENSE_CORE_TOOL_PROFILE: "harness",
        LINKSENSE_CORE_TOOL_WORKSPACE_PATH: "workspace",
        LINKSENSE_CONVERSATION_REFERENCES_ENDPOINT: "http://mcp/refs",
        LINKSENSE_CURRENT_USER_ENDPOINT: "http://mcp/user",
        LINKSENSE_CURRENT_USER_TOKEN: "t".repeat(32),
        LINKSENSE_KNOWLEDGE_SEARCH_ENDPOINT: "http://mcp/knowledge",
        LINKSENSE_KNOWLEDGE_SERVICE_TOKEN: "t".repeat(32),
        LINKSENSE_WEB_SEARCH_ENDPOINT: "http://mcp/web",
        LINKSENSE_WEB_SEARCH_TOKEN: "t".repeat(32),
      });
      const initialized = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/internal/durable/mcp/${projectionTurnId}`,
        headers: {
          ...headers,
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        payload: {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "test", version: "1.0.0" },
          },
        },
      });
      expect(initialized.statusCode).toBe(200);
      expect(initialized.json()).toMatchObject({
        jsonrpc: "2.0",
        id: 1,
        result: {
          serverInfo: { name: "linksense_core" },
        },
      });
    } finally {
      await worker.server.close();
    }
  });
});
