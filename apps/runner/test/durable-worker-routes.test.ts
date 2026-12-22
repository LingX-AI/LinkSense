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

      const conflicting = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/durable/prepare`,
        headers,
        payload: startBody("plan"),
      });
      expect(conflicting.statusCode).toBe(409);
      expect(conflicting.json()).toEqual({ error_code: "RUNNER_START_OPERATION_CONFLICT" });
      expect(worker.prepareDurableTurn).toHaveBeenCalledOnce();

      const released = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/durable/release`,
        headers,
        payload: {
          projectionTurnId,
          gatewayLeaseId: prepared.json().gatewayLeaseId,
        },
      });
      expect(released.statusCode).toBe(200);
      expect(released.json()).toEqual({ released: true });
      expect(worker.releaseDurableTurn).toHaveBeenCalledWith(conversationId, projectionTurnId);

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

      const planReleased = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/durable/release`,
        headers,
        payload: {
          projectionTurnId,
          gatewayLeaseId: plan.json().gatewayLeaseId,
        },
      });
      expect(planReleased.statusCode).toBe(200);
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
      await worker.server.listen({ host: "127.0.0.1", port: 0 });
      const address = worker.server.server.address();
      if (!address || typeof address === "string") throw new Error("worker server has no port");
      const base = `http://127.0.0.1:${address.port}`;
      const mcpUrl = `${base}/conversations/${conversationId}/internal/durable/mcp/${projectionTurnId}`;
      const initializeBody = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" },
        },
      });
      const rpcHeaders = {
        ...headers,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      };

      worker.durableCoreToolEnvironment.mockReturnValue(null);
      const inactive = await fetch(mcpUrl, { method: "POST", headers: rpcHeaders, body: initializeBody });
      expect(inactive.status).toBe(403);
      expect(await inactive.json()).toEqual({ error_code: "DURABLE_HARNESS_TURN_INACTIVE" });

      const wrongMethod = await fetch(mcpUrl, { method: "GET", headers });
      expect(wrongMethod.status).toBe(405);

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
      const initialized = await fetch(mcpUrl, {
        method: "POST",
        headers: rpcHeaders,
        body: initializeBody,
      });
      expect(initialized.status).toBe(200);
      expect(await initialized.json()).toMatchObject({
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

  it("fences stale durable prepares, releases, and core MCP requests by owner lease epoch", async () => {
    const worker = await createWorker();
    const baseHeaders = {
      authorization: `Bearer ${workerSecret}`,
      "x-linksense-owner-id": ownerId,
      "x-linksense-ai-harness": "ai-sdk",
      "x-linksense-workspace": "workspace",
    };
    const fence = (ownerInstanceId: string, ownerLeaseEpoch: number) => ({
      ...baseHeaders,
      "x-linksense-binding-owner": ownerInstanceId,
      "x-linksense-binding-epoch": String(ownerLeaseEpoch),
    });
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
    try {
      await worker.server.listen({ host: "127.0.0.1", port: 0 });
      const address = worker.server.server.address();
      if (!address || typeof address === "string") throw new Error("worker server has no port");
      const mcpUrl = `http://127.0.0.1:${address.port}/conversations/${conversationId}/internal/durable/mcp/${projectionTurnId}`;
      const initializeBody = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" },
        },
      });
      const mcpHeaders = (headers: Record<string, string>) => ({
        ...headers,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      });

      const first = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/durable/prepare`,
        headers: fence("controller-a", 1),
        payload: startBody(),
      });
      expect(first.statusCode).toBe(200);

      const stalePrepare = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/durable/prepare`,
        headers: fence("controller-old", 0),
        payload: startBody(),
      });
      expect(stalePrepare.statusCode).toBe(409);
      expect(stalePrepare.json()).toEqual({ error_code: "RUNNER_DURABLE_TURN_FENCED" });

      const unfencedPrepare = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/durable/prepare`,
        headers: baseHeaders,
        payload: startBody(),
      });
      expect(unfencedPrepare.statusCode).toBe(409);
      expect(unfencedPrepare.json()).toEqual({ error_code: "RUNNER_DURABLE_TURN_FENCED" });

      const replacement = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/durable/prepare`,
        headers: fence("controller-a", 1),
        payload: startBody(),
      });
      expect(replacement.statusCode).toBe(200);
      expect(replacement.json().gatewayLeaseId).not.toBe(first.json().gatewayLeaseId);

      const staleLeaseRelease = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/durable/release`,
        headers: fence("controller-a", 1),
        payload: { projectionTurnId, gatewayLeaseId: first.json().gatewayLeaseId },
      });
      expect(staleLeaseRelease.statusCode).toBe(200);
      expect(staleLeaseRelease.json()).toEqual({ released: false, fenced: true });
      expect(worker.releaseDurableTurn).not.toHaveBeenCalled();

      const currentMcp = await fetch(mcpUrl, {
        method: "POST",
        headers: mcpHeaders(fence("controller-a", 1)),
        body: initializeBody,
      });
      expect(currentMcp.status).toBe(200);
      const staleMcp = await fetch(mcpUrl, {
        method: "POST",
        headers: mcpHeaders(fence("controller-old", 0)),
        body: initializeBody,
      });
      expect(staleMcp.status).toBe(403);

      const takeover = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/durable/prepare`,
        headers: fence("controller-b", 2),
        payload: startBody(),
      });
      expect(takeover.statusCode).toBe(200);
      expect(worker.releaseLease).toHaveBeenCalled();
      const oldOwnerMcp = await fetch(mcpUrl, {
        method: "POST",
        headers: mcpHeaders(fence("controller-a", 1)),
        body: initializeBody,
      });
      expect(oldOwnerMcp.status).toBe(403);
      const oldOwnerRelease = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/durable/release`,
        headers: fence("controller-a", 1),
        payload: { projectionTurnId, gatewayLeaseId: replacement.json().gatewayLeaseId },
      });
      expect(oldOwnerRelease.statusCode).toBe(409);
      expect(oldOwnerRelease.json()).toEqual({ error_code: "RUNNER_DURABLE_TURN_FENCED" });

      const newOwnerMcp = await fetch(mcpUrl, {
        method: "POST",
        headers: mcpHeaders(fence("controller-b", 2)),
        body: initializeBody,
      });
      expect(newOwnerMcp.status).toBe(200);
      const released = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/durable/release`,
        headers: fence("controller-b", 2),
        payload: { projectionTurnId, gatewayLeaseId: takeover.json().gatewayLeaseId },
      });
      expect(released.statusCode).toBe(200);
      expect(released.json()).toEqual({ released: true });
      expect(worker.releaseDurableTurn).toHaveBeenCalledWith(conversationId, projectionTurnId);
    } finally {
      await worker.server.close();
    }
  });
});
