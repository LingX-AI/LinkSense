import { defaultProtectionPolicy } from "@linksense/shared";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { coreToolEndpoints, coreToolEnvironment, issueCoreToolTokens } from "../src/core-tool-authorization.js";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { HarnessWorkerSandbox } from "../src/controller/harness-sandbox-channel.js";
import { parseRunnerConfig } from "../src/config.js";
import { durableTurnRequestFingerprint } from "../src/harness/durable-request-fingerprint.js";
import type { HarnessRuntime } from "../src/harness/runtime.js";
import type { ModelGatewayLease, ModelGatewayLeaseInput } from "../src/model-gateway/model-gateway.js";
import type { AppServerProcessPool } from "../src/process-pool.js";
import { buildRunnerServer, startTurnBodySchema } from "../src/server.js";
import { WorkspaceManager } from "../src/workspace/workspace-manager.js";
import { deferred } from "./deferred.js";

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

function recoveryBody(original: ReturnType<typeof startBody>) {
  return {
    ownerId: original.ownerId,
    harness: original.harness,
    projectionTurnId: original.projectionTurnId,
    expectedRuntimeGeneration: original.expectedRuntimeGeneration,
    collaborationMode: original.collaborationMode,
    operationFingerprint: durableTurnRequestFingerprint(startTurnBodySchema.parse(original)),
    readableAttachmentPaths: [],
    appServerProcessLimit: original.appServerProcessLimit,
    model: original.model,
    reasoningEffort: original.reasoningEffort,
    modelProvider: original.modelProvider,
  };
}

async function createWorker(expectedConversationIds = [conversationId]) {
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const generateImage = vi.fn(async () => ({
    success: true, provider: "openai", model: "gpt-image-2", image_count: 1,
    unit_price: "0.25", total_cost: "0.25", currency: "USD",
    transparency: { requested: false, strategy: "none", chroma_key: null },
    images: [{ data_base64: image.toString("base64"), mime_type: "image/png", display_name: "Edited.png", has_transparency: false }],
  }));
  const registerArtifact = vi.fn(async (_conversation: string, _token: string, file: { displayName: string }) => ({
    success: true, file_id: randomUUID(), artifact_id: randomUUID(),
    display_name: file.displayName, download_card_event_id: randomUUID(),
  }));
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "linksense-durable-worker-routes-")));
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
    expect(expectedConversationIds).toContain(input.conversationId);
    expect(input.ownerId).toBe(ownerId);
    expect(input.model).toBe("test-model");
    expect(input.revision).toBe(3);
    return { ...lease, token: randomUUID() };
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
  const recoverDurableTurn = vi.fn(async () => ({
    workspacePath: "workspace",
    workspaceDirectory: paths.workspace,
  }));
  const releaseDurableTurn = vi.fn(async () => true);
  const durableCoreToolEnvironment = vi.fn<() => Record<string, string> | null>(() => ({
    LINKSENSE_CONVERSATION_ID: conversationId,
    LINKSENSE_COLLABORATION_MODE: "default",
    LINKSENSE_CORE_TOOL_PROFILE: "harness",
    LINKSENSE_CORE_TOOL_WORKSPACE_PATH: "workspace",
  }));
  const executeCapability = vi.fn(async () => ({ content: [{ type: "text", text: "reports" }] }));
  const runtime = {
    executeCapability,
    beginStartOperation: async () => ({
      status: "starting", conversationId, projectionTurnId,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }),
    size: 1,
    prepareDurableTurn,
    recoverDurableTurn,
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
    { generateImage, registerArtifact, closeConversation: vi.fn(async () => undefined) } as unknown as AppServerProcessPool,
    workspaceManager,
    undefined,
    undefined,
    undefined,
    { publishBatch },
    { "ai-sdk": runtime, codex: runtime, pi: runtime, claude: runtime },
    modelGateway,
  );
  return {
    server,
    registerArtifact, generateImage, image, executeCapability,
    paths,
    issueLease,
    releaseLease,
    publishBatch,
    prepareDurableTurn,
    recoverDurableTurn,
    releaseDurableTurn,
    durableCoreToolEnvironment,
  };
}

