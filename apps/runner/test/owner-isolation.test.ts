import { lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { parseRunnerConfig } from "../src/config.js";
import type { HarnessRuntime } from "../src/harness/runtime.js";
import { ConversationOwnerRegistry } from "../src/owner-binding.js";
import { AutomationRequestError } from "../src/automation-error.js";
import {
  ConversationRuntimeActiveError,
  type AppServerProcessPool,
} from "../src/process-pool.js";
import { buildRunnerServer } from "../src/server.js";
import { WorkspaceManager } from "../src/workspace/workspace-manager.js";

const roots: string[] = [];
const ownerId = "01900000-0000-7000-8000-000000000002";
const otherOwnerId = "01900000-0000-7000-8000-000000000003";
const workerSecret = "worker-555555555555555555555555555555";

function createWorkerConfig(root: string) {
  return parseRunnerConfig({
    LINKSENSE_RUNNER_MODE: "worker",
    LINKSENSE_WORKER_OWNER_ID: ownerId,
    LINKSENSE_USER_DATA_ROOT: path.join(root, "home"),
    LINKSENSE_RUNNER_SHARED_SECRET: workerSecret,
    LINKSENSE_API_INTERNAL_URL: "http://controller:4010",
  });
}

function createWorkspaceManager(
  config: ReturnType<typeof createWorkerConfig>,
  root: string,
) {
  return new WorkspaceManager(config.LINKSENSE_USER_DATA_ROOT, undefined, {
    fixedOwnerId: ownerId,
    fixedHomeRoot: config.LINKSENSE_USER_DATA_ROOT,
    fixedControlRoot: path.join(root, "control"),
  });
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("runtime cleanup isolation", () => {
  it.each(["DELETE", "POST"] as const)("protects an active target task during %s cleanup or update without touching its workspace", async method => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-active-cleanup-"));
    roots.push(root);
    const config = createWorkerConfig(root);
    const workspaceManager = createWorkspaceManager(config, root);
    const conversationId = "01900000-0000-7000-8000-000000000001";
    workspaceManager.bindOwner(conversationId, ownerId);
    const runtime = await workspaceManager.ensureConversation(
      conversationId,
    );
    const pool = {
      closeConversation: vi.fn(async () => {
        throw new ConversationRuntimeActiveError();
      }),
    } as unknown as AppServerProcessPool;
    const server = buildRunnerServer(config, pool, workspaceManager);

    const response = await server.inject({
      method,
      url: `/conversations/${conversationId}/runtime${method === "POST" ? "/close" : ""}`,
      headers: {
        authorization: `Bearer ${config.LINKSENSE_RUNNER_SHARED_SECRET}`,
        "x-linksense-owner-id": ownerId,
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      error_code: "CLEANUP_RUNTIME_ACTIVE",
      cleanup_stage: "stop_runtime",
    });
    expect((await lstat(runtime.workspace)).isDirectory()).toBe(true);
    expect((await lstat(runtime.taskControl)).isDirectory()).toBe(true);
    await server.close();
  });
});

describe("worker owner isolation", () => {
  it("authenticates public result reads and confines them to the public application worker", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-public-scope-")); roots.push(root);
    const config = { ...createWorkerConfig(root), LINKSENSE_SERVICE_SESSION_ID: ownerId, LINKSENSE_WORKER_PROVIDER: "local-process" as const };
    const pool = {} as unknown as AppServerProcessPool;
    const app = buildRunnerServer(config, pool, createWorkspaceManager(config, root));
    const url = `/public-knowledge/conversations/${otherOwnerId}/operations/${ownerId}`;
    try {
      expect((await app.inject({ url })).statusCode).toBe(401);
      expect((await app.inject({ url, headers: { authorization: "Bearer forged" } })).statusCode).toBe(401);
      const auth = { authorization: `Bearer ${workerSecret}` };
      expect((await app.inject({ url, headers: auth })).statusCode).toBe(403);
      expect((await app.inject({ url, headers: { ...auth, "x-linksense-owner-id": otherOwnerId } })).statusCode).toBe(403);
      const response = await app.inject({ url, headers: { ...auth, "x-linksense-owner-id": ownerId } });
      expect(response.statusCode).toBe(200); expect(response.json()).toEqual({ result: null });
      await expect(lstat(config.LINKSENSE_USER_DATA_ROOT)).rejects.toMatchObject({ code: "ENOENT" });
    } finally { await app.close(); }
    const personal = buildRunnerServer({ ...config, LINKSENSE_SERVICE_SESSION_ID: undefined }, pool, createWorkspaceManager(config, root));
    try { expect((await personal.inject({ url, headers: { authorization: `Bearer ${workerSecret}`, "x-linksense-owner-id": ownerId } })).statusCode).toBe(403); }
    finally { await personal.close(); }
  });
  it("protects automation MCP calls with a task token and validates their inputs", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-automation-route-"));
    roots.push(root);
    const config = createWorkerConfig(root);
    const workspaceManager = createWorkspaceManager(config, root);
    const manageAutomation = vi.fn(async () => ({ operation: "list", items: [] }));
    const pool = { manageAutomation } as unknown as AppServerProcessPool;
    const app = buildRunnerServer(config, pool, workspaceManager);
    const url = `/mcp-automations/${ownerId}/execute`;
    expect((await app.inject({ method: "POST", url, payload: { operation: "list" } })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url, headers: { authorization: "Bearer task-token" }, payload: { operation: "list", owner_id: otherOwnerId } })).statusCode).toBe(400);
    expect(manageAutomation).not.toHaveBeenCalled();
    expect((await app.inject({ method: "POST", url, headers: { authorization: "Bearer task-token" }, payload: { operation: "list" } })).statusCode).toBe(200);
    expect(manageAutomation).toHaveBeenCalledWith(ownerId, "task-token", { operation: "list" });
    manageAutomation.mockRejectedValueOnce(new AutomationRequestError("FORBIDDEN", false, 403));
    const rejected = await app.inject({ method: "POST", url, headers: { authorization: "Bearer other-task-token" }, payload: { operation: "list" } });
    expect(rejected.statusCode).toBe(403);
    expect(rejected.json()).toEqual({ code: "FORBIDDEN", retryable: false });
    await app.close();
  });

  it("persists personalization and delegates memory state changes to the native process pool", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "linksense-personalization-route-"),
    );
    roots.push(root);
    const config = createWorkerConfig(root);
    const workspaceManager = createWorkspaceManager(config, root);
    const refreshOwnerPersonalization = vi.fn(async () => undefined);
    const resetOwnerMemories = vi.fn(async () => undefined);
    const pool = {
      refreshOwnerPersonalization,
      resetOwnerMemories,
    } as unknown as AppServerProcessPool;
    const ensureUserRuntime = vi.fn(async () => undefined);
    const server = buildRunnerServer(
      config,
      pool,
      workspaceManager,
      undefined,
      ensureUserRuntime,
    );
    const headers = {
      authorization: `Bearer ${config.LINKSENSE_RUNNER_SHARED_SECRET}`,
      "x-linksense-owner-id": ownerId,
    };

    const defaults = await server.inject({
      method: "GET",
      url: "/personalization",
      headers,
    });
    const updated = await server.inject({
      method: "PATCH",
      url: "/personalization",
      headers,
      payload: {
        custom_instructions: "请优先运行相关单元测试。",
        memories_enabled: false,
        show_reasoning: false,
        task_auto_naming: "every_message",
      },
    });
    const reset = await server.inject({
      method: "POST",
      url: "/personalization/memories/reset",
      headers,
      payload: {},
    });

    expect(defaults.statusCode).toBe(200);
    expect(defaults.json()).toEqual({
      custom_instructions: "",
      memories_enabled: false,
      show_reasoning: true,
      task_auto_naming: "first_message",
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toEqual({
      custom_instructions: "请优先运行相关单元测试。",
      memories_enabled: false,
      show_reasoning: false,
      task_auto_naming: "every_message",
    });
    expect(reset.statusCode).toBe(200);
    expect(reset.json()).toEqual({ reset: true });
    expect(refreshOwnerPersonalization).toHaveBeenCalledWith(ownerId);
    expect(resetOwnerMemories).toHaveBeenCalledWith(ownerId);
    expect(ensureUserRuntime).toHaveBeenCalledTimes(3);
    refreshOwnerPersonalization.mockClear();
    const namingOnly = await server.inject({
      method: "PATCH",
      url: "/personalization",
      headers,
      payload: { task_auto_naming: "first_message" },
    });
    expect(namingOnly.statusCode).toBe(200);
    expect(namingOnly.json()).toEqual({
      custom_instructions: "请优先运行相关单元测试。",
      memories_enabled: false,
      show_reasoning: false,
      task_auto_naming: "first_message",
    });
    expect(refreshOwnerPersonalization).not.toHaveBeenCalled();
    const reasoningOnly = await server.inject({
      method: "PATCH", url: "/personalization", headers,
      payload: { show_reasoning: true },
    });
    expect(reasoningOnly.statusCode).toBe(200);
    expect(reasoningOnly.json()).toMatchObject({ show_reasoning: true, task_auto_naming: "first_message" });
    expect(refreshOwnerPersonalization).not.toHaveBeenCalled();
    const reasoningRead = await server.inject({ method: "GET", url: "/personalization", headers });
    expect(reasoningRead.json().show_reasoning).toBe(true);
    const invalid = await server.inject({
      method: "PATCH",
      url: "/personalization",
      headers,
      payload: { task_auto_naming: "invalid" },
    });
    expect(invalid.statusCode).toBe(400);
    await server.close();
  });

  it("removes the legacy native interrupt route without forwarding it", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "linksense-interrupt-route-"),
    );
    roots.push(root);
    const config = createWorkerConfig(root);
    const workspaceManager = createWorkspaceManager(config, root);
    const interrupt = vi.fn();
    const pool = { interrupt } as unknown as AppServerProcessPool;
    const server = buildRunnerServer(config, pool, workspaceManager);
    const conversationId = "01900000-0000-7000-8000-000000000001";
    try {
      const response = await server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/interrupt`,
        headers: {
          authorization: `Bearer ${config.LINKSENSE_RUNNER_SHARED_SECRET}`,
          "x-linksense-owner-id": ownerId,
        },
        payload: { turnId: "turn-native-1" },
      });
      expect(response.statusCode).toBe(404);
      expect(interrupt).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });

  it("validates and owner-scopes startup interruption and redacts failures", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-start-interrupt-route-"));
    roots.push(root);
    const config = createWorkerConfig(root);
    const workspaceManager = createWorkspaceManager(config, root);
    const interruptStartOperation = vi.fn()
      .mockResolvedValueOnce("requested")
      .mockResolvedValueOnce("not_active")
      .mockRejectedValueOnce(new Error("private native failure"));
    const pool = {} as unknown as AppServerProcessPool;
    const codexRuntime = {
      interruptStartOperation,
    } as unknown as HarnessRuntime;
    const server = buildRunnerServer(
      config,
      pool,
      workspaceManager,
      undefined,
      undefined,
      undefined,
      undefined,
      { codex: codexRuntime },
    );
    const conversationId = "01900000-0000-7000-8000-000000000001";
    const projectionTurnId = "01900000-0000-7000-8000-000000000010";
    const expectedRuntimeGeneration = "01900000-0000-7000-8000-000000000011";
    const request = {
      method: "POST" as const,
      url: `/conversations/${conversationId}/turns/start/${projectionTurnId}/interrupt`,
      headers: {
        authorization: `Bearer ${config.LINKSENSE_RUNNER_SHARED_SECRET}`,
        "x-linksense-owner-id": ownerId,
      },
      payload: { ownerId, expectedRuntimeGeneration },
    };
    const unauthorized = await server.inject({ ...request, headers: {} });
    expect(unauthorized.statusCode).toBe(401);
    const forbidden = await server.inject({ ...request, payload: { ...request.payload, ownerId: otherOwnerId } });
    expect(forbidden.statusCode).toBe(403);
    const invalid = await server.inject({ ...request, payload: { ownerId, expectedRuntimeGeneration: "invalid" } });
    expect(invalid.statusCode).toBe(400);
    expect(interruptStartOperation).not.toHaveBeenCalled();
    const accepted = await server.inject(request);
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toEqual({ code: "TURN_INTERRUPT_REQUESTED" });
    expect(interruptStartOperation).toHaveBeenCalledWith({ conversationId, projectionTurnId, ownerId, expectedRuntimeGeneration });
    const inactive = await server.inject(request);
    expect(inactive.json()).toEqual({ code: "TURN_INTERRUPT_NOT_ACTIVE" });
    const failed = await server.inject(request);
    expect(failed.statusCode).toBe(409);
    expect(failed.json()).toEqual({ error_code: "TURN_INTERRUPT_REQUEST_FAILED" });
    expect(failed.body).not.toContain("private native failure");
    await server.close();
  });

  it("rejects a malformed user-input response without invoking the process pool", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "linksense-user-input-route-"),
    );
    roots.push(root);
    const config = createWorkerConfig(root);
    const workspaceManager = createWorkspaceManager(config, root);
    const respondUserInputRequest = vi.fn(async () => ({ accepted: true }));
    const pool = { respondUserInputRequest } as unknown as AppServerProcessPool;
    const server = buildRunnerServer(config, pool, workspaceManager);
    const conversationId = "01900000-0000-7000-8000-000000000001";
    try {
      const response = await server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/user-input/respond`,
        headers: {
          authorization: `Bearer ${config.LINKSENSE_RUNNER_SHARED_SECRET}`,
          "x-linksense-owner-id": ownerId,
        },
        payload: { ownerId, requestId: 17 },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error_code: "VALIDATION_ERROR" });
      expect(respondUserInputRequest).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });

  it("rejects missing and cross-owner headers before touching a fixed-owner runtime", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-owner-worker-"));
    roots.push(root);
    const config = createWorkerConfig(root);
    const workspaceManager = createWorkspaceManager(config, root);
    const closeConversation = vi.fn(async () => undefined);
    const pool = {
      closeConversation,
    } as unknown as AppServerProcessPool;
    const server = buildRunnerServer(config, pool, workspaceManager);
    const url = "/conversations/01900000-0000-7000-8000-000000000001/runtime";
    const authorization = `Bearer ${config.LINKSENSE_RUNNER_SHARED_SECRET}`;

    for (const method of ["GET", "PUT", "DELETE"] as const) {
      expect(
        (await server.inject({ method, url, headers: { authorization } }))
          .statusCode,
      ).toBe(403);
      expect(
        (
          await server.inject({
            method,
            url,
            headers: {
              authorization,
              "x-linksense-owner-id": otherOwnerId,
            },
          })
        ).statusCode,
      ).toBe(403);
    }
    expect(closeConversation).not.toHaveBeenCalled();
    await expect(
      lstat(
        path.join(
          config.LINKSENSE_USER_DATA_ROOT,
          "workspaces",
          "01900000-0000-7000-8000-000000000001",
        ),
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await server.close();
  });

  it("prepares durable task storage without initializing execution tools and preserves owner checks", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "linksense-runtime-prepare-"),
    );
    roots.push(root);
    const config = createWorkerConfig(root);
    const workspaceManager = createWorkspaceManager(config, root);
    const ensureUserRuntime = vi.fn(async () => { throw new Error("execution tools must not block storage preparation"); });
    const closeConversation = vi.fn(async () => undefined);
    const codexRuntime = {
      getStartOperation: vi.fn(async () => null),
      withIdleConversation: async (
        _conversationId: string,
        action: () => Promise<void>,
      ) => await action(),
    } as unknown as HarnessRuntime;
    const pool = {
      closeConversation,
    } as unknown as AppServerProcessPool;
    const server = buildRunnerServer(
      config,
      pool,
      workspaceManager,
      new ConversationOwnerRegistry(ownerId),
      ensureUserRuntime,
      undefined,
      undefined,
      { codex: codexRuntime },
    );
    const conversationId = "01900000-0000-7000-8000-000000000001";
    const headers = {
      authorization: `Bearer ${config.LINKSENSE_RUNNER_SHARED_SECRET}`,
      "x-linksense-owner-id": ownerId,
    };

    const inspectMissing = await server.inject({
      method: "GET",
      url: `/conversations/${conversationId}/runtime`,
      headers,
    });
    expect(inspectMissing.statusCode).toBe(404);
    expect(inspectMissing.json()).toEqual({
      error_code: "RUNNER_RUNTIME_NOT_FOUND",
    });
    await expect(
      lstat(path.join(config.LINKSENSE_USER_DATA_ROOT, ".codex")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(ensureUserRuntime).not.toHaveBeenCalled();

    const get = await server.inject({
      method: "GET",
      url: `/conversations/${conversationId}/turns/start/01900000-0000-7000-8000-000000000004`,
      headers,
    });
    expect(get.statusCode).toBe(404);
    expect(ensureUserRuntime).not.toHaveBeenCalled();

    const prepare = await server.inject({
      method: "PUT",
      url: `/conversations/${conversationId}/runtime`,
      headers,
    });
    expect(prepare.statusCode).toBe(200);
    expect(prepare.json()).toEqual({
      agentsTemplateVersion: config.LINKSENSE_AGENTS_TEMPLATE_VERSION,
      runtimeGeneration: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
      ),
    });
    expect(ensureUserRuntime).not.toHaveBeenCalled();

    const inspect = await server.inject({
      method: "GET",
      url: `/conversations/${conversationId}/runtime`,
      headers,
    });
    expect(inspect.statusCode).toBe(200);
    expect(inspect.json()).toEqual(prepare.json());
    expect(ensureUserRuntime).not.toHaveBeenCalled();
    const closeProcess = await server.inject({
      method: "POST",
      url: `/conversations/${conversationId}/runtime/close`,
      headers,
      payload: {},
    });
    expect(closeProcess.statusCode).toBe(200);
    expect(closeProcess.json()).toEqual({ success: true });
    expect(closeConversation).toHaveBeenCalledWith(conversationId);
    const inspectAfterClose = await server.inject({
      method: "GET",
      url: `/conversations/${conversationId}/runtime`,
      headers,
    });
    expect(inspectAfterClose.statusCode).toBe(200);
    expect(inspectAfterClose.json()).toEqual(prepare.json());
    const crossOwnerInspect = await server.inject({
      method: "GET",
      url: `/conversations/${conversationId}/runtime`,
      headers: {
        authorization: `Bearer ${config.LINKSENSE_RUNNER_SHARED_SECRET}`,
        "x-linksense-owner-id": otherOwnerId,
      },
    });
    expect(crossOwnerInspect.statusCode).toBe(403);

    await server.close();
    const restartedWorkspaceManager = createWorkspaceManager(config, root);
    const restartedServer = buildRunnerServer(
      config,
      pool,
      restartedWorkspaceManager,
      new ConversationOwnerRegistry(ownerId),
      ensureUserRuntime,
      undefined,
      undefined,
      { codex: codexRuntime },
    );
    const inspectAfterRestart = await restartedServer.inject({
      method: "GET",
      url: `/conversations/${conversationId}/runtime`,
      headers,
    });
    expect(inspectAfterRestart.statusCode).toBe(200);
    expect(inspectAfterRestart.json()).toEqual(prepare.json());
    expect(ensureUserRuntime).not.toHaveBeenCalled();

    const remove = await restartedServer.inject({
      method: "DELETE",
      url: `/conversations/${conversationId}/runtime`,
      headers,
    });
    expect(remove.statusCode).toBe(200);
    expect(ensureUserRuntime).not.toHaveBeenCalled();
    const inspectRemoved = await restartedServer.inject({
      method: "GET",
      url: `/conversations/${conversationId}/runtime`,
      headers,
    });
    expect(inspectRemoved.statusCode).toBe(404);
    expect(inspectRemoved.json()).toEqual({
      error_code: "RUNNER_RUNTIME_NOT_FOUND",
    });
    await restartedServer.close();
  });

  it("returns the stable not-found contract for an invalid protected generation", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "linksense-runtime-invalid-"),
    );
    roots.push(root);
    const config = createWorkerConfig(root);
    const workspaceManager = createWorkspaceManager(config, root);
    const pool = {
      closeConversation: vi.fn(async () => undefined),
      prepareRuntime: vi.fn((conversationId: string) =>
        workspaceManager.ensureConversation(
          conversationId,
        ),
      ),
    } as unknown as AppServerProcessPool;
    const server = buildRunnerServer(config, pool, workspaceManager);
    const conversationId = "01900000-0000-7000-8000-000000000001";
    const url = `/conversations/${conversationId}/runtime`;
    const headers = {
      authorization: `Bearer ${config.LINKSENSE_RUNNER_SHARED_SECRET}`,
      "x-linksense-owner-id": ownerId,
    };

    expect(
      (await server.inject({ method: "PUT", url, headers })).statusCode,
    ).toBe(200);
    await writeFile(
      path.join(
        workspaceManager.pathsFor(conversationId).taskControl,
        "runtime-generation",
      ),
      "invalid\n",
    );
    const inspect = await server.inject({ method: "GET", url, headers });
    expect(inspect.statusCode).toBe(404);
    expect(inspect.json()).toEqual({
      error_code: "RUNNER_RUNTIME_NOT_FOUND",
    });
    await server.close();
  });

  it("removes native subagent read routes without invoking the process pool", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-subagent-read-"));
    roots.push(root);
    const config = createWorkerConfig(root);
    const workspaceManager = createWorkspaceManager(config, root);
    const readSubAgentDetail = vi.fn();
    const readSubAgentSummaries = vi.fn();
    const pool = {
      readSubAgentDetail,
      readSubAgentSummaries,
    } as unknown as AppServerProcessPool;
    const server = buildRunnerServer(config, pool, workspaceManager);
    const conversationId = "01900000-0000-7000-8000-000000000001";
    try {
      for (const route of ["subagents/read", "subagents/summaries"]) {
        const response = await server.inject({
          method: "POST",
          url: `/conversations/${conversationId}/${route}`,
          headers: {
            authorization: `Bearer ${config.LINKSENSE_RUNNER_SHARED_SECRET}`,
            "x-linksense-owner-id": ownerId,
          },
          payload: { ownerId },
        });
        expect(response.statusCode).toBe(404);
      }
      expect(readSubAgentDetail).not.toHaveBeenCalled();
      expect(readSubAgentSummaries).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });
});