describe("worker durable harness HTTP routes", () => {
  it("preserves the fingerprint when JSONB reorders plugin credential keys but rejects remapping", () => {
    const plugin = { id: randomUUID(), name: "reports", type: "plugin", revision: new Date().toISOString() };
    const a = "LINKSENSE_CREDENTIAL_" + "A".repeat(32);
    const b = "LINKSENSE_CREDENTIAL_" + "B".repeat(32);
    const fingerprint = (credentialEnvironment: Record<string, string>) => durableTurnRequestFingerprint(
      startTurnBodySchema.parse({
        ...startBody(), capabilityCatalog: true, mcpGeneration: "b".repeat(64),
        capabilities: [{ ...plugin, credentialEnvironment }], environment: { [a]: "first", [b]: "second" },
      }),
    );
    const original = fingerprint({ ACCESS_KEY: a, TOKEN: b });
    expect(fingerprint({ TOKEN: b, ACCESS_KEY: a })).toBe(original);
    expect(fingerprint({ TOKEN: a, ACCESS_KEY: b })).not.toBe(original);
  });

  it.each(["start", "durable/prepare", "durable/recover"])(
    "accepts an existing catalog larger than 1 MiB on %s", async route => {
      const worker = await createWorker();
      // Individual credentials were accepted separately, then combined at dispatch.
      const mcpServers = Array.from({ length: 17 }, (_, index) => {
        const id = randomUUID();
        const source = "LINKSENSE_MCP_CREDENTIAL_" + id.replaceAll("-", "").toUpperCase();
        return {
          id, serverKey: "user_" + id.replaceAll("-", ""), name: "Reports " + index, revision: "1",
          transport: "streamable_http", url: "https://fixture.invalid/mcp", startupTimeoutSeconds: 60,
          toolTimeoutSeconds: 600, credential: { type: "bearer", source },
        };
      });
      const body = startBody();
      const payload = {
        ...(route === "durable/recover" ? { ...recoveryBody(body), priorityCapabilityIds: [] } : body),
        capabilityCatalog: true, capabilityGeneration, mcpGeneration: "b".repeat(64), mcpServers,
        environment: Object.fromEntries(mcpServers.map(({ credential }) => [credential.source, "x".repeat(64 * 1024)])),
      };
      try {
        const response = await worker.server.inject({
          method: "POST", url: `/conversations/${conversationId}/turns/${route}`,
          headers: {
            authorization: "Bearer " + workerSecret,
            "x-linksense-owner-id": ownerId, "x-linksense-ai-harness": "ai-sdk",
            "x-linksense-workspace": "workspace", "x-linksense-binding-owner": "controller-a",
            "x-linksense-binding-epoch": "1",
          }, payload,
        });
        expect(response.statusCode).toBe(route === "start" ? 202 : 200);
        expect(response.body).not.toContain("x".repeat(100));
      } finally {
        await worker.server.close();
      }
    },
  );

  it("passes authorized extensions to prepare and fences a changed recovery catalog", async () => {
    const worker = await createWorker();
    const post = (operation: string, payload: object) => worker.server.inject({
      method: "POST", url: "/conversations/" + conversationId + "/turns/durable/" + operation,
      headers: {
        authorization: "Bearer " + workerSecret,
        "x-linksense-owner-id": ownerId, "x-linksense-ai-harness": "ai-sdk",
        "x-linksense-workspace": "workspace", "x-linksense-binding-owner": "controller-a",
        "x-linksense-binding-epoch": "1",
      }, payload,
    });
    const plugin = { id: randomUUID(), name: "reports", type: "plugin", revision: new Date().toISOString() };
    const original = startBody();
    const resources = {
      capabilityCatalog: true, capabilityGeneration, capabilities: [plugin],
      mcpGeneration: "b".repeat(64), mcpServers: [], environment: {},
    };
    const body = { ...original, ...resources, context: { ...original.context, priorityPlugins: [{ id: plugin.id, name: plugin.name }] } };
    try {
      expect((await post("prepare", { ...body, collaborationMode: "plan" })).statusCode).toBe(400);
      expect((await post("prepare", { ...body, applicationScoped: true })).statusCode).toBe(403);
      expect((await post("prepare", body)).statusCode).toBe(200);
      const token = "t".repeat(43);
      const list = { name: "list_capabilities", input: {} };
      const invoke = (harness: string, auth: string, payload: object) => worker.server.inject({
        method: "POST", url: "/mcp-current-user/" + conversationId + "/capabilities/" + harness,
        headers: { authorization: "Bearer " + auth }, payload,
      });
      expect((await invoke("ai-sdk", workerSecret, list)).statusCode).toBe(403);
      expect((await invoke("pi", token, list)).statusCode).toBe(403);
      expect((await invoke("ai-sdk", token, { ...list, input: { url: "https://fixture.invalid" } })).statusCode).toBe(403);
      expect(worker.executeCapability).not.toHaveBeenCalled();
      expect((await invoke("ai-sdk", token, list)).json()).toEqual({ content: [{ type: "text", text: "reports" }] });
      expect(worker.executeCapability).toHaveBeenCalledWith(conversationId, token, list, expect.any(AbortSignal), 1);
      expect(worker.prepareDurableTurn).toHaveBeenCalledWith(expect.objectContaining({
        capabilityRuntime: expect.objectContaining({ capabilities: [plugin], priorityCapabilityIds: [plugin.id] }),
      }), "workspace");
      const recovered = {
        ...recoveryBody(original), ...resources, priorityCapabilityIds: [plugin.id],
        operationFingerprint: durableTurnRequestFingerprint(startTurnBodySchema.parse(body)),
      };
      expect((await post("recover", { ...recovered, capabilities: [] })).statusCode).toBe(409);
      expect((await post("recover", recovered)).statusCode).toBe(200);
      expect(worker.recoverDurableTurn).toHaveBeenCalledWith(expect.objectContaining({
        capabilityRuntime: expect.objectContaining({ capabilities: [plugin], priorityCapabilityIds: [plugin.id] }),
      }), "workspace");
    } finally {
      await worker.server.close();
    }
  });

  it("limits authenticated prepares and recoveries independently per conversation without blocking release", async () => {
    const otherConversationId = randomUUID();
    const worker = await createWorker([conversationId, otherConversationId]);
    const headers = {
      authorization: "Bearer " + workerSecret,
      "x-linksense-owner-id": ownerId,
      "x-linksense-ai-harness": "ai-sdk",
      "x-linksense-workspace": "workspace",
      "x-linksense-binding-owner": "controller-a",
      "x-linksense-binding-epoch": "1",
    };
    const original = startBody();
    const post = (operation: string, payload: object, id = conversationId, requestHeaders = headers) =>
      worker.server.inject({
        method: "POST",
        url: `/conversations/${id}/turns/durable/${operation}`,
        headers: requestHeaders,
        payload,
      });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const operation of ["prepare", "recover"] as const) {
        const payload = operation === "prepare" ? original : recoveryBody(original);
        expect((await post(operation, payload, conversationId, { ...headers, authorization: "" })).statusCode).toBe(401);
        expect((await post(operation, { ...payload, ownerId: randomUUID() })).statusCode).toBe(403);
        for (let i = 0; i < 59; i++) {
          expect((await post(operation, payload)).statusCode).toBe(200);
        }
        const last = await post(operation, payload);
        expect(last.statusCode).toBe(200);
        const blocked = await post(operation + "?retry=1", payload);
        expect(blocked.statusCode).toBe(429);
        expect(blocked.json()).toMatchObject({ error_code: "RUNNER_DURABLE_TURN_RATE_LIMITED" });
        expect(blocked.headers["retry-after"]).toBe("60");
        expect(operation === "prepare" ? worker.prepareDurableTurn : worker.recoverDurableTurn).toHaveBeenCalledTimes(60);
        const released = await post("release", { projectionTurnId, gatewayLeaseId: last.json().gatewayLeaseId });
        expect(released.json()).toEqual({ released: true });
        expect(released.headers["x-ratelimit-limit"]).toBeUndefined();
        expect((await post(operation, payload, otherConversationId)).statusCode).toBe(200);
      }
      vi.advanceTimersByTime(60_000);
      expect((await post("prepare", original)).statusCode).toBe(200);
    } finally {
      vi.useRealTimers();
      await worker.server.close();
    }
  });

  it("admits only the HTTP-prepared Controller lease and closes the channel on takeover and release", async () => {
    const worker = await createWorker();
    const endpoint = await worker.server.listen({ host: "127.0.0.1", port: 0 });
    const original = { ...startBody(), expectedRuntimeGeneration: worker.paths.runtimeGeneration };
    const headers = (epoch: number) => ({
      authorization: "Bearer " + workerSecret,
      "x-linksense-owner-id": ownerId,
      "x-linksense-ai-harness": "ai-sdk",
      "x-linksense-workspace": "workspace",
      "x-linksense-binding-owner": "controller-" + epoch,
      "x-linksense-binding-epoch": String(epoch),
    });
    const post = (operation: string, epoch: number, payload: object) => worker.server.inject({
      method: "POST",
      url: "/conversations/" + conversationId + "/turns/durable/" + operation,
      headers: headers(epoch),
      payload,
    });
    const connect = (epoch: number) => HarnessWorkerSandbox.connect(endpoint, {
      ...headers(epoch),
      "x-linksense-conversation-id": conversationId,
      "x-linksense-projection-turn-id": projectionTurnId,
      "x-linksense-runtime-generation": worker.paths.runtimeGeneration,
      "x-linksense-binding-revision": "3",
      "x-linksense-binding-expires-at": String(Date.now() + 60_000),
    }, { sessionId: randomUUID() });
    try {
      await expect(connect(1)).rejects.toThrow(/403/u);
      const prepared = await post("prepare", 1, original);
      expect(prepared.statusCode).toBe(200);
      const first = await connect(1);
      await expect(connect(2)).rejects.toThrow(/403/u);
      const entered = deferred<void>();
      const resume = deferred<void>();
      worker.recoverDurableTurn.mockImplementationOnce(async () => {
        entered.resolve();
        await resume.promise;
        throw new Error("Worker temporarily unavailable");
      });
      const pending = post("recover", 2, recoveryBody(original)).then(response => response);
      await Promise.race([entered.promise, pending]);
      try {
        await vi.waitFor(async () => expect(first.stat({ path: "." })).rejects.toThrow(/closed/u));
        expect(worker.releaseLease).toHaveBeenCalledOnce();
        await expect(connect(1)).rejects.toThrow(/403/u);
        await expect(connect(2)).rejects.toThrow(/403/u);
      } finally {
        resume.resolve();
        await first.destroy();
      }
      expect((await pending).statusCode).toBe(503);
      await expect(connect(1)).rejects.toThrow(/403/u);
      const staleRelease = await post("release", 1, {
        projectionTurnId, gatewayLeaseId: prepared.json().gatewayLeaseId,
      });
      expect(staleRelease.statusCode).toBe(409);
      const recovered = await post("recover", 2, recoveryBody(original));
      expect(recovered.statusCode).toBe(200);
      const second = await connect(2);
      await expect(connect(1)).rejects.toThrow(/403/u);
      expect(await second.stat({ path: "." })).toMatchObject({ type: "directory" });
      const released = await post("release", 2, {
        projectionTurnId, gatewayLeaseId: recovered.json().gatewayLeaseId,
      });
      expect(released.json()).toEqual({ released: true });
      expect(worker.releaseLease).toHaveBeenCalledTimes(2);
      expect(worker.releaseDurableTurn).toHaveBeenCalledOnce();
      await vi.waitFor(async () => expect(second.stat({ path: "." })).rejects.toThrow(/closed/u));
      await expect(connect(2)).rejects.toThrow(/403/u);
    } finally {
      await worker.server.close();
    }
  });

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
        gatewayToken: expect.any(String),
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

  it.each(["ai-sdk", "codex", "pi", "claude"] as const)(
    "registers a website from the authorized %s workspace, independent of the worker cwd",
    async harness => {
      const worker = await createWorker();
      const headers = {
        authorization: `Bearer ${workerSecret}`, "x-linksense-owner-id": ownerId,
        "x-linksense-ai-harness": harness, "x-linksense-workspace": "workspace",
      };
      try {
        await worker.server.listen({ host: "127.0.0.1", port: 0 });
        const address = worker.server.server.address();
        if (!address || typeof address === "string") throw new Error("missing server port");
        const runnerOrigin = `http://127.0.0.1:${address.port}`;
        const tokens = issueCoreToolTokens();
        worker.durableCoreToolEnvironment.mockReturnValue({
          ...coreToolEnvironment({ conversationId, tokens, collaborationMode: "default", knowledgeSearchTimeoutMs: 1000,
            endpoints: coreToolEndpoints({ conversationId, runnerOrigin }) }),
          LINKSENSE_CORE_TOOL_PROFILE: "harness", LINKSENSE_CORE_TOOL_WORKSPACE_PATH: "workspace",
        });
        const prepared = await worker.server.inject({
          method: "POST", url: `/conversations/${conversationId}/turns/durable/prepare`,
          headers, payload: { ...startBody(), harness },
        });
        expect(prepared.statusCode).toBe(200);
        const root = path.join(worker.paths.workspace, "site");
        await mkdir(root);
        await writeFile(path.join(root, "index.html"), '<img src="cover.png">');
        await writeFile(path.join(root, "cover.png"), worker.image);
        const rpc = async (method: string, params: Record<string, unknown> = {}) => {
          const response = await fetch(`${runnerOrigin}/conversations/${conversationId}/internal/durable/mcp/${projectionTurnId}`, {
            method: "POST", headers: { ...headers, accept: "application/json, text/event-stream", "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
          });
          expect(response.status).toBe(200);
          return response.json();
        };
        const args = { workspace_relative_path: "site/index.html", display_name: "index.html", web_root_relative_path: "site" };
        expect(await rpc("tools/call", { name: "register_artifact", arguments: args })).toMatchObject({ result: { isError: false } });
        expect(worker.registerArtifact).toHaveBeenCalledWith(conversationId, tokens.fileService, {
          workspaceRelativePath: "site/index.html", displayName: "index.html", webRootRelativePath: "site",
        });
        const catalog = await rpc("tools/list");
        for (const name of ["register_artifact", "generate_image"]) {
          const tool = catalog.result.tools.find((item: { name: string }) => item.name === name);
          expect(tool.inputSchema.properties).not.toHaveProperty("conversation_id");
        }
        expect(await rpc("tools/call", { name: "register_artifact", arguments: { ...args, conversation_id: randomUUID() } }))
          .toMatchObject({ result: { isError: true } });
        expect(worker.registerArtifact).toHaveBeenCalledOnce();
        expect(await rpc("tools/call", {
          name: "generate_image", arguments: { prompt: "Edit", image_name: "Edited", conversation_id: randomUUID() },
        })).toMatchObject({ result: { isError: true } });
        expect(worker.generateImage).not.toHaveBeenCalled();

        await writeFile(path.join(worker.paths.workspace, "report.csv"), "name,city\nLin,Paris\n");
        expect(await rpc("tools/call", {
          name: "convert_document_to_markdown", arguments: { workspace_relative_path: "report.csv" },
        })).toMatchObject({ result: { isError: false, content: [{ text: expect.stringContaining("Paris") }] } });

        expect(await rpc("tools/call", {
          name: "generate_image", arguments: { prompt: "Edit this image", image_name: "Edited", input_images: ["site/cover.png"] },
        })).toMatchObject({ result: { isError: false } });
        expect(worker.generateImage).toHaveBeenCalledWith(conversationId, expect.any(String),
          expect.objectContaining({ input_images: [{ data_base64: worker.image.toString("base64"), mime_type: "image/png" }] }),
          expect.any(AbortSignal));
        const artifacts = path.join(worker.paths.workspace, "artifacts");
        const files = await readdir(artifacts);
        expect(files).toHaveLength(1);
        const [filename] = files;
        if (!filename) throw new Error("missing edited image");
        expect(await readFile(path.join(artifacts, filename))).toEqual(worker.image);
        expect(worker.registerArtifact).toHaveBeenLastCalledWith(conversationId, tokens.fileService,
          expect.objectContaining({ workspaceRelativePath: "artifacts/" + filename }));

        const moved = worker.paths.workspace + "-moved";
        await rename(worker.paths.workspace, moved);
        await symlink(moved, worker.paths.workspace, "dir");
        const denied = await fetch(`${runnerOrigin}/conversations/${conversationId}/internal/durable/mcp/${projectionTurnId}`, {
          method: "POST", headers: { ...headers, accept: "application/json, text/event-stream", "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "register_artifact", arguments: args } }),
        });
        expect(denied.status).toBe(403);
        expect(worker.registerArtifact).toHaveBeenCalledTimes(2);
      } finally {
        await worker.server.close();
      }
    },
  );

  it.each(["core", "full"] as const)("serves the %s tool catalog only for active durable turns", async (edition) => {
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

      const prepared = await worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/durable/prepare`,
        headers,
        payload: startBody("plan"),
      });
      expect(prepared.statusCode).toBe(200);

      const wrongMethod = await fetch(mcpUrl, { method: "GET", headers });
      expect(wrongMethod.status).toBe(405);

      worker.durableCoreToolEnvironment.mockReturnValue({
        LINKSENSE_EDITION: edition,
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
      const rpc = async (method: string, params?: Record<string, unknown>) => {
        const response = await fetch(mcpUrl, {
          method: "POST",
          headers: rpcHeaders,
          body: JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
        });
        return response.json();
      };
      const listed = await rpc("tools/list");
      expect(listed.result.tools).toContainEqual(expect.objectContaining({ name: "search_web" }));
      expect(listed.result.tools.some((tool: { name: string }) => tool.name === "search_knowledge_base"))
        .toBe(edition === "full");
      if (edition === "core") {
        expect(await rpc("tools/call", { name: "search_knowledge_base", arguments: { query: "handbook" } }))
          .toMatchObject({ error: { message: expect.stringContaining("Core MCP tool is unavailable: search_knowledge_base") } });
      }
    } finally {
      await worker.server.close();
    }
  });

  it("reissues a scoped Worker lease after recovery and fences cleanup for older leases", async () => {
    const worker = await createWorker();
    const start = startBody("plan");
    const privacyMasking = {
      organization: defaultProtectionPolicy, policy_revision: 1,
      revision: 1, secrets: false, personal: false, kinds: {}, words: ["fixture"],
      words_any_case: true, words_whole: true, actions: {}, allow: [], placeholder_key: "d".repeat(64),
    };
    const original = { ...start, context: { ...start.context, organizationMemoryEnabled: true }, modelProvider: { ...start.modelProvider, privacyMasking } };
    const headers = {
      authorization: `Bearer ${workerSecret}`,
      "x-linksense-owner-id": ownerId,
      "x-linksense-ai-harness": "ai-sdk",
      "x-linksense-workspace": "workspace",
    };
    const fence = (instance: string, epoch: number) => ({
      ...headers,
      "x-linksense-binding-owner": instance,
      "x-linksense-binding-epoch": String(epoch),
    });
    const request = (path: string, requestHeaders: Record<string, string>, payload: object) =>
      worker.server.inject({
        method: "POST",
        url: `/conversations/${conversationId}/turns/durable/${path}`,
        headers: requestHeaders,
        payload,
      });
    try {
      const prepared = await request("prepare", fence("controller-a", 1), original);
      expect(prepared.statusCode).toBe(200);
      expect(worker.prepareDurableTurn).toHaveBeenCalledWith(expect.objectContaining({ organizationMemoryEnabled: true }), "workspace");
      expect(worker.issueLease).toHaveBeenCalledWith(expect.objectContaining({ organizationMemoryEnabled: true }));
      const recovery = { ...recoveryBody(original), organizationMemoryEnabled: true };
      const changedGrant = await request("recover", fence("controller-b", 2), { ...recovery, organizationMemoryEnabled: false });
      expect(changedGrant.statusCode).toBe(409);
      const missingFence = await request("recover", headers, recovery);
      expect(missingFence.statusCode).toBe(409);
      const wrongScope = await request("recover", {
        ...fence("controller-b", 2), "x-linksense-service-session": randomUUID(),
      }, recovery);
      expect(wrongScope.statusCode).toBe(403);
      const withPrompt = await request("recover", fence("controller-b", 2), { ...recovery, context: start.context });
      expect(withPrompt.statusCode).toBe(400);
      const changedAttachments = await request("recover", fence("controller-b", 2), {
        ...recovery, readableAttachmentPaths: [path.resolve(tmpdir(), "ungranted.txt")],
      });
      expect(changedAttachments.statusCode).toBe(409);
      expect(changedAttachments.json()).toEqual({ error_code: "RUNNER_START_OPERATION_CONFLICT" });
      const conflicting = await request("recover", fence("controller-b", 2), {
        ...recovery, operationFingerprint: "b".repeat(64),
      });
      expect(conflicting.statusCode).toBe(409);
      expect(conflicting.json()).toEqual({ error_code: "RUNNER_START_OPERATION_CONFLICT" });
      const stale = await request("recover", fence("controller-old", 0), recovery);
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toEqual({ error_code: "RUNNER_DURABLE_TURN_FENCED" });

      const enteringRecovery = deferred<void>();
      const resumeRecovery = deferred<void>();
      worker.recoverDurableTurn.mockImplementationOnce(async () => {
        enteringRecovery.resolve();
        await resumeRecovery.promise;
        return { workspacePath: "workspace", workspaceDirectory: worker.paths.workspace };
      });
      const recovering = request("recover", fence("controller-b", 2), {
        ...recovery, modelProvider: { ...recovery.modelProvider, apiKey: "rotated-provider-fixture" },
      }).then((response) => response);
      await Promise.race([enteringRecovery.promise, recovering]);
      const releasingOld = request("release", fence("controller-a", 1), {
        projectionTurnId, gatewayLeaseId: prepared.json().gatewayLeaseId,
      }).then((response) => response);
      resumeRecovery.resolve();
      const [recovered, oldOwnerRelease] = await Promise.all([recovering, releasingOld]);
      expect(recovered.statusCode).toBe(200);
      expect(oldOwnerRelease.statusCode).toBe(409);
      expect(recovered.headers["cache-control"]).toBe("no-store");
      expect(recovered.json()).toEqual({
        workspacePath: "workspace",
        workspaceDirectory: worker.paths.workspace,
        mcpServerUrl: expect.stringContaining(`/internal/durable/mcp/${projectionTurnId}`),
        gatewayLeaseId: expect.any(String),
        gatewayToken: expect.any(String),
      });
      expect(recovered.json().gatewayLeaseId).not.toBe(prepared.json().gatewayLeaseId);
      expect(recovered.json().gatewayToken).not.toBe(prepared.json().gatewayToken);
      expect(worker.prepareDurableTurn).toHaveBeenCalledOnce();
      expect(worker.recoverDurableTurn).toHaveBeenCalledOnce();
      expect(worker.issueLease).toHaveBeenLastCalledWith(expect.objectContaining({
        toolPolicy: "harness-plan",
        apiKey: "rotated-provider-fixture",
        organizationMemoryEnabled: true,
        privacyMasking,
      }));

      const oldId = await request("release", fence("controller-b", 2), {
        projectionTurnId, gatewayLeaseId: prepared.json().gatewayLeaseId,
      });
      expect(oldId.json()).toEqual({ released: false, fenced: true });
      const unknownId = await request("release", fence("controller-b", 2), { projectionTurnId });
      expect(unknownId.json()).toEqual({ released: false, fenced: true });
      expect(worker.releaseDurableTurn).not.toHaveBeenCalled();

      const released = await request("release", fence("controller-b", 2), {
        projectionTurnId, gatewayLeaseId: recovered.json().gatewayLeaseId,
      });
      expect(released.json()).toEqual({ released: true });
      expect(worker.releaseDurableTurn).toHaveBeenCalledWith(conversationId, projectionTurnId);
    } finally {
      await worker.server.close();
    }
  });

  it("returns reservations on model lease failure and expiry", async () => {
    const worker = await createWorker();
    const becomingUnavailable = deferred<void>();
    const done = deferred<boolean>();
    worker.issueLease.mockImplementationOnce(() => { throw new Error("fixture model gateway unavailable"); });
    worker.releaseDurableTurn.mockImplementationOnce(async () => {
      becomingUnavailable.resolve();
      return await done.promise;
    });
    const prepare = () => worker.server.inject({
      method: "POST",
      url: `/conversations/${conversationId}/turns/durable/prepare`,
      headers: {
        authorization: `Bearer ${workerSecret}`,
        "x-linksense-owner-id": ownerId,
        "x-linksense-ai-harness": "ai-sdk",
        "x-linksense-workspace": "workspace",
      },
      payload: startBody(),
    });
    try {
      const response = vi.fn();
      const failure = prepare().then(response);
      await Promise.race([becomingUnavailable.promise, failure]);
      expect(response).not.toHaveBeenCalled();
      done.resolve(true);
      await failure;
      expect(response).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 503 }));

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      expect((await prepare()).statusCode).toBe(200);
      await vi.advanceTimersByTimeAsync(30 * 60_000);
      expect(worker.releaseLease).toHaveBeenCalledOnce();
      expect(worker.releaseDurableTurn).toHaveBeenCalledTimes(2);
    } finally {
      done.resolve(true);
      vi.useRealTimers();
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
      const unclaimedMcp = await fetch(mcpUrl, {
        method: "POST",
        headers: mcpHeaders(fence("controller-b", 2)),
        body: initializeBody,
      });
      expect(unclaimedMcp.status).toBe(403);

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
