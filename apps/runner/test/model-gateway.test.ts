import { defaultProtectionPolicy } from "@linksense/shared";
import {
  createServer,
  request as requestHttp,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { createConnection, type Socket } from "node:net";
import { Writable } from "node:stream";

import pino, { type Logger } from "pino";
import sharp, { type Sharp } from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";

import {
  modelImageOmittedPlaceholder,
  modelGatewayErrorMessages,
  type LinkSenseEdition,
  type RunnerHarnessUsage,
  type RunnerMemoryUsageCapture,
} from "@linksense/shared";

import { ModelGateway } from "../src/model-gateway/model-gateway.js";
import type { SensitiveDataRelay } from "../src/model-gateway/sensitive-data.js";
import { parseSseStream } from "../src/model-gateway/sse.js";
import { noisePng } from "./fixtures/model-image.js";

type JsonObject = Record<string, unknown>;

const closers: Array<() => Promise<void>> = [];
const protectedLease = {
  privacyMasking: {
    organization: defaultProtectionPolicy, policy_revision: 1,
    revision: 1, placeholder_key: "b".repeat(64),
    secrets: true, personal: false, words: [], words_any_case: true, words_whole: true,
    kinds: {}, actions: {}, allow: [],
  },
};
const leaseMetering = {
  ownerId: "10000000-0000-4000-8000-000000000001",
  pricing: {
    input_price_per_million: "1",
    cached_input_price_per_million: "0.1",
    output_price_per_million: "8",
  },
} as const;

afterEach(async () => {
  await Promise.allSettled(closers.splice(0).map((close) => close()));
});

describe("ModelGateway", () => {
  it("holds a request with sensitive tool output until a local model is selected", async () => {
    const projection = "10000000-0000-4000-8000-000000000002";
    const toolResult = { type: "function_call_output", call_id: "call_test", output: "SENSITIVE_FIXTURE" };
    const cloudCall = { type: "function_call", call_id: "call_test", name: "read_fixture", arguments: "{}" };
    const localRuntime = {
      model: "local-a", baseUrl: "http://local.example.test/v1", apiKey: "local-key",
      reasoningEffort: "medium", protocolMode: "native_responses", revision: 2, pricing: leaseMetering.pricing,
    } as const;
    const relay = vi.fn<SensitiveDataRelay>(async (_ownerId, request) => {
      if (request.kind === "transport") return { action: "http" };
      if (request.kind === "selection") return { action: "local", runtime: localRuntime };
      return { action: request.context?.includes("SENSITIVE_FIXTURE") ? "waiting" : "forward" };
    });
    const upstream = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({ id: "fixture", status: "completed", output: [] }));
    const gateway = await startGateway({ fetch: upstream, sensitiveDataRelay: relay });
    const lease = gateway.issueLease({
      ...leaseMetering, ...protectedLease, conversationId: projection, revision: 1, upstreamBaseUrl: "https://cloud.example.test/v1",
      apiKey: "cloud-key", protocolMode: "native_responses", model: "cloud-a",
    });
    lease.setTurnCorrelation({ turnId: projection, codexTurnId: "native", modelTransitionNonce: null });

    expect(await rejectedWebSocketStatus(gateway, lease.token)).toBe(426);
    expect(upstream).not.toHaveBeenCalled();
    await (await requestGateway(gateway, lease.token, { model: "cloud-a", input: "ordinary task" })).json();
    const result = await requestGateway(gateway, lease.token, {
      model: "cloud-a", input: [
        { type: "reasoning", encrypted_content: "provider-held-state" }, cloudCall, toolResult,
      ],
    });
    expect(result.status).toBe(200);
    await result.json();
    expect(lease.localModelUsage?.()).toEqual({ model: localRuntime.model, pricing: localRuntime.pricing });
    expect(upstream.mock.calls.map(([url]) => String(url))).toEqual([
      "https://cloud.example.test/v1/responses", "http://local.example.test/v1/responses",
    ]);
    expect(JSON.parse(String(upstream.mock.calls[1]?.[1]?.body))).toMatchObject({
      model: "local-a", input: [cloudCall, toolResult], reasoning: { effort: "medium" },
    });
    expect(relay.mock.calls.map(([, request]) => request.kind)).toEqual([
      "inspect", "inspect", "selection",
    ]);
  });

  it("never sends requests upstream when the routing service fails or no local model can proceed", async () => {
    const upstream = vi.fn<typeof fetch>();
    const relay = vi.fn<SensitiveDataRelay>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ action: "blocked" });
    const gateway = await startGateway({ fetch: upstream, sensitiveDataRelay: relay });
    const lease = gateway.issueLease({
      ...leaseMetering, ...protectedLease, conversationId: "privacy-fixture", revision: 1, upstreamBaseUrl: "https://cloud.example.test/v1",
      apiKey: "cloud-key", protocolMode: "native_responses", model: "cloud-a",
    });
    const request = { model: "cloud-a", input: "fixture" };
    expect((await requestGateway(gateway, lease.token, request)).status).toBe(503);
    const blocked = await requestGateway(gateway, lease.token, request);
    expect(blocked.status).toBe(422);
    expect(await blocked.json()).toMatchObject({ error: { code: "sensitive_data_protection_blocked" } });
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each([
    { original: false, local: true, forwardsImage: true },
    { original: true, local: false, forwardsImage: false },
    { original: false, local: undefined, forwardsImage: true },
  ])("uses the selected local model's image capability ($local) after guarded routing", async ({
    original, local, forwardsImage,
  }) => {
    const localRuntime = {
      model: "local-a",
      baseUrl: "http://local.example.test/v1",
      apiKey: "local-key",
      reasoningEffort: "medium",
      protocolMode: "native_responses",
      revision: 2,
      pricing: leaseMetering.pricing,
      ...(local === undefined ? {} : { supportsImageInput: local }),
    } as const;
    const relay = vi.fn<SensitiveDataRelay>(async () => ({ action: "local", runtime: localRuntime }));
    const upstream = vi.fn<typeof fetch>(async () =>
      Response.json({ id: "local-vision", status: "completed", output: [] }));
    const gateway = await startGateway({ fetch: upstream, sensitiveDataRelay: relay });
    const lease = gateway.issueLease({
      ...leaseMetering, ...protectedLease, conversationId: "local-vision", revision: 1,
      upstreamBaseUrl: "https://cloud.example.test/v1", apiKey: "cloud-key",
      protocolMode: "native_responses", model: "cloud-a", supportsImageInput: original,
    });
    const image = { type: "input_image", image_url: "data:image/png;base64,AAAA" };
    const response = await requestGateway(gateway, lease.token, {
      model: "cloud-a", input: [{ role: "user", content: [image] }],
    });

    expect(response.status).toBe(forwardsImage ? 200 : 422);
    await response.text();
    expect(relay).toHaveBeenCalledWith(
      leaseMetering.ownerId, expect.objectContaining({ kind: "inspect", context: null }), expect.any(AbortSignal),
    );
    if (!forwardsImage) {
      expect(upstream).not.toHaveBeenCalled();
      return;
    }
    expect(upstream).toHaveBeenCalledTimes(1);
    const [target, forwarded] = upstream.mock.calls[0] ?? [];
    expect(String(target)).toBe("http://local.example.test/v1/responses");
    expect(JSON.parse(String(forwarded?.body))).toMatchObject({
      model: "local-a", input: [{ role: "user", content: [image] }],
    });
  });

  it("uses the newly approved local route and its pricing on the following turn", async () => {
    const firstTurn = "10000000-0000-4000-8000-000000000002";
    const secondTurn = "10000000-0000-4000-8000-000000000003";
    const firstRuntime = {
      model: "local-a",
      baseUrl: "http://first.example.test/v1",
      apiKey: "local-a-key",
      reasoningEffort: "medium",
      protocolMode: "native_responses",
      revision: 1,
      pricing: leaseMetering.pricing,
    } as const;
    const secondRuntime = {
      ...firstRuntime,
      model: "local-b",
      baseUrl: "http://second.example.test/v1",
      apiKey: "local-b-key",
      pricing: { ...leaseMetering.pricing, input_price_per_million: "2" },
    };
    const relay: SensitiveDataRelay = async (_ownerId, request) => ({
      action: "local",
      runtime: request.turn_id === secondTurn ? secondRuntime : firstRuntime,
    });
    const upstream = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({ id: "fixture", status: "completed", output: [] }),
    );
    const gateway = await startGateway({ fetch: upstream, sensitiveDataRelay: relay });
    const lease = gateway.issueLease({
      ...leaseMetering, ...protectedLease, conversationId: "local-switch", revision: 1,
      upstreamBaseUrl: "https://cloud.example.test/v1", apiKey: "cloud-key",
      protocolMode: "native_responses", model: "cloud-a",
    });

    lease.setTurnCorrelation({ turnId: firstTurn, codexTurnId: "first", modelTransitionNonce: null });
    const first = await requestGateway(gateway, lease.token, { model: "cloud-a", input: "first turn" });
    expect(first.status).toBe(200);
    await first.json();
    expect(lease.localModelUsage?.()).toEqual({ model: "local-a", pricing: firstRuntime.pricing });

    lease.setTurnCorrelation({ turnId: secondTurn, codexTurnId: "second", modelTransitionNonce: null });
    const second = await requestGateway(gateway, lease.token, { model: "cloud-a", input: "second turn" });
    expect(second.status).toBe(200);
    await second.json();
    expect(lease.localModelUsage?.()).toEqual({ model: "local-b", pricing: secondRuntime.pricing });
    expect(upstream.mock.calls.map(([url]) => String(url))).toEqual([
      "http://first.example.test/v1/responses",
      "http://second.example.test/v1/responses",
    ]);
    expect(JSON.parse(String(upstream.mock.calls[1]?.[1]?.body))).toMatchObject({ model: "local-b" });
  });

  it("stops reuse of an external WebSocket after sensitive data protection is enabled", async () => {
    let protectedMode = false;
    const upstreamMessage = vi.fn();
    const upstream = await startWebSocketUpstream({
      onConnection(socket) { socket.on("message", upstreamMessage); },
    });
    const gateway = await startGateway({
      sensitiveDataRelay: async () => ({ action: protectedMode ? "http" : "forward" }),
    });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "privacy-activation", revision: 1, upstreamBaseUrl: upstream.baseUrl,
      apiKey: "cloud-key", protocolMode: "native_responses", model: "cloud-a",
    });
    const { socket } = await connectGatewayWebSocket(gateway, lease.token);
    protectedMode = true;
    const closed = new Promise<number>((resolve) => socket.once("close", resolve));
    socket.send(JSON.stringify({ type: "response.create", model: "cloud-a", input: "private fixture" }));
    expect(await closed).toBe(1012);
    expect(upstreamMessage).not.toHaveBeenCalled();
  });

  it.each([404, 405, 401, 503])("bounds WebSocket path adaptation on HTTP %i without sending model input", async (rejectUpgradeStatus) => {
    const onUpgrade = vi.fn();
    const onConnection = vi.fn();
    const upstream = await startWebSocketUpstream({ rejectUpgradeStatus, onUpgrade, onConnection });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "missing-websocket-path", revision: 1,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`, apiKey: "provider-key", protocolMode: "native_responses", model: "model-a",
    });

    expect(await rejectedWebSocketStatus(gateway, lease.token)).not.toBe(101);
    expect(onUpgrade).toHaveBeenCalledTimes(rejectUpgradeStatus === 404 || rejectUpgradeStatus === 405 ? 2 : 1);
    expect(onConnection).not.toHaveBeenCalled();
  });

  it.each(["native_responses", "responses_tool_compat", "chat_completions_bridge"] as const)("adapts /v1 for actual %s HTTP requests", async (protocolMode) => {
    for (const [basePath, resolvedPath] of [["/proxy", "/proxy/v1"], ["/proxy/v1", "/proxy"]]) {
      const endpoint = protocolMode === "chat_completions_bridge" ? "chat/completions" : "responses";
      const fetchUpstream = vi.fn<typeof fetch>().mockImplementation(async (input) =>
        String(input) === `https://provider.example.test${resolvedPath}/${endpoint}`
          ? Response.json(protocolMode === "chat_completions_bridge"
            ? { id: "completion-auto-path", choices: [{ message: { content: "OK" } }] }
            : { id: "resp-auto-path", status: "completed", output: [] })
          : new Response(null, { status: 404 }));
      const gateway = await startGateway({ fetch: fetchUpstream });
      const lease = gateway.issueLease({
        ...leaseMetering, conversationId: `auto-path-${basePath}`, revision: 1,
        upstreamBaseUrl: `https://provider.example.test${basePath}`, apiKey: "provider-key",
        protocolMode, model: "model-a",
      });

      const response = await requestGateway(gateway, lease.token, { model: "model-a", input: "hello", stream: false });

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ status: "completed" });
      expect(fetchUpstream.mock.calls.map(([url]) => String(url))).toEqual([
        `https://provider.example.test${basePath}/${endpoint}`, `https://provider.example.test${resolvedPath}/${endpoint}`,
      ]);
      expect(fetchUpstream.mock.calls[1]?.[1]).toEqual(fetchUpstream.mock.calls[0]?.[1]);
    }
  });

  it.each(["native_responses", "responses_tool_compat"] as const)("adapts /v1 before sending any %s WebSocket inference", async (protocolMode) => {
    for (const [basePath, resolvedPath] of [["/proxy", "/proxy/v1"], ["/proxy/v1", "/proxy"]]) {
      const upgrades: string[] = [];
      let receivedMessages = 0;
      const upstream = await startWebSocketUpstream({
        upgradePath: `${resolvedPath}/responses`,
        onUpgrade(request: IncomingMessage) {
          upgrades.push(request.url ?? "");
        },
        onConnection(socket: WebSocket) {
          socket.on("message", () => {
            receivedMessages += 1;
            socket.send(JSON.stringify({ type: "response.completed", response: { id: "resp-auto-path", status: "completed", output: [] } }));
          });
        },
      });
      const gateway = await startGateway();
      const lease = gateway.issueLease({
        ...leaseMetering, conversationId: `auto-path-ws-${basePath}`, revision: 1,
        upstreamBaseUrl: `${upstream.baseUrl}${basePath}`, apiKey: "provider-key", protocolMode, model: "model-a",
      });
      const downstream = await connectGatewayWebSocket(gateway, lease.token);
      const completed = nextWebSocketJson(downstream.socket);
      downstream.socket.send(JSON.stringify({ type: "response.create", model: "model-a", input: "hello" }));

      expect(await completed).toMatchObject({ type: "response.completed" });
      expect(upgrades).toEqual([`${basePath}/responses`, `${resolvedPath}/responses`]);
      expect(receivedMessages).toBe(1);
      await closeWebSocket(downstream.socket);
    }
  });

  it("removes inference tools only for the dedicated public knowledge lease", async () => {
    const received: unknown[] = [];
    const gateway = await startGateway({ fetch: async (_url, init) => {
      received.push(JSON.parse(String(init?.body)) as unknown);
      return Response.json({ id: "public-policy-response", status: "completed", output: [] });
    } });
    const input = { ...leaseMetering, conversationId: "public-policy", revision: 1, upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key", protocolMode: "native_responses" as const, model: "model-a" };
    const publicLease = gateway.issueLease({ ...input, toolPolicy: "none" });
    const regularLease = gateway.issueLease({ ...input, conversationId: "regular-policy" });
    const tools = [{ type: "function", name: "lookup", parameters: { type: "object", properties: {} } }];
    const request = { model: "model-a", input: "question", tools, tool_choice: "auto", parallel_tool_calls: true };
    await (await requestGateway(gateway, publicLease.token, request)).text();
    await (await requestGateway(gateway, regularLease.token, request)).text();
    expect(received[0]).toMatchObject({ tools: [], tool_choice: "none" });
    expect(received[0]).not.toHaveProperty("parallel_tool_calls");
    expect(received[1]).toMatchObject({ tools, tool_choice: "auto", parallel_tool_calls: true });
  });

  it.each([
    ["core", "native_responses"],
    ["core", "responses_tool_compat"],
    ["full", "native_responses"],
    ["full", "responses_tool_compat"],
  ] as const)("filters saved Codex tool declarations for %s over HTTP and WebSocket in %s", async (edition, protocolMode) => {
    const received: JsonObject[] = [];
    const completed = { id: "resumed-response", status: "completed", output: [] };
    const upstream = await startWebSocketUpstream({
      async onHttpRequest(request, response) {
        received.push(await readJson(request));
        writeJson(response, 200, completed);
      },
      onConnection(socket) {
        socket.on("message", (data) => {
          received.push(parseWebSocketJson(data.toString()));
          socket.send(JSON.stringify({ type: "response.completed", response: completed }));
        });
      },
    });
    const gateway = await startGateway({ edition });
    const lease = gateway.issueLease({
      ...leaseMetering,
      harness: "codex",
      toolPolicy: "harness-builtin",
      conversationId: "resumed-codex",
      revision: 1,
      model: "model-a",
      upstreamBaseUrl: upstream.baseUrl,
      apiKey: "provider-key",
      protocolMode,
    });
    const history = [
      { role: "user", content: "Find the handbook" },
      { type: "function_call", call_id: "old-call", name: "mcp_linksense_core__search_knowledge_base", arguments: "{}" },
      { type: "function_call_output", call_id: "old-call", output: "Earlier result" },
      { role: "user", content: "Continue with that result" },
    ];
    const savedToolNames = [
      "mcp_linksense_core__search_web",
      "mcp_personal__search_knowledge_base",
      "mcp_linksense_core__search_knowledge_base",
      "mcp_linksense_core__list_knowledge_documents",
      "mcp_linksense_core__get_knowledge_document_markdown",
      "mcp_linksense_core__get_knowledge_document_download_url",
    ];
    const tools = savedToolNames.map(name => ({
      type: "function", name, parameters: { type: "object", properties: {} },
    }));
    const expectedTools = edition === "core" ? tools.slice(0, 2) : [...tools];
    for (const name of ["mcp_linksense_core__get_full_organization_memory", "mcp__linksense_core__get_organization_memory_entry", "mcp_linksense_core__propose_organization_memory_update"]) {
      tools.push({ type: "function", name, parameters: { type: "object", properties: {} } });
    }
    tools.push({ type: "function", name: "request_user_input", parameters: { type: "object", properties: {} } });
    const request = { model: "model-a", tool_choice: "auto" };
    const response = await requestGateway(gateway, lease.token, { ...request, input: history, tools });
    expect(response.status).toBe(200);
    await response.text();

    const { socket } = await connectGatewayWebSocket(gateway, lease.token);
    try {
      const event = nextWebSocketJson(socket);
      socket.send(JSON.stringify({
        ...request,
        type: "response.create",
        input: [{ type: "additional_tools", id: "at_resumed", role: "developer", tools }, ...history],
      }));
      expect(await event).toMatchObject({ type: "response.completed" });
    } finally {
      await closeWebSocket(socket);
    }
    expect(received).toHaveLength(2);
    expect(received[0]).toMatchObject({ ...request, input: history, tools: expectedTools });
    expect(received[1]).toMatchObject(protocolMode === "native_responses"
      ? { ...request, input: [{ type: "additional_tools", id: "at_resumed", role: "developer", tools: expectedTools }, ...history] }
      : { ...request, input: history, tools: expectedTools });
  });

  it("applies the current grant to the native MCP namespace on resumed Codex turns", async () => {
    const received: unknown[] = [];
    const gateway = await startGateway({ fetch: async (_url, init) => {
      received.push(JSON.parse(String(init?.body)) as unknown);
      return Response.json({ id: "resumed", status: "completed", output: [] });
    } });
    const tools = ["get_full_organization_memory", "get_organization_memory_entry", "propose_organization_memory_update"]
      .map(name => ({ type: "function", name, parameters: { type: "object", properties: {} } }));
    const namespace = { type: "namespace", name: "mcp__linksense_core", tools };
    const history = [{ role: "user", content: "Continue" }];
    const additional = { type: "additional_tools", role: "developer", id: "at_native", tools: [namespace] };
    for (const [organizationMemoryEnabled, toolPolicy] of [[false, "harness-builtin"], [true, "harness-plan"], [true, "harness-builtin"]] as const) {
      const lease = gateway.issueLease({
        ...leaseMetering, harness: "codex", conversationId: "resumed", revision: 1,
        upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
        protocolMode: "native_responses", model: "model-a", organizationMemoryEnabled, toolPolicy,
      });
      const response = await requestGateway(gateway, lease.token, {
        model: "model-a", input: [additional, ...history], tools: [namespace],
      });
      expect(response.status).toBe(200);
      await response.text();
    }
    const reads = [{ ...namespace, tools: tools.slice(0, 2) }];
    expect(received).toMatchObject([
      { tools: [], input: history },
      { tools: reads, input: [{ ...additional, tools: reads }, ...history], tool_choice: "auto" },
      { tools: [namespace], input: [additional, ...history] },
    ]);
  });

  it.each(["native_responses", "responses_tool_compat", "chat_completions_bridge"] as const)("filters both native and MCP tools on a %s planning lease, even if a client sends writes", async (protocolMode) => {
    const received: unknown[] = [];
    const gateway = await startGateway({ fetch: async (_url, init) => {
      received.push(JSON.parse(String(init?.body)) as unknown);
      return Response.json(protocolMode === "chat_completions_bridge"
        ? { id: "read-only", choices: [{ message: { content: "OK" }, finish_reason: "stop" }] }
        : { id: "read-only", status: "completed", output: [] });
    } });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "harness-plan", revision: 1,
      organizationMemoryEnabled: true,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode, model: "model-a", toolPolicy: "harness-plan",
    });
    const tools = ["read", "mcp__linksense_core__search_knowledge_base", "mcp__linksense_core__get_full_organization_memory",
      "mcp__linksense_core__get_organization_memory_entry", "write", "bash", "edit", "apply_patch",
      "mcp__linksense_core__register_artifact", "mcp__linksense_core__propose_organization_memory_update", "mcp__other__search_knowledge_base"]
      .map(name => ({ type: "function", name, parameters: { type: "object", properties: {} } }));
    const response = await requestGateway(gateway, lease.token, {
      model: "model-a", input: [{ role: "user", content: "plan it" }], tools,
      tool_choice: { type: "function", name: "write" },
    });
    expect(response.status).toBe(200);
    const expected = tools.slice(0, 4).map(tool =>
      protocolMode === "chat_completions_bridge" ? { type: "function", function: { name: tool.name } } : tool);
    expect(received).toMatchObject([{ tools: expected, tool_choice: "auto" }]);
  });

  it.each(["native_responses", "responses_tool_compat", "chat_completions_bridge"] as const)("retains only the official read-only Codex tool aliases on a %s planning lease", async (protocolMode) => {
    const received: unknown[] = [];
    const gateway = await startGateway({ fetch: async (_url, init) => {
      received.push(JSON.parse(String(init?.body)) as unknown);
      return Response.json(protocolMode === "chat_completions_bridge"
        ? { id: "read-only", choices: [{ message: { content: "OK" }, finish_reason: "stop" }] }
        : { id: "read-only", status: "completed", output: [] });
    } });
    const input = {
      ...leaseMetering, conversationId: "codex-plan", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode, model: "model-a", toolPolicy: "harness-plan" as const,
    };
    const codex = gateway.issueLease({ ...input, harness: "codex" });
    const other = gateway.issueLease(input);
    const tools = ["readFile", "mcp_linksense_core__search_knowledge_base", "mcp_linksense_core__register_artifact", "mcp_other__search_knowledge_base", "shell", "apply_patch"]
      .map(name => ({ type: "function", name, parameters: { type: "object", properties: {} } }));
    const request = { model: "model-a", input: "Review the files", tools };
    expect((await requestGateway(gateway, codex.token, request)).status).toBe(200);
    expect((await requestGateway(gateway, other.token, request)).status).toBe(200);
    const expected = tools.slice(0, 2).map(tool =>
      protocolMode === "chat_completions_bridge" ? { type: "function", function: { name: tool.name } } : tool);
    expect(received).toMatchObject([
      { tools: expected, tool_choice: "auto" },
      { tools: expected.slice(0, 1), tool_choice: "auto" },
    ]);
  });

  it.each(["native_responses", "responses_tool_compat", "chat_completions_bridge"] as const)(
    "reports provider truncation on a %s harness response without discarding metering or retrying",
    async protocolMode => {
      const fetch = vi.fn(async () => Response.json(protocolMode === "chat_completions_bridge"
        ? { id: "cut", choices: [{ message: { content: "early" }, finish_reason: "length" }] }
        : { id: "cut", status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [] }));
      const gateway = await startGateway({ fetch });
      const onHarnessUsage = vi.fn(async () => {});
      const onHarnessFinish = vi.fn(async () => {});
      const lease = gateway.issueLease({
        onHarnessFinish,
        ...leaseMetering, conversationId: "truncated-goal", revision: 1,
        upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
        protocolMode, model: "model-a", toolPolicy: "harness-builtin", onHarnessUsage,
      });
      const response = await requestGateway(gateway, lease.token, { model: "model-a", input: "question" });
      expect(response.status).toBe(200);
      await response.text();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(onHarnessFinish).toHaveBeenCalledExactlyOnceWith(
        protocolMode === "chat_completions_bridge" ? "length" : "max_output_tokens",
      );
      expect(onHarnessUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: "model-a" }), "incomplete");
    },
  );

  it("budgets the AI SDK v4 file prompt after normalization and preserves image errors through the inner request", async () => {
    const upstream = vi.fn<typeof fetch>(async () => new Response(
      'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { "content-type": "text/event-stream" } },
    ));
    const gateway = await startGateway({ fetch: upstream });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "sdk-file", revision: 1, harness: "ai-sdk",
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "fixture",
      protocolMode: "chat_completions_bridge", model: "vision", modelContextWindow: 8192, maxOutputTokens: 1024,
      onHarnessUsage: async () => {},
    });
    const send = (data: string) => fetch(gateway.baseUrl + "/v4/ai/language-model", {
      method: "POST",
      headers: { authorization: "Bearer " + lease.token, "ai-language-model-id": "vision", "content-type": "application/json" },
      body: JSON.stringify({ prompt: [{ role: "user", content: [
        { type: "file", mediaType: "image/png", data: { type: "data", data } },
      ] }] }),
    });
    const url = await noisePng(640, 496);
    const response = await send(url.slice(url.indexOf(",") + 1));
    expect(response.status).toBe(200);
    expect((await readSse(response)).map(part => part.data.type)).toContain("text-delta");
    const wire = JSON.parse(String(upstream.mock.calls[0]?.[1]?.body));
    expect(wire.messages[0].content[0]?.image_url?.url === url).toBe(true);
    expect(wire.max_tokens).toBe(1024);
    const invalid = await send("AAAA");
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { code: "model_request_image_invalid" } });
    expect(upstream).toHaveBeenCalledOnce();
  });

  it("streams only explicit thought text through AI SDK without raw chunks or counting it as an answer", async () => {
    const upstream = vi.fn(async () => {
      const frames = [
        { reasoning_content: "Checking ", other: "internal fixture" },
        { reasoning_content: "the files" },
        { content: "Done" },
        {},
      ].map((delta, index) => "data: " + JSON.stringify({
        choices: [{ index: 0, delta, finish_reason: index === 3 ? "stop" : null }],
      }));
      return new Response([...frames, "data: [DONE]", ""].join("\n\n"), {
        headers: { "content-type": "text/event-stream" },
      });
    });
    const gateway = await startGateway({ fetch: upstream });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "sdk-reasoning", revision: 1, harness: "ai-sdk",
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode: "chat_completions_bridge", model: "model-a", toolPolicy: "harness-builtin",
    });
    const response = await fetch(gateway.baseUrl + "/v4/ai/language-model", {
      method: "POST",
      headers: {
        authorization: "Bearer " + lease.token,
        "ai-language-model-id": "model-a",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        prompt: [{ role: "user", content: [{ type: "text", text: "check" }] }],
      }),
    });
    expect(response.status).toBe(200);
    const parts = (await readSse(response)).map(({ data }) => data);
    expect(parts.map(part => part.type)).not.toContain("raw");
    expect(JSON.stringify(parts)).not.toContain("internal fixture");
    const reasoningId = parts.find(part => part.type === "reasoning-start")?.id;
    expect(reasoningId).toBeTypeOf("string");
    const thoughts = parts.filter(part => part.type === "reasoning-delta");
    expect(thoughts.map(part => [part.id, part.delta])).toEqual([
      [reasoningId, "Checking "], [reasoningId, "the files"],
    ]);
    expect(parts.filter(part => part.type === "text-delta").map(part => part.delta)).toEqual(["Done"]);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it.each(["pi", "codex", "ai-sdk", "dsh"] as const)("keeps forms but hides view_image from text-only %s models", async harness => {
    const received: unknown[] = [];
    const gateway = await startGateway({ fetch: async (_url, init) => {
      received.push(JSON.parse(String(init?.body)) as unknown);
      return Response.json({ id: "tools", status: "completed", output: [] });
    } });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "tool-modalities", revision: 1, harness,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode: "native_responses", model: "model-a", toolPolicy: "harness-builtin", supportsImageInput: false,
    });
    const prefix = harness === "codex" ? "mcp_linksense_core__" : "mcp__linksense_core__";
    const tools = ["request_user_form", "view_image"].map(tool => ({
      type: "function", name: prefix + tool, parameters: { type: "object", properties: {} },
    }));
    const response = await requestGateway(gateway, lease.token, {
      model: "model-a", input: [{ role: "user", content: "run it" }], tools, tool_choice: "auto",
    });
    expect(response.status).toBe(200);
    expect(received).toMatchObject([{ tools: [tools[0]] }]);
  });

  it("passes builtin tools and tool results through for Pi and DSH leases", async () => {
    const received: unknown[] = [];
    const gateway = await startGateway({ fetch: async (_url, init) => {
      received.push(JSON.parse(String(init?.body)) as unknown);
      return Response.json({ id: "harness-tools-response", status: "completed", output: [] });
    } });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "harness-tools", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode: "native_responses", model: "model-a", toolPolicy: "harness-builtin",
    });
    const tools = [
      { type: "function", name: "bash", parameters: { type: "object", properties: { command: { type: "string" } } } },
      { type: "function", name: "write", parameters: { type: "object", properties: { file_path: { type: "string" } } } },
    ];
    const toolResult = {
      type: "function_call_output", call_id: "call-1", output: "written to the workspace",
    };
    const response = await requestGateway(gateway, lease.token, {
      model: "model-a", input: [{ role: "user", content: "run it" }], tools, tool_choice: "auto",
    });
    expect(response.status).toBe(200);
    const followUp = await requestGateway(gateway, lease.token, {
      model: "model-a", input: [{ role: "user", content: "run it" }, toolResult],
      tools, tool_choice: "auto",
    });
    expect(followUp.status).toBe(200);
    expect(received[0]).toMatchObject({ tools, tool_choice: "auto" });
    expect(received[1]).toMatchObject({ tools, input: expect.arrayContaining([toolResult]) });
  });

  it("meters one terminal response for a text harness against the actually selected model", async () => {
    const usage = {
      input_tokens: 31, output_tokens: 9, total_tokens: 40,
      input_tokens_details: { cached_tokens: 5 },
      output_tokens_details: { reasoning_tokens: 2 },
    };
    const captures: RunnerHarnessUsage[] = [];
    const pricing = { ...leaseMetering.pricing, input_price_per_million: "2" };
    const completed = { id: "fixture", status: "completed", output: [], usage };
    const fetchUpstream = vi.fn<typeof fetch>().mockImplementation(async () => new Response(
      "event: response.in_progress\ndata: " + JSON.stringify({ response: { usage } }) + "\n\n" +
      "event: response.completed\ndata: " + JSON.stringify({ response: completed }) + "\n\n" +
      "event: response.completed\ndata: " + JSON.stringify({ response: completed }) + "\n\n",
      { headers: { "content-type": "text/event-stream" } },
    ));
    const onMemoryUsage = vi.fn(async () => {});
    const gateway = await startGateway({
      fetch: fetchUpstream,
      onMemoryUsage,
      sensitiveDataRelay: async () => ({
        action: "local",
        runtime: {
          model: "local-fixture", baseUrl: "http://local.example.test/v1", apiKey: "local-fixture-key",
          reasoningEffort: "medium", protocolMode: "native_responses", revision: 2, pricing,
        },
      }),
    });
    const lease = gateway.issueLease({
      ...leaseMetering, ...protectedLease, conversationId: "text-harness", revision: 1,
      upstreamBaseUrl: "https://cloud.example.test/v1", apiKey: "provider-key",
      protocolMode: "native_responses", model: "model-a", toolPolicy: "none",
      onHarnessUsage: async (capture) => { captures.push(capture); },
    });
    const result = await requestGateway(gateway, lease.token, { model: "model-a", input: "question", stream: true }, {
      "x-codex-turn-metadata": JSON.stringify({ request_kind: "memory" }),
    });

    expect(result.status).toBe(200);
    expect(await result.text()).toContain("event: response.completed");
    expect(fetchUpstream).toHaveBeenCalledTimes(1);
    expect(String(fetchUpstream.mock.calls[0]?.[0])).toBe("http://local.example.test/v1/responses");
    expect(onMemoryUsage).not.toHaveBeenCalled();
    expect(captures).toEqual([expect.objectContaining({
      model: "local-fixture", pricing, measurement_method: "provider",
      token_usage: {
        input_tokens: 31, cached_input_tokens: 5, output_tokens: 9,
        reasoning_output_tokens: 2, total_tokens: 40,
      },
    })]);
    expect(await rejectedWebSocketStatus(gateway, lease.token)).toBe(426);
    lease.release();
    expect((await requestGateway(gateway, lease.token, { model: "model-a", input: "another request" })).status).toBe(401);
    expect(fetchUpstream).toHaveBeenCalledTimes(1);
  });

  it("marks token counts estimated when a completed text harness response has no upstream usage", async () => {
    const captures: RunnerHarnessUsage[] = [];
    const gateway = await startGateway({
      fetch: async () => Response.json({ status: "completed", output_text: "fixture response" }),
    });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "text-harness-estimation", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode: "native_responses", model: "model-a", toolPolicy: "none",
      onHarnessUsage: async (capture) => { captures.push(capture); },
    });
    const result = await requestGateway(gateway, lease.token, { model: "model-a", input: "fixture text" });
    expect(await result.json()).toMatchObject({ output_text: "fixture response" });
    expect(captures).toEqual([expect.objectContaining({
      model: "model-a", measurement_method: "estimated",
      token_usage: expect.objectContaining({ input_tokens: expect.any(Number), output_tokens: expect.any(Number) }),
    })]);
    expect(captures[0]?.token_usage.input_tokens).toBeGreaterThan(0);
    expect(captures[0]?.token_usage.output_tokens).toBeGreaterThan(0);
  });

  it("does not forward a tool follow-up from a text harness to the model provider", async () => {
    const upstream = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({ status: "completed", output_text: "fixture" }));
    const gateway = await startGateway({ fetch: upstream });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "text-harness-tools", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode: "native_responses", model: "model-a", toolPolicy: "none",
      onHarnessUsage: async () => {},
    });
    const message = { role: "user", content: "fixture input" };
    const first = await requestGateway(gateway, lease.token, { model: "model-a", input: [message] });
    expect(first.status).toBe(200);
    await first.text();

    const next = await requestGateway(gateway, lease.token, {
      model: "model-a", input: [
        message, { type: "function_call_output", call_id: "call_fixture", output: "unknown tool" },
      ],
    });
    expect(next.status).toBe(400);
    expect(await next.json()).toMatchObject({ error: { code: "text_harness_tool_input_not_allowed" } });
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it.each(["responses_tool_compat", "chat_completions_bridge"] as const)(
    "meters one terminal response for a text harness through %s",
    async (protocolMode) => {
      const captures: RunnerHarnessUsage[] = [];
      const upstream = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(
        protocolMode === "chat_completions_bridge"
          ? {
            id: "completion-fixture",
            choices: [{ message: { content: "fixture" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 17, completion_tokens: 5, total_tokens: 22 },
          }
          : {
            id: "resp-fixture", status: "completed", output: [],
            usage: { input_tokens: 17, output_tokens: 5, total_tokens: 22 },
          },
      ));
      const gateway = await startGateway({ fetch: upstream });
      const lease = gateway.issueLease({
        ...leaseMetering, conversationId: `text-harness-${protocolMode}`, revision: 1,
        upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
        protocolMode, model: "model-a", toolPolicy: "none",
        onHarnessUsage: async (capture) => { captures.push(capture); },
      });

      const response = await requestGateway(gateway, lease.token, { model: "model-a", input: "question" });

      expect(response.status).toBe(200);
      await response.text();
      expect(upstream).toHaveBeenCalledTimes(1);
      expect(captures).toEqual([expect.objectContaining({
        model: "model-a", measurement_method: "provider",
        token_usage: {
          input_tokens: 17, cached_input_tokens: 0, output_tokens: 5,
          reasoning_output_tokens: 0, total_tokens: 22,
        },
      })]);
    },
  );

  it.each([true, false])(
    "meters a masked text harness turn once and restores its private word (stream=%s)",
    async (stream) => {
      const privateWord = "Nightjar";
      const usage = { input_tokens: 13, output_tokens: 5, total_tokens: 18 };
      const received: { body: JsonObject | null } = { body: null };
      const upstream = await startUpstream(async (request, response) => {
        received.body = await readJson(request);
        const placeholder =
          JSON.stringify(received.body).match(/\{\{[A-Z][A-Z0-9_]*_[0-9a-f]{16,32}\}\}/u)?.[0] ?? "";
        if (stream) {
          response.writeHead(200, { "content-type": "text/event-stream" });
          writeSse(response, "response.output_text.delta", {
            type: "response.output_text.delta",
            output_index: 0,
            content_index: 0,
            item_id: "item-1",
            delta: `echo ${placeholder}`,
          });
          writeSse(response, "response.completed", {
            type: "response.completed",
            response: { id: "resp-masked-harness", status: "completed", output: [], usage },
          });
          response.end();
          return;
        }
        writeJson(response, 200, {
          id: "resp-masked-harness",
          status: "completed",
          usage,
          output: [{
            type: "message", role: "assistant",
            content: [{ type: "output_text", text: `echo ${placeholder}` }],
          }],
        });
      });
      const captures: RunnerHarnessUsage[] = [];
      const onMemoryUsage = vi.fn(async () => {});
      const gateway = await startGateway({ onMemoryUsage, sensitiveDataRelay: async () => ({ action: "forward" }) });
      const lease = gateway.issueLease({
        ...leaseMetering, conversationId: `text-harness-masking-${stream}`, revision: 1,
        upstreamBaseUrl: `${upstream.baseUrl}/v1`, apiKey: "provider-key",
        protocolMode: "native_responses", model: "model-a", toolPolicy: "none",
        onHarnessUsage: async (capture) => { captures.push(capture); },
        privacyMasking: {
          organization: defaultProtectionPolicy, policy_revision: 1,
          revision: 1, secrets: true, personal: false, kinds: {}, words: [privateWord],
          words_any_case: true, words_whole: true, actions: {}, allow: [],
          placeholder_key: "d".repeat(64),
        },
      });

      expect(await rejectedWebSocketStatus(gateway, lease.token)).toBe(426);
      const response = await requestGateway(
        gateway,
        lease.token,
        { model: "model-a", input: `remember ${privateWord}`, stream },
        { "x-codex-turn-metadata": JSON.stringify({ request_kind: "memory" }) },
      );

      expect(response.status).toBe(200);
      const downstream = stream
        ? JSON.stringify(await readSse(response))
        : JSON.stringify(await response.json());
      const upstreamBody = received.body;
      if (!upstreamBody) throw new Error("upstream body missing");
      const outbound = JSON.stringify(upstreamBody);
      expect(outbound).not.toContain(privateWord);
      expect(outbound).toContain("{{TERM_");
      expect(downstream).toContain(`echo ${privateWord}`);
      expect(captures).toEqual([expect.objectContaining({
        model: "model-a",
        measurement_method: "provider",
        token_usage: {
          input_tokens: 13, cached_input_tokens: 0, output_tokens: 5,
          reasoning_output_tokens: 0, total_tokens: 18,
        },
      })]);
      expect(JSON.stringify(captures)).not.toContain(privateWord);
      expect(onMemoryUsage).not.toHaveBeenCalled();
    },
  );

  it("accepts HTTP requests above 32 MiB under the new 128 MiB limit", async () => {
    let receivedBytes = 0;
    const gateway = await startGateway({ fetch: async (_url, init) => {
      receivedBytes = Buffer.byteLength(String(init?.body));
      return Response.json({ id: "resp-large-http", status: "completed", output: [] });
    } });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "large-http", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode: "native_responses", model: "model-a",
    });

    const response = await requestGateway(gateway, lease.token, { model: "model-a", input: "x".repeat(33 * 1024 * 1024) });

    expect(response.status).toBe(200);
    await response.text();
    expect(receivedBytes).toBeGreaterThan(32 * 1024 * 1024);
    expect(receivedBytes).toBeLessThan(128 * 1024 * 1024);
  });

  it.each(["native_responses", "responses_tool_compat"] as const)("accepts WebSocket messages above 32 MiB in %s mode", { timeout: 30_000 }, async (protocolMode) => {
    let receivedBytes = 0;
    const upstream = await startWebSocketUpstream({ onConnection(socket) {
      socket.on("message", data => {
        receivedBytes = Buffer.byteLength(data.toString());
        socket.send(JSON.stringify({ type: "response.completed", response: { id: "resp-large-ws", status: "completed", output: [] } }));
      });
    } });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "large-ws", revision: 1,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`, apiKey: "provider-key",
      protocolMode, model: "model-a",
    });
    const downstream = await connectGatewayWebSocket(gateway, lease.token);
    const completed = nextWebSocketJson(downstream.socket);
    downstream.socket.send(JSON.stringify({ type: "response.create", model: "model-a", input: [
      { role: "user", content: [{ type: "input_text", text: "x".repeat(33 * 1024 * 1024) }] },
    ] }));

    expect(await completed).toMatchObject({ type: "response.completed", response: { status: "completed" } });
    expect(receivedBytes).toBeGreaterThan(32 * 1024 * 1024);
    expect(receivedBytes).toBeLessThan(128 * 1024 * 1024);
    await closeWebSocket(downstream.socket);
  });

  it("rejects an HTTP Content-Length above 128 MiB before reading or forwarding its body", async () => {
    const fetchUpstream = vi.fn<typeof fetch>();
    const gateway = await startGateway({ fetch: fetchUpstream });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "excess-ingress", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode: "native_responses", model: "model-a",
    });
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const request = requestHttp(`${gateway.baseUrl}/responses`, {
        method: "POST",
        headers: { authorization: `Bearer ${lease.token}`, "content-type": "application/json", "content-length": 128 * 1024 * 1024 + 1 },
      }, response => {
        response.resume();
        response.once("end", () => resolve(response.statusCode));
      });
      request.once("error", reject);
      request.end();
    });

    expect(status).toBe(413);
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it("returns 413 for chunked HTTP input above the receive limit", async () => {
    const fetchUpstream = vi.fn<typeof fetch>();
    const gateway = await startGateway({ requestBodyLimit: 256, fetch: fetchUpstream });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "chunked-ingress", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode: "native_responses", model: "model-a",
    });
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const request = requestHttp(`${gateway.baseUrl}/responses`, {
        method: "POST", headers: { authorization: `Bearer ${lease.token}`, "content-type": "application/json" },
      }, response => {
        response.resume();
        response.once("end", () => resolve(response.statusCode));
      });
      request.once("error", reject);
      request.write('{"model":"model-a","input":"');
      request.write("x".repeat(512));
      request.end('"}');
    });

    expect(status).toBe(413);
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it.each(["native_responses", "responses_tool_compat", "chat_completions_bridge"] as const)("prepares image inputs before forwarding through %s", async (protocolMode) => {
    const png = await sharp({ create: { width: 128, height: 128, channels: 3, background: "#abcdee" } }).png({ compressionLevel: 0 }).toBuffer();
    const image = { type: "input_image", image_url: `data:image/png;base64,${png.toString("base64")}`, detail: "original" };
    let wireBody = "";
    const gateway = await startGateway({ requestBodyLimit: 8 * 1024, incomingRequestBodyLimit: 128 * 1024, fetch: async (_url, init) => {
      wireBody = String(init?.body);
      return Response.json(protocolMode === "chat_completions_bridge"
        ? { id: "completion-images", choices: [{ message: { content: "Done." } }] }
        : { id: "resp-images", status: "completed", output: [] });
    } });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "image-protocol", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode, model: "model-a", supportsImageInput: true,
    });

    const response = await requestGateway(gateway, lease.token, { model: "model-a", input: [{ role: "user", content: [image, { type: "input_text", text: "Read this image." }] }] });

    expect(response.status).toBe(200);
    await response.text();
    expect(wireBody).toContain("data:image/webp;base64,");
    expect(wireBody).toContain("Read this image.");
    expect(Buffer.byteLength(wireBody)).toBeLessThanOrEqual(8 * 1024);
    expect(image.image_url).toMatch(/^data:image\/png;base64,/u);
  });

  it.each(["native_responses", "responses_tool_compat", "chat_completions_bridge"] as const)(
    "forwards a screenshot from parallel tool history without putting image data in tool text through %s",
    async (protocolMode) => {
      const png = await sharp({
        create: { width: 2, height: 2, channels: 3, background: "#abcdee" },
      }).png().toBuffer();
      const image = {
        type: "input_image",
        image_url: `data:image/png;base64,${png.toString("base64")}`,
        detail: "original",
      };
      const screenshotCall = {
        type: "custom_tool_call",
        name: "exec",
        call_id: "screenshot-call",
        input: "view screenshot",
      };
      const inspectCall = {
        type: "function_call",
        name: "inspect",
        call_id: "inspect-call",
        arguments: "{}",
      };
      const screenshotResult = {
        type: "custom_tool_call_output",
        call_id: screenshotCall.call_id,
        output: [{ type: "input_text", text: "Screenshot captured." }, image],
      };
      const inspectResult = {
        type: "function_call_output",
        call_id: inspectCall.call_id,
        output: "Inspection complete.",
      };
      const followUp = {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Use both results." }],
      };
      const input = [screenshotCall, inspectCall, screenshotResult, inspectResult, followUp];
      let wireBody: JsonObject = {};
      const gateway = await startGateway({ fetch: async (_url, init) => {
        wireBody = JSON.parse(String(init?.body));
        return Response.json(protocolMode === "chat_completions_bridge"
          ? { id: "completion-images", choices: [{ message: { content: "Done." } }] }
          : { id: "resp-images", status: "completed", output: [] });
      } });
      const lease = gateway.issueLease({
        ...leaseMetering, conversationId: "parallel-image-history", revision: 1,
        upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
        protocolMode, model: "model-a", supportsImageInput: true,
      });

      const response = await requestGateway(gateway, lease.token, {
        model: "model-a",
        tools: [{ type: "custom", name: "exec" }, { type: "function", name: "inspect" }],
        input,
      });
      expect(response.status).toBe(200);
      await response.text();

      if (protocolMode === "chat_completions_bridge") {
        expect(wireBody.messages).toMatchObject([
          { role: "assistant", tool_calls: [{ id: screenshotCall.call_id }, { id: inspectCall.call_id }] },
          { role: "tool", tool_call_id: screenshotCall.call_id, content: "Screenshot captured." },
          { role: "tool", tool_call_id: inspectCall.call_id, content: "Inspection complete." },
          { role: "user", content: [
            { type: "text", text: expect.stringContaining(screenshotCall.call_id) },
            { type: "image_url", image_url: { url: image.image_url } },
          ] },
          { role: "user", content: [{ type: "text", text: "Use both results." }] },
        ]);
      } else if (protocolMode === "responses_tool_compat") {
        expect(wireBody.input).toEqual([
          { type: "function_call", name: "exec", call_id: screenshotCall.call_id, arguments: '{"input":"view screenshot"}' },
          inspectCall,
          { ...screenshotResult, type: "function_call_output" },
          inspectResult,
          followUp,
        ]);
      } else {
        expect(wireBody.input).toEqual(input);
      }
    },
  );

  it("replaces image inputs with text before forwarding to a text-only model", async () => {
    const image = {
      type: "input_image",
      image_url: "data:image/png;base64,AAAA",
    };
    let wireBody = "";
    const gateway = await startGateway({ fetch: async (_url, init) => {
      wireBody = String(init?.body);
      return Response.json({ id: "resp-text-only", status: "completed", output: [] });
    } });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "text-only-image", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode: "native_responses", model: "model-a", supportsImageInput: false,
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: [
        { role: "user", content: [image, { type: "input_text", text: "Read this image." }] },
        {
          type: "function_call_output",
          call_id: "call-1",
          output: [{ type: "input_text", text: "Script completed" }, image],
        },
      ],
    });

    expect(response.status).toBe(200);
    await response.text();
    expect(wireBody).not.toContain("base64");
    expect(wireBody).toContain(modelImageOmittedPlaceholder);
    expect(wireBody).toContain("Read this image.");
  });

  it.each(["native_responses", "responses_tool_compat"] as const)("preserves WebSocket images for a model with undeclared capability and keeps the connection usable after invalid input in %s", async (protocolMode) => {
    const received: JsonObject[] = [];
    const upstream = await startWebSocketUpstream({ onConnection(socket) {
      socket.on("message", data => {
        received.push(parseWebSocketJson(data.toString()));
        socket.send(JSON.stringify({ type: "response.completed", response: { id: "resp-prepared-ws", status: "completed", output: [] } }));
      });
    } });
    const gateway = await startGateway({ requestBodyLimit: 8 * 1024, incomingRequestBodyLimit: 128 * 1024 });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "image-ws", revision: 1,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`, apiKey: "provider-key", protocolMode, model: "model-a",
    });
    const downstream = await connectGatewayWebSocket(gateway, lease.token);
    const send = (input: unknown, model = "model-a") => {
      const event = nextWebSocketJson(downstream.socket);
      downstream.socket.send(JSON.stringify({ type: "response.create", model, input }));
      return event;
    };
    const invalid = [{ role: "user", content: [{ type: "input_image", image_url: `data:image/png;base64,${"A".repeat(16 * 1024)}` }] }];
    expect(await send(invalid, "model-b")).toMatchObject({ type: "error", status: 403, error: { code: "model_not_authorized" } });
    expect(await send(invalid)).toMatchObject({ type: "error", status: 400, error: { code: "model_request_image_invalid" } });
    expect(await send([{ role: "user", content: [{ type: "input_text", text: "x".repeat(16 * 1024) }] }]))
      .toMatchObject({ type: "error", status: 413, error: { code: "request_body_too_large" } });
    expect(received).toHaveLength(0);

    const background = protocolMode === "native_responses" ? "#eeddaa" : "#deaadd";
    const png = await sharp({ create: { width: 128, height: 128, channels: 3, background } }).png({ compressionLevel: 0 }).toBuffer();
    const input = [{ role: "user", content: [{ type: "input_image", image_url: `data:image/png;base64,${png.toString("base64")}`, detail: "original" }] }];
    using encode = vi.spyOn(sharp.prototype, "webp").mockImplementationOnce(() => {
      throw new Error("timeout: 21% complete");
    });
    expect(await send(input)).toMatchObject({
      type: "error", status: 413, error: { code: "model_request_image_timeout", message: modelGatewayErrorMessages.model_request_image_timeout },
    });
    expect(received).toHaveLength(0);
    const result = await send(input);
    expect(encode).toHaveBeenCalledTimes(2);

    expect(result).toMatchObject({ type: "response.completed" });
    expect(received).toHaveLength(1);
    expect(received[0]?.input).toEqual([{ role: "user", content: [{ type: "input_image", image_url: expect.stringMatching(/^data:image\/webp;base64,/u), detail: "original" }] }]);
    await closeWebSocket(downstream.socket);
  });

  it("checks HTTP authorization before decoding images and redacts invalid-image failures", async () => {
    const { logger, logs } = createCapturingLogger();
    const fetchUpstream = vi.fn<typeof fetch>();
    const gateway = await startGateway({ logger, requestBodyLimit: 8 * 1024, incomingRequestBodyLimit: 128 * 1024, fetch: fetchUpstream });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "image-errors", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode: "native_responses", model: "model-a", supportsImageInput: true,
    });
    const secret = "private-image-diagnostic";
    const body = { model: "model-a", input: [{ type: "input_image", image_url: `data:image/png;base64,${Buffer.from(secret.repeat(1024)).toString("base64")}` }] };
    const unauthenticated = await requestGateway(gateway, "invalid-token", body);
    expect(unauthenticated.status).toBe(401);
    await unauthenticated.text();
    const unauthorized = await requestGateway(gateway, lease.token, { ...body, model: "model-b" });
    expect(unauthorized.status).toBe(403);
    await unauthorized.text();
    const invalid = await requestGateway(gateway, lease.token, body);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { code: "model_request_image_invalid" } });
    expect(fetchUpstream).not.toHaveBeenCalled();
    expect(JSON.stringify(logs)).not.toContain(secret);
    expect(JSON.stringify(logs)).not.toContain("data:image/");
  });

  it("reports a local image timeout over HTTP without leaking diagnostics or calling the provider", async () => {
    const { logger, logs } = createCapturingLogger();
    const fetchUpstream = vi.fn<typeof fetch>();
    const gateway = await startGateway({ logger, requestBodyLimit: 8192, incomingRequestBodyLimit: 128 * 1024, fetch: fetchUpstream });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "image-timeout", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode: "native_responses", model: "model-a",
    });
    const png = await sharp({ create: { width: 128, height: 128, channels: 3, background: "#cdfdaa" } }).png({ compressionLevel: 0 }).toBuffer();
    const image = { type: "input_image", image_url: `data:image/png;base64,${png.toString("base64")}` };
    using encode = vi.spyOn(sharp.prototype, "webp").mockImplementationOnce(() => {
      throw new Error("timeout: 23% complete\nprivate-image-diagnostic");
    });
    const response = await requestGateway(gateway, lease.token, { model: "model-a", input: [image] });
    expect(encode).toHaveBeenCalledOnce();
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({
      error: { type: "model_gateway_error", code: "model_request_image_timeout", message: modelGatewayErrorMessages.model_request_image_timeout },
    });
    expect(fetchUpstream).not.toHaveBeenCalled();
    expect(logs).toContainEqual(expect.objectContaining({
      conversationId: "image-timeout", failureCode: "model_request_image_timeout", requestId: expect.any(String),
    }));
    encode.mockImplementationOnce(() => { throw new Error("timeout: 23% complete"); });
    using validate = vi.spyOn(sharp.prototype, "raw").mockImplementationOnce(() => {
      throw new Error("timeout: 50% complete\nprivate-image-diagnostic");
    });
    const unverified = await requestGateway(gateway, lease.token, { model: "model-a", input: [image] });
    expect(validate).toHaveBeenCalledOnce();
    expect(unverified.status).toBe(422);
    expect(await unverified.json()).toMatchObject({ error: { code: "model_request_image_timeout" } });
    expect(fetchUpstream).not.toHaveBeenCalled();
    expect(JSON.stringify(logs)).not.toMatch(/private-image-diagnostic|data:image\//u);
  });

  // Three large HTTP requests exercise real native codecs under shared CI CPU load.
  it("forwards a 77-image history on a batch timeout and reuses completed work on subsequent requests", { timeout: 30_000 }, async () => {
    const { logger, logs } = createCapturingLogger();
    const input = [];
    // 49.47 MiB of distinct data URLs, with 57 above the per-image target.
    for (let index = 0; index < 77; index++) {
      const size = index < 48 ? 467 : index < 57 ? 466 : 160;
      const png = await sharp({
        create: { width: size, height: size, channels: 3, background: { r: index, g: 120, b: 50 } },
      }).png({ compressionLevel: 0 }).toBuffer();
      input.push({ type: "input_image", image_url: `data:image/png;base64,${png.toString("base64")}`, detail: "original" });
    }
    const body = { model: "model-a", input: [
      { type: "function_call_output", call_id: "history", output: input },
      { role: "user", content: [{ type: "input_text", text: "Continue." }] },
    ] };
    const forwarded: number[] = [];
    const gateway = await startGateway({ logger, fetch: async (_url, init) => {
      const wire = String(init?.body);
      expect(wire).toContain("Continue.");
      expect(wire).toContain('"call_id":"history"');
      expect(wire.match(/"detail":"original"/gu)).toHaveLength(77);
      expect(wire.match(/data:image\//gu)).toHaveLength(77);
      forwarded.push(wire.match(/data:image\/webp;/gu)?.length ?? 0);
      return Response.json({ id: "resp-continued", status: "completed", output: [] });
    } });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "image-history", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode: "native_responses", model: "model-a", supportsImageInput: true,
    });
    const now = vi.spyOn(performance, "now").mockReturnValue(1);
    const codec: Sharp = sharp.prototype;
    const webp = codec.webp;
    using encode = vi.spyOn(codec, "webp").mockImplementationOnce(function (this: Sharp, options) {
      now.mockReturnValue(30_561);
      return webp.call(this, options);
    });
    try {
      const first = await requestGateway(gateway, lease.token, body);
      expect(first.status).toBe(200);
      await first.text();
    } finally {
      now.mockRestore();
    }
    expect(logs).toContainEqual(expect.objectContaining({
      conversationId: "image-history", timedOutImages: 56, requestId: expect.any(String),
    }));
    expect(JSON.stringify(logs)).not.toContain("data:image/");
    for (let continuation = 0; continuation < 2; continuation++) {
      const response = await requestGateway(gateway, lease.token, body);
      expect(response.status).toBe(200);
      await response.text();
    }
    expect(forwarded).toEqual([1, 57, 57]);
    expect(encode).toHaveBeenCalledTimes(57);
    expect(input.every(part => part.image_url.startsWith("data:image/png;"))).toBe(true);
  });

  it("continues a history containing four original-size images larger than 32 MiB for a model with undeclared capability", async () => {
    const png = await sharp({
      create: { width: 1536, height: 1536, channels: 3, background: "#e8ddd0" },
    }).png({ compressionLevel: 0 }).toBuffer();
    const imageUrl = `data:image/png;base64,${png.toString("base64")}`;
    const input = [
      ...Array.from({ length: 4 }, (_, index) => ({
        type: "function_call_output",
        call_id: `view-image-${index}`,
        output: [
          { type: "input_text", text: `Original image ${index}` },
          { type: "input_image", image_url: imageUrl, detail: "original" },
        ],
      })),
      { role: "user", content: [{ type: "input_text", text: "Continue with the existing files." }] },
    ];
    let forwarded: JsonObject | undefined;
    const fetchUpstream = vi.fn<typeof fetch>(async (_url, init) => {
      expect(Buffer.byteLength(String(init?.body))).toBeLessThan(32 * 1024 * 1024);
      forwarded = JSON.parse(String(init?.body));
      return Response.json({ id: "resp-images", status: "completed", output: [] });
    });
    const gateway = await startGateway({ fetch: fetchUpstream });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "old-image-history", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode: "native_responses", model: "model-a",
    });
    const body = { model: "model-a", input };
    expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(32 * 1024 * 1024);
    using encode = vi.spyOn(sharp.prototype, "webp");

    for (let continuation = 0; continuation < 2; continuation += 1) {
      const response = await requestGateway(gateway, lease.token, body);
      expect(response.status).toBe(200);
      await response.text();
    }

    expect(fetchUpstream).toHaveBeenCalledTimes(2);
    expect(encode).toHaveBeenCalledOnce();
    expect(forwarded?.input).toEqual([
      ...Array.from({ length: 4 }, (_, index) => ({
        type: "function_call_output", call_id: `view-image-${index}`,
        output: [
          { type: "input_text", text: `Original image ${index}` },
          { type: "input_image", image_url: expect.stringMatching(/^data:image\/webp;base64,/u), detail: "original" },
        ],
      })),
      input[4],
    ]);
    expect(body.input[0]).toMatchObject({
      output: [{ type: "input_text" }, { image_url: imageUrl }],
    });
  });

  it("binds extraction WebSockets to the dedicated channel and rejects ordinary requests on that socket", async () => {
    const received: JsonObject[] = [];
    const captures: RunnerMemoryUsageCapture[] = [];
    const memoryUpstream = await startWebSocketUpstream({
      onConnection(socket, request) {
        expect(request.headers.authorization).toBe("Bearer memory-key");
        socket.on("message", (data) => {
          received.push(parseWebSocketJson(data.toString()));
          socket.send(JSON.stringify({ type: "response.completed", response: { id: "resp-memory-ws", status: "completed", output: [], usage: { input_tokens: 20, output_tokens: 5 } } }));
        });
      },
    });
    const gateway = await startGateway({ onMemoryUsage: async (capture) => { captures.push(capture); } });
    const lease = gateway.issueLease({ ...leaseMetering, conversationId: "memory-ws", revision: 1, upstreamBaseUrl: "https://task.example/v1", apiKey: "task-key", protocolMode: "native_responses", model: "task-model",
      supportsImageInput: true,
      memoryExtraction: { model: "memory-model", reasoningEffort: "low", baseUrl: `${memoryUpstream.baseUrl}/v1`, apiKey: "memory-key", protocolMode: "native_responses", pricing: leaseMetering.pricing, supportsImageInput: false },
    });
    const metadata = { "x-codex-turn-metadata": '{"request_kind":"memory"}' };
    const downstream = await connectGatewayWebSocket(gateway, lease.token, metadata);
    const completion = nextWebSocketJson(downstream.socket);
    const historicalImage = { type: "input_image", image_url: "data:image/png;base64,AAAA" };
    downstream.socket.send(JSON.stringify({
      type: "response.create", model: "memory-model",
      input: [{ role: "user", content: [historicalImage] }],
      reasoning: { effort: "high" }, client_metadata: metadata,
    }));
    await completion;
    await vi.waitFor(() => expect(captures).toHaveLength(1));
    expect(received).toEqual([expect.objectContaining({
      model: "memory-model", reasoning: { effort: "low" },
      input: [{ role: "user", content: [{ type: "input_text", text: modelImageOmittedPlaceholder }] }],
    })]);
    expect(captures[0]).toMatchObject({ operation: "extract", model: "memory-model" });
    const denied = nextWebSocketJson(downstream.socket);
    downstream.socket.send(JSON.stringify({ type: "response.create", model: "memory-model", input: "ordinary" }));
    expect(await denied).toMatchObject({ type: "error", error: { code: "model_not_authorized" } });
    expect(received).toHaveLength(1);
    await closeWebSocket(downstream.socket);
  });

  it.each(["native_responses", "responses_tool_compat", "chat_completions_bridge"] as const)("routes only extraction to its configured %s channel with minimum reasoning and exact pricing", async (protocolMode) => {
    const received: Array<{ url: string; body: JsonObject; authorization: string | null }> = [];
    const captures: RunnerMemoryUsageCapture[] = [];
    const gateway = await startGateway({
      onMemoryUsage: async (capture) => { captures.push(capture); },
      fetch: async (url, init) => {
        received.push({ url: String(url), body: JSON.parse(String(init?.body)), authorization: new Headers(init?.headers).get("authorization") });
        return Response.json(protocolMode === "chat_completions_bridge" && String(url).includes("memory.example")
          ? { choices: [{ message: { content: '{"memory":"saved"}' } }], usage: { prompt_tokens: 20, completion_tokens: 5 } }
          : { id: "resp-memory", status: "completed", output: [], usage: { input_tokens: 20, output_tokens: 5 } });
      },
    });
    const pricing = { input_price_per_million: "0.2", cached_input_price_per_million: "0.02", output_price_per_million: "0.5" };
    const lease = gateway.issueLease({ ...leaseMetering, conversationId: "memory-routing", revision: 1, upstreamBaseUrl: "https://task.example/v1", apiKey: "task-key", protocolMode: "native_responses", model: "task-model",
      memoryExtraction: { model: "memory-model", reasoningEffort: "minimal", baseUrl: "https://memory.example/v1", apiKey: "memory-key", protocolMode, pricing },
    });
    expect((await requestGateway(gateway, lease.token, { model: "memory-model", input: "history" })).status).toBe(403);
    const format = { type: "json_schema", name: "memory", strict: true, schema: { type: "object", properties: { memory: { type: "string" } }, required: ["memory"], additionalProperties: false } };
    const memoryResponse = await requestGateway(gateway, lease.token, { model: "memory-model", input: "history", reasoning: { effort: "high" }, text: { format } }, { "x-codex-turn-metadata": '{"request_kind":"memory"}' });
    expect(memoryResponse.status).toBe(200);
    await memoryResponse.text();
    expect(received[0]).toMatchObject({ url: `https://memory.example/v1/${protocolMode === "chat_completions_bridge" ? "chat/completions" : "responses"}`, authorization: "Bearer memory-key" });
    expect(received[0]?.body).toMatchObject(protocolMode === "chat_completions_bridge"
      ? { reasoning_effort: "minimal", response_format: { type: "json_schema", json_schema: { strict: true, schema: format.schema } } }
      : { reasoning: { effort: "minimal" }, text: { format } });
    expect(captures).toEqual([expect.objectContaining({ model: "memory-model", pricing, operation: "extract", owner_id: leaseMetering.ownerId })]);
    await requestGateway(gateway, lease.token, { model: "task-model", input: "answer", reasoning: { effort: "high" } });
    expect(received[1]).toMatchObject({ url: "https://task.example/v1/responses", authorization: "Bearer task-key", body: { reasoning: { effort: "high" } } });
    await requestGateway(gateway, lease.token, { model: "task-model", input: "consolidate", reasoning: { effort: "medium" } }, { "x-openai-subagent": "memory_consolidation" });
    expect(received[2]).toMatchObject({ url: "https://task.example/v1/responses", authorization: "Bearer task-key", body: { model: "task-model", reasoning: { effort: "medium" } } });
    expect(captures[1]).toMatchObject({ model: "task-model", pricing: leaseMetering.pricing, operation: "consolidate" });
  });

  it("lowers extraction effort when it uses the task model without changing ordinary requests", async () => {
    const received: JsonObject[] = [];
    const gateway = await startGateway({
      fetch: async (_url, init) => {
        received.push(JSON.parse(String(init?.body)));
        return Response.json({ id: "resp-same-model", status: "completed", output: [] });
      },
    });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "memory-fallback",
      revision: 1,
      upstreamBaseUrl: "https://task.example/v1",
      apiKey: "task-key",
      protocolMode: "native_responses",
      model: "task-model",
      memoryExtraction: {
        model: "task-model",
        reasoningEffort: "low",
        baseUrl: "https://task.example/v1",
        apiKey: "task-key",
        protocolMode: "native_responses",
        pricing: leaseMetering.pricing,
      },
    });
    const body = { model: "task-model", input: "history", reasoning: { effort: "high", summary: "auto" } };
    expect((await requestGateway(gateway, lease.token, body, { "x-codex-turn-metadata": '{"request_kind":"memory"}' })).status).toBe(200);
    expect((await requestGateway(gateway, lease.token, body)).status).toBe(200);
    expect(received).toEqual([
      { ...body, reasoning: { effort: "low", summary: "auto" } },
      body,
    ]);
  });

  it("records correlated first-text latency while forwarding native bytes unchanged", async () => {
    const { logger, logs } = createCapturingLogger();
    const bytes = 'data: {"type":"response.created"}\n\ndata: {"type":"response.output_text.delta","delta":"private answer"}\n\n';
    const gateway = await startGateway({ logger, fetch: async () => new Response(bytes, { headers: { "content-type": "text/event-stream" } }) });
    const lease = gateway.issueLease({ ...leaseMetering, conversationId: "latency-task", revision: 1, upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "private-key", protocolMode: "native_responses", model: "model-a" });
    lease.setTurnCorrelation({ turnId: "latency-turn", codexTurnId: "native-turn", modelTransitionNonce: null });
    const response = await requestGateway(gateway, lease.token, { model: "model-a", input: "private question", stream: true });
    expect(await response.text()).toBe(bytes);
    const samples = logs.filter(log => log.msg === "model upstream latency");
    expect(samples.map(sample => sample.stage)).toEqual(["upstream_headers", "upstream_first_byte", "upstream_first_text", "upstream_end"]);
    expect(samples.every(sample => sample.turnId === "latency-turn" && sample.conversationId === "latency-task" && sample.upstreamStreaming === true)).toBe(true);
    expect(JSON.stringify(samples)).not.toContain("private");
  });
  it("forwards native Responses without exposing the upstream key", async () => {
    const received: Array<{
      path: string;
      authorization: string | undefined;
      body: JsonObject;
    }> = [];
    const upstream = await startUpstream(async (request, response) => {
      received.push({
        path: request.url ?? "",
        authorization: request.headers.authorization,
        body: await readJson(request),
      });
      writeJson(response, 200, {
        id: "resp-native",
        object: "response",
        status: "completed",
        output: [],
      });
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-native",
      revision: 3,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "native-provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: "hello",
      stream: false,
      tools: [{ type: "namespace", name: "unchanged" }],
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: "resp-native" });
    expect(received).toEqual([
      {
        path: "/v1/responses",
        authorization: "Bearer native-provider-secret",
        body: {
          model: "model-a",
          input: "hello",
          stream: false,
          tools: [{ type: "namespace", name: "unchanged" }],
        },
      },
    ]);

    lease.release();
    const revoked = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: "hello",
    });
    expect(revoked.status).toBe(401);
    expect(await revoked.text()).not.toContain("native-provider-secret");
    expect(received).toHaveLength(1);
  });

  it("routes manual and automatic model-switch compaction to the exact source channel over HTTP", async () => {
    const primaryReceived: JsonObject[] = [];
    const sourceReceived: Array<{
      authorization: string | undefined;
      body: JsonObject;
    }> = [];
    const primaryUpstream = await startUpstream(async (request, response) => {
      primaryReceived.push(await readJson(request));
      writeJson(response, 200, {
        id: `resp-primary-${primaryReceived.length}`,
        object: "response",
        status: "completed",
        output: [],
      });
    });
    const sourceUpstream = await startUpstream(async (request, response) => {
      sourceReceived.push({
        authorization: request.headers.authorization,
        body: await readJson(request),
      });
      writeJson(response, 200, {
        id: `resp-source-${sourceReceived.length}`,
        object: "response",
        status: "completed",
        output: [],
      });
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-model-transition-http",
      revision: 31,
      upstreamBaseUrl: `${primaryUpstream.baseUrl}/v1`,
      apiKey: "qwen-target-provider-secret",
      protocolMode: "native_responses",
      model: "model-c",
      supportsImageInput: false,
    });
    const nonce = "transition-nonce-http";
    const trustedMetadata = modelTransitionMetadata(nonce);
    const historicalImage = { type: "input_image", image_url: "data:image/png;base64,AAAA" };
    const oldInput = [{
      role: "user",
      content: [{ type: "input_text", text: "compact prior context" }, historicalImage],
    }];
    const compactRequest = (model: string, metadata = trustedMetadata) => ({
      model,
      input: oldInput,
      stream: false,
      client_metadata: { "x-codex-turn-metadata": metadata },
    });
    lease.setModelTransition(
      {
        revision: 30,
        upstreamBaseUrl: `${sourceUpstream.baseUrl}/v1`,
        apiKey: "gpt-source-provider-secret",
        protocolMode: "native_responses",
        model: "model-a",
        pricing: leaseMetering.pricing,
      },
      nonce,
    );

    expect(
      (await requestGateway(
        gateway,
        lease.token,
        compactRequest("model-a", manualModelTransitionMetadata()),
      )).status,
    ).toBe(403);
    lease.setManualModelTransitionCompaction(true);
    expect(
      (await requestGateway(gateway, lease.token, {
        model: "model-a",
        input: "ordinary old-model request",
      })).status,
    ).toBe(403);
    const manualMetadata = manualModelTransitionMetadata();
    expect(
      (await requestGateway(
        gateway,
        lease.token,
        compactRequest("model-a", manualMetadata),
        { "x-codex-turn-metadata": manualMetadata },
      )).status,
    ).toBe(200);
    lease.setManualModelTransitionCompaction(false);

    expect(
      (await requestGateway(
        gateway,
        lease.token,
        compactRequest("model-a"),
      )).status,
    ).toBe(403);
    lease.setTurnCorrelation({
      turnId: "turn-transition-http",
      codexTurnId: null,
      modelTransitionNonce: nonce,
    });

    const rejectedMetadata = [
      "{",
      modelTransitionMetadata(nonce, { phase: "mid_turn" }),
      modelTransitionMetadata(nonce, { reason: "context_limit" }),
      modelTransitionMetadata("wrong-nonce"),
      modelTransitionMetadata(null),
    ];
    for (const metadata of rejectedMetadata) {
      expect(
        (await requestGateway(
          gateway,
          lease.token,
          compactRequest("model-a", metadata),
        )).status,
      ).toBe(403);
    }
    expect(
      (await requestGateway(
        gateway,
        lease.token,
        { model: "model-a", input: "header-only metadata" },
        { "x-codex-turn-metadata": trustedMetadata },
      )).status,
    ).toBe(403);
    expect(
      (await requestGateway(
        gateway,
        lease.token,
        compactRequest("model-a"),
        {
          "x-codex-turn-metadata": modelTransitionMetadata(nonce, {
            reason: "model_downshift",
          }),
        },
      )).status,
    ).toBe(403);

    expect(
      (await requestGateway(gateway, lease.token, {
        model: "model-c",
        input: "primary model prewarm",
      })).status,
    ).toBe(200);
    expect(
      (await requestGateway(
        gateway,
        lease.token,
        compactRequest("model-a"),
        { "x-codex-turn-metadata": trustedMetadata },
      )).status,
    ).toBe(200);
    expect(
      (await requestGateway(
        gateway,
        lease.token,
        compactRequest("model-b"),
      )).status,
    ).toBe(403);
    expect(primaryReceived.map((body) => body.model)).toEqual(["model-c"]);
    expect(sourceReceived).toEqual([
      {
        authorization: "Bearer gpt-source-provider-secret",
        body: expect.objectContaining({ model: "model-a", input: oldInput }),
      },
      {
        authorization: "Bearer gpt-source-provider-secret",
        body: expect.objectContaining({ model: "model-a", input: oldInput }),
      },
    ]);

    lease.setModelTransition(null, null);
    expect(
      (await requestGateway(
        gateway,
        lease.token,
        compactRequest("model-a"),
      )).status,
    ).toBe(403);
    expect(sourceReceived).toHaveLength(2);
  });

  it.each(["native_responses", "responses_tool_compat"] as const)(
    "relays a single native interrupt for this socket's response, including a racing completion in %s", async (protocolMode) => {
      const received: JsonObject[] = [];
      let completeResponse: () => void = () => { throw new Error("missing response"); };
      let sequence = 0;
      const upstream = await startWebSocketUpstream({ onConnection(socket) {
        socket.on("message", data => {
          const message = parseWebSocketJson(data.toString());
          received.push(message);
          if (message.type === "response.interrupt") {
            socket.send(JSON.stringify({ type: "response.interrupt.accepted", response_id: message.response_id }));
            return;
          }
          const id = `resp-${++sequence}`;
          completeResponse = () => socket.send(JSON.stringify({
            type: "response.completed", response: { id, status: "completed", output: [] },
          }));
          socket.send(JSON.stringify({ type: "response.created", response: { id, status: "in_progress" } }));
        });
      } });
      const gateway = await startGateway();
      const lease = gateway.issueLease({
        ...leaseMetering, conversationId: "interrupt-ws", revision: 1,
        upstreamBaseUrl: `${upstream.baseUrl}/v1`, apiKey: "provider-key", protocolMode, model: "model-a",
      });
      const { socket } = await connectGatewayWebSocket(gateway, lease.token);
      const send = (body: JsonObject) => {
        const result = nextWebSocketJson(socket);
        socket.send(JSON.stringify(body));
        return result;
      };
      const finish = async () => {
        const result = nextWebSocketJson(socket);
        completeResponse();
        expect(await result).toMatchObject({ type: "response.completed" });
      };
      const create = { type: "response.create", model: "model-a", input: "continue" };
      const interrupt = { type: "response.interrupt", response_id: "resp-1", mode: "discard_partial_items" };
      expect(await send(interrupt)).toMatchObject({ type: "error" });
      expect(await send(create)).toMatchObject({ type: "response.created" });
      expect(await send({ ...interrupt, response_id: "another-session" })).toMatchObject({ type: "error" });
      expect(await send({ ...interrupt, mode: "unknown" })).toMatchObject({ type: "error" });
      expect(await send({ ...interrupt, input: "unapproved" })).toMatchObject({ type: "error" });
      expect(received).toHaveLength(1);
      expect(await send(interrupt)).toEqual({ type: "response.interrupt.accepted", response_id: "resp-1" });
      expect(await send(interrupt)).toMatchObject({ type: "error" });
      expect(await send(create)).toMatchObject({ type: "error", status: 409 });
      await finish();
      expect(await send(create)).toMatchObject({ type: "response.created" });
      await finish();
      const late = { ...interrupt, response_id: "resp-2" };
      expect(await send(late)).toEqual({ type: "response.interrupt.accepted", response_id: "resp-2" });
      expect(await send(create)).toMatchObject({ type: "response.created" });
      await finish();
      expect(await send(create)).toMatchObject({ type: "response.created" });
      expect(await send({ ...interrupt, response_id: "resp-3" })).toMatchObject({ type: "error" });
      expect(received.map(frame => frame.type)).toEqual([
        "response.create", "response.interrupt", "response.create", "response.interrupt",
        "response.create", "response.create",
      ]);
      expect(received[1]).toEqual(interrupt);
      await finish();
      await closeWebSocket(socket);
    },
  );

  it("bridges sequential native Responses over one WebSocket with provider credentials and safe response headers", async () => {
    const upstreamRequests: IncomingMessage[] = [];
    const upstreamMessages: JsonObject[] = [];
    let upstreamConnectionCount = 0;
    const upstream = await startWebSocketUpstream({
      responseHeaders: {
        "openai-model": "model-a",
        "x-codex-turn-state": "turn-state-1",
        "x-models-etag": "models-etag-1",
        "x-provider-private-secret": "must-not-be-forwarded",
        "x-reasoning-included": "true",
        "x-request-id": "provider-ws-request-1",
      },
      onConnection(socket, request) {
        upstreamConnectionCount += 1;
        upstreamRequests.push(request);
        socket.on("message", (data, isBinary) => {
          expect(isBinary).toBe(false);
          const message = parseWebSocketJson(data.toString());
          upstreamMessages.push(message);
          socket.send(
            JSON.stringify({
              type: "response.completed",
              response: {
                id: `resp-native-ws-${upstreamMessages.length}`,
                object: "response",
                status: "completed",
                output: [],
              },
            }),
          );
        });
      },
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-native-ws",
      revision: 13,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "native-ws-provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });

    const downstream = await connectGatewayWebSocket(gateway, lease.token);

    expect(upstreamConnectionCount).toBe(1);
    expect(upstreamRequests).toHaveLength(1);
    expect(upstreamRequests[0]?.url).toBe("/v1/responses");
    expect(upstreamRequests[0]?.headers.authorization).toBe(
      "Bearer native-ws-provider-secret",
    );
    expect(upstreamRequests[0]?.headers.authorization).not.toBe(
      `Bearer ${lease.token}`,
    );
    expect(upstreamRequests[0]?.headers["openai-beta"]).toBe(
      "responses_websockets=2026-02-06",
    );
    expect(downstream.response.headers["openai-model"]).toBe("model-a");
    expect(downstream.response.headers["x-codex-turn-state"]).toBe(
      "turn-state-1",
    );
    expect(downstream.response.headers["x-models-etag"]).toBe("models-etag-1");
    expect(downstream.response.headers["x-reasoning-included"]).toBe("true");
    expect(downstream.response.headers["x-request-id"]).toBe(
      "provider-ws-request-1",
    );
    expect(
      downstream.response.headers["x-provider-private-secret"],
    ).toBeUndefined();

    const firstResponse = nextWebSocketJson(downstream.socket);
    downstream.socket.send(
      JSON.stringify({
        type: "response.create",
        model: "model-a",
        input: "warm the connection",
        generate: false,
      }),
    );
    expect(await firstResponse).toMatchObject({
      type: "response.completed",
      response: { id: "resp-native-ws-1" },
    });

    const secondResponse = nextWebSocketJson(downstream.socket);
    downstream.socket.send(
      JSON.stringify({
        type: "response.create",
        model: "model-a",
        input: "actual request",
        previous_response_id: "resp-native-ws-1",
      }),
    );
    expect(await secondResponse).toMatchObject({
      type: "response.completed",
      response: { id: "resp-native-ws-2" },
    });
    expect(upstreamConnectionCount).toBe(1);
    expect(upstreamMessages).toEqual([
      {
        type: "response.create",
        model: "model-a",
        input: "warm the connection",
        generate: false,
      },
      {
        type: "response.create",
        model: "model-a",
        input: "actual request",
        previous_response_id: "resp-native-ws-1",
      },
    ]);

    await closeWebSocket(downstream.socket);
  });

  it("delivers the final upstream frame before propagating an immediate close", async () => {
    const upstream = await startWebSocketUpstream({
      onConnection(socket) {
        socket.on("message", () => {
          socket.send(
            JSON.stringify({
              type: "response.completed",
              response: {
                id: "resp-close-after-completion",
                object: "response",
                status: "completed",
                output: [],
              },
            }),
          );
          socket.close();
        });
      },
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-final-frame-close",
      revision: 25,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "final-frame-provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });
    const downstream = await connectGatewayWebSocket(gateway, lease.token);
    const completed = nextWebSocketJson(downstream.socket);
    const closed = webSocketClosed(downstream.socket);

    downstream.socket.send(
      JSON.stringify({
        type: "response.create",
        model: "model-a",
        input: "close immediately after completion",
      }),
    );

    expect(await completed).toMatchObject({
      type: "response.completed",
      response: { id: "resp-close-after-completion" },
    });
    await closed;
  });

  it("returns 426 when the provider rejects WebSocket Upgrade and keeps the lease usable for HTTP", async () => {
    let upstreamUpgradeCount = 0;
    let upstreamHttpCount = 0;
    const upstream = await startWebSocketUpstream({
      rejectUpgradeStatus: 503,
      onUpgrade() {
        upstreamUpgradeCount += 1;
      },
      async onHttpRequest(request, response) {
        upstreamHttpCount += 1;
        expect(request.url).toBe("/v1/responses");
        expect(request.headers.authorization).toBe(
          "Bearer fallback-provider-secret",
        );
        expect(await readJson(request)).toMatchObject({
          model: "model-a",
          input: "fallback over http",
        });
        writeJson(response, 200, {
          id: "resp-http-fallback",
          object: "response",
          status: "completed",
          output: [],
        });
      },
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-ws-fallback",
      revision: 14,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "fallback-provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });

    expect(await rejectedWebSocketStatus(gateway, lease.token)).toBe(426);
    expect(upstreamUpgradeCount).toBe(1);

    const fallback = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: "fallback over http",
      stream: false,
    });
    expect(fallback.status).toBe(200);
    expect(await fallback.json()).toMatchObject({ id: "resp-http-fallback" });
    expect(upstreamHttpCount).toBe(1);
  });

  it("uses HTTP_PROXY for both provider WebSocket and HTTP requests", async () => {
    let upstreamWebSocketMessages = 0;
    let upstreamHttpRequests = 0;
    const upstream = await startWebSocketUpstream({
      onConnection(socket) {
        socket.on("message", () => {
          upstreamWebSocketMessages += 1;
          socket.send(
            JSON.stringify({
              type: "response.completed",
              response: {
                id: "resp-proxied-ws",
                object: "response",
                status: "completed",
                output: [],
              },
            }),
          );
        });
      },
      async onHttpRequest(request, response) {
        upstreamHttpRequests += 1;
        await readJson(request);
        writeJson(response, 200, {
          id: "resp-proxied-http",
          object: "response",
          status: "completed",
          output: [],
        });
      },
    });
    const proxy = await startForwardProxy(upstream.baseUrl);
    const restoreProxyEnvironment = setProxyEnvironment(proxy.baseUrl);
    try {
      const gateway = await startGateway();
      const lease = gateway.issueLease({
        ...leaseMetering,
        conversationId: "conversation-proxied-transport",
        revision: 23,
        upstreamBaseUrl: `${upstream.baseUrl}/v1`,
        apiKey: "proxied-provider-secret",
        protocolMode: "native_responses",
        model: "model-a",
      });
      const downstream = await connectGatewayWebSocket(gateway, lease.token);
      const completed = nextWebSocketJson(downstream.socket);
      downstream.socket.send(
        JSON.stringify({
          type: "response.create",
          model: "model-a",
          input: "over websocket proxy",
        }),
      );
      expect(await completed).toMatchObject({
        type: "response.completed",
        response: { id: "resp-proxied-ws" },
      });
      await closeWebSocket(downstream.socket);

      const response = await requestGateway(gateway, lease.token, {
        model: "model-a",
        input: "over http proxy",
        stream: false,
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: "resp-proxied-http" });
      expect(proxy.httpRequests + proxy.upgradeRequests).toBe(2);
      expect(upstreamWebSocketMessages).toBe(1);
      expect(upstreamHttpRequests).toBe(1);

      const proxiedRequestCount = proxy.httpRequests + proxy.upgradeRequests;
      process.env.NO_PROXY = "127.0.0.1";
      const bypassGateway = await startGateway();
      const bypassLease = bypassGateway.issueLease({
        ...leaseMetering,
        conversationId: "conversation-no-proxy-transport",
        revision: 24,
        upstreamBaseUrl: `${upstream.baseUrl}/v1`,
        apiKey: "no-proxy-provider-secret",
        protocolMode: "native_responses",
        model: "model-a",
      });
      const bypassDownstream = await connectGatewayWebSocket(
        bypassGateway,
        bypassLease.token,
      );
      const bypassCompleted = nextWebSocketJson(bypassDownstream.socket);
      bypassDownstream.socket.send(
        JSON.stringify({
          type: "response.create",
          model: "model-a",
          input: "bypass websocket proxy",
        }),
      );
      await bypassCompleted;
      await closeWebSocket(bypassDownstream.socket);
      const bypassResponse = await requestGateway(
        bypassGateway,
        bypassLease.token,
        { model: "model-a", input: "bypass http proxy", stream: false },
      );
      expect(bypassResponse.status).toBe(200);
      await bypassResponse.body?.cancel();
      expect(proxy.httpRequests + proxy.upgradeRequests).toBe(
        proxiedRequestCount,
      );
    } finally {
      restoreProxyEnvironment();
    }
  });

  it("preserves an upstream WebSocket authentication failure instead of triggering transport fallback", async () => {
    const upstream = await startWebSocketUpstream({
      rejectUpgradeStatus: 401,
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-ws-provider-auth",
      revision: 20,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "rejected-provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });

    expect(await rejectedWebSocketStatus(gateway, lease.token)).toBe(401);
  });

  it.each([true, false])("rewrites WebSocket additional_tools with top-level tools present: %s", async (includeTopLevelTools) => {
    let upstreamRequest: JsonObject | undefined;
    const upstream = await startWebSocketUpstream({
      onConnection(socket) {
        socket.on("message", (data) => {
          upstreamRequest = parseWebSocketJson(data.toString());
          const tools = Array.isArray(upstreamRequest.tools)
            ? upstreamRequest.tools
            : [];
          const namespaceTool = tools.find(
            (tool) =>
              isRecord(tool) &&
              tool.type === "function" &&
              tool.description === "Read a workspace file",
          );
          const aliasedName =
            isRecord(namespaceTool) && typeof namespaceTool.name === "string"
              ? namespaceTool.name
              : "missing_translated_namespace_tool";
          socket.send(
            JSON.stringify({
              type: "response.completed",
              response: {
                id: "resp-compat-ws",
                object: "response",
                status: "completed",
                model: "model-a",
                output: [
                  {
                    id: "item-namespace-ws",
                    type: "function_call",
                    status: "completed",
                    call_id: "call-namespace-ws",
                    name: aliasedName,
                    arguments: '{"path":"README.md"}',
                  },
                ],
              },
            }),
          );
        });
      },
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-compat-ws",
      revision: 15,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "compat-ws-provider-secret",
      protocolMode: "responses_tool_compat",
      model: "model-a",
    });
    const downstream = await connectGatewayWebSocket(gateway, lease.token);

    const completedEvent = nextWebSocketJson(downstream.socket);
    downstream.socket.send(
      JSON.stringify({
        type: "response.create",
        model: "model-a",
        input: [
          {
            type: "additional_tools",
            role: "developer",
            tools: [
              {
                type: "namespace",
                name: "mcp__workspace",
                tools: [
                  {
                    name: "read_file",
                    description: "Read a workspace file",
                    parameters: {
                      type: "object",
                      properties: { path: { type: "string" } },
                      required: ["path"],
                    },
                  },
                ],
              },
            ],
          },
          { type: "message", role: "user", content: "read it" },
        ],
        ...(includeTopLevelTools
          ? { tools: [{ type: "custom", name: "apply_patch" }] }
          : {}),
      }),
    );

    expect(await completedEvent).toMatchObject({
      type: "response.completed",
      response: {
        output: [
          {
            type: "function_call",
            namespace: "mcp__workspace",
            name: "read_file",
            arguments: '{"path":"README.md"}',
          },
        ],
      },
    });
    expect(upstreamRequest?.type).toBe("response.create");
    expect(upstreamRequest?.input).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "additional_tools" }),
      ]),
    );
    expect(upstreamRequest?.tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "function",
          description: "Read a workspace file",
        }),
        ...(includeTopLevelTools
          ? [expect.objectContaining({ type: "function", name: "apply_patch" })]
          : []),
      ]),
    );

    await closeWebSocket(downstream.socket);
  });

  it("retains tool aliases for incremental WebSocket responses after a non-generating warmup, but isolates new roots and sockets", async () => {
    const requests: JsonObject[] = [];
    let alias = "missing_tool";
    const upstream = await startWebSocketUpstream({
      onConnection(socket) {
        socket.on("message", (data) => {
          const request = parseWebSocketJson(data.toString());
          requests.push(request);
          const tool = Array.isArray(request.tools) ? request.tools[0] : null;
          if (isRecord(tool) && typeof tool.name === "string") alias = tool.name;
          socket.send(JSON.stringify({
            type: "response.completed",
            response: {
              id: `resp-${requests.length}`,
              status: "completed",
              output: request.generate === false ? [] : [{
                type: "function_call", id: "reused-item-id", call_id: "call-1",
                name: alias, arguments: JSON.stringify({ input: "text(1)" }),
              }],
            },
          }));
        });
      },
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "conversation-ws-incremental", revision: 1,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`, apiKey: "test-provider-key",
      protocolMode: "responses_tool_compat", model: "model-a",
    });
    const downstream = await connectGatewayWebSocket(gateway, lease.token);
    const send = async (socket: WebSocket, body: JsonObject) => {
      const result = nextWebSocketJson(socket);
      socket.send(JSON.stringify({ type: "response.create", model: "model-a", input: [], ...body }));
      return result;
    };
    await send(downstream.socket, {
      generate: false,
      input: [{ type: "additional_tools", role: "developer", tools: [{ type: "custom", name: "exec" }] }],
    });
    for (const previousResponseId of ["resp-1", "resp-2", "resp-1"]) {
      expect(await send(downstream.socket, { previous_response_id: previousResponseId })).toMatchObject({
        response: { output: [{ type: "custom_tool_call", name: "exec", input: "text(1)" }] },
      });
    }
    expect(requests[0]?.tools).toMatchObject([{ type: "function", name: "exec" }]);
    expect(requests[1]).not.toHaveProperty("tools");
    expect(await send(downstream.socket, {})).toMatchObject({
      response: { output: [{ type: "function_call" }] },
    });
    const other = await connectGatewayWebSocket(gateway, lease.token);
    expect(await send(other.socket, { previous_response_id: "resp-1" })).toMatchObject({
      response: { output: [{ type: "function_call" }] },
    });
    await closeWebSocket(other.socket);
    await closeWebSocket(downstream.socket);
  });

  it("estimates WebSocket memory usage only on missing provider usage without counting inline bytes", async () => {
    const url = await noisePng(640, 496);
    const inputs: JsonObject[] = [];
    const upstream = await startWebSocketUpstream({
      onConnection(socket) {
        socket.on("message", data => {
          inputs.push(parseWebSocketJson(data.toString()));
          socket.send(JSON.stringify({ type: "response.completed", response: {
            id: "resp-memory", status: "completed", output: [{ type: "output_image", image_url: url }],
          } }));
        });
      },
    });
    const captures: RunnerMemoryUsageCapture[] = [];
    const gateway = await startGateway({ onMemoryUsage: async capture => { captures.push(capture); } });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "ws-image", revision: 1, upstreamBaseUrl: upstream.baseUrl + "/v1",
      apiKey: "fixture", protocolMode: "responses_tool_compat", model: "generic-vision",
    });
    const downstream = await connectGatewayWebSocket(gateway, lease.token);
    const event = nextWebSocketJson(downstream.socket);
    downstream.socket.send(JSON.stringify({
      type: "response.create", model: "generic-vision",
      input: [{ role: "user", content: [{ type: "input_image", image_url: url }] }],
      client_metadata: { "x-codex-turn-metadata": JSON.stringify({ request_kind: "memory" }) },
    }));
    expect(await event).toMatchObject({ type: "response.completed" });
    await vi.waitFor(() => expect(captures).toHaveLength(1));
    expect(inputs).toHaveLength(1);
    expect(JSON.stringify(inputs).includes(url)).toBe(true);
    expect(captures[0]?.measurement_method).toBe("estimated");
    expect(captures[0]?.token_usage.input_tokens).toBeGreaterThan(400);
    expect(captures[0]?.token_usage.output_tokens).toBeGreaterThan(400);
    expect(captures[0]?.token_usage.total_tokens).toBeLessThan(3000);
    await closeWebSocket(downstream.socket);
  });

  it("records client_metadata memory usage only after a WebSocket completion event", async () => {
    let completeResponse: (() => void) | undefined;
    let upstreamRequestCount = 0;
    const completionGate = new Promise<void>((resolve) => {
      completeResponse = resolve;
    });
    const upstream = await startWebSocketUpstream({
      onConnection(socket) {
        socket.on("message", () => {
          upstreamRequestCount += 1;
          if (upstreamRequestCount > 1) {
            socket.send(
              JSON.stringify({
                type: "response.completed",
                response: {
                  id: "resp-ordinary-ws",
                  object: "response",
                  status: "completed",
                  output: [],
                  usage: {
                    input_tokens: 3,
                    output_tokens: 2,
                    total_tokens: 5,
                  },
                },
              }),
            );
            return;
          }
          socket.send(
            JSON.stringify({
              type: "response.in_progress",
              response: {
                id: "resp-memory-ws",
                status: "in_progress",
                usage: {
                  input_tokens: 99,
                  output_tokens: 99,
                  total_tokens: 198,
                },
              },
            }),
          );
          void completionGate.then(() => {
            socket.send(
              JSON.stringify({
                type: "response.completed",
                response: {
                  id: "resp-memory-ws",
                  object: "response",
                  status: "completed",
                  output: [],
                  usage: {
                    input_tokens: 21,
                    input_tokens_details: { cached_tokens: 4 },
                    output_tokens: 7,
                    output_tokens_details: { reasoning_tokens: 2 },
                    total_tokens: 28,
                  },
                },
              }),
            );
          });
        });
      },
    });
    const captures: RunnerMemoryUsageCapture[] = [];
    const gateway = await startGateway({
      onMemoryUsage: async (capture) => {
        captures.push(capture);
      },
    });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "10000000-0000-4000-8000-000000000006",
      revision: 16,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "memory-ws-provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });
    const downstream = await connectGatewayWebSocket(gateway, lease.token, {
      "x-codex-turn-metadata": JSON.stringify({ request_kind: "memory" }),
    });

    const inProgressEvent = nextWebSocketJson(downstream.socket);
    downstream.socket.send(
      JSON.stringify({
        type: "response.create",
        model: "model-a",
        input: "remember this",
        client_metadata: {
          "x-codex-turn-metadata": JSON.stringify({
            request_kind: "memory",
          }),
        },
      }),
    );
    expect(await inProgressEvent).toMatchObject({
      type: "response.in_progress",
    });
    expect(captures).toHaveLength(0);

    const completedEvent = nextWebSocketJson(downstream.socket);
    completeResponse?.();
    expect(await completedEvent).toMatchObject({
      type: "response.completed",
    });
    await vi.waitFor(() => expect(captures).toHaveLength(1));
    expect(captures[0]).toMatchObject({
      conversation_id: "10000000-0000-4000-8000-000000000006",
      operation: "extract",
      model: "model-a",
      measurement_method: "provider",
      token_usage: {
        total_tokens: 28,
        input_tokens: 21,
        cached_input_tokens: 4,
        output_tokens: 7,
        reasoning_output_tokens: 2,
      },
    });

    const ordinaryCompleted = nextWebSocketJson(downstream.socket);
    downstream.socket.send(
      JSON.stringify({
        type: "response.create",
        model: "model-a",
        input: "ordinary follow-up",
      }),
    );
    expect(await ordinaryCompleted).toMatchObject({
      type: "response.completed",
      response: { id: "resp-ordinary-ws" },
    });
    expect(captures).toHaveLength(1);

    await closeWebSocket(downstream.socket);
  });

  it("returns 426 for Chat Completions bridge WebSocket requests without contacting the provider", async () => {
    let upstreamUpgradeCount = 0;
    const upstream = await startWebSocketUpstream({
      onUpgrade() {
        upstreamUpgradeCount += 1;
      },
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-chat-ws",
      revision: 17,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "chat-ws-provider-secret",
      protocolMode: "chat_completions_bridge",
      model: "model-a",
    });

    expect(await rejectedWebSocketStatus(gateway, lease.token)).toBe(426);
    expect(upstreamUpgradeCount).toBe(0);
  });

  it("rejects invalid WebSocket credentials and never forwards an unauthorized model frame", async () => {
    let upstreamUpgradeCount = 0;
    const upstreamMessages: JsonObject[] = [];
    const upstream = await startWebSocketUpstream({
      onUpgrade() {
        upstreamUpgradeCount += 1;
      },
      onConnection(socket) {
        socket.on("message", (data) => {
          upstreamMessages.push(parseWebSocketJson(data.toString()));
        });
      },
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-ws-auth",
      revision: 18,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "auth-ws-provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });

    expect(await rejectedWebSocketStatus(gateway, "invalid-lease-token")).toBe(
      401,
    );
    expect(upstreamUpgradeCount).toBe(0);

    const downstream = await connectGatewayWebSocket(gateway, lease.token);
    const rejected = nextWebSocketJson(downstream.socket);
    downstream.socket.send(
      JSON.stringify({
        type: "response.create",
        model: "model-b",
        input: "must not reach the provider",
      }),
    );
    expect(await rejected).toMatchObject({
      type: "error",
      status: 403,
      error: { code: "model_not_authorized" },
    });
    expect(upstreamUpgradeCount).toBe(1);
    expect(upstreamMessages).toHaveLength(0);
    await closeWebSocket(downstream.socket);
  });

  it("fails closed instead of sending a source-channel transition frame over the target WebSocket", async () => {
    const upstreamMessages: JsonObject[] = [];
    const upstream = await startWebSocketUpstream({
      onConnection(socket) {
        socket.on("message", (data) => {
          const message = parseWebSocketJson(data.toString());
          upstreamMessages.push(message);
          socket.send(
            JSON.stringify({
              type: "response.completed",
              response: {
                id: `resp-transition-ws-${upstreamMessages.length}`,
                object: "response",
                status: "completed",
                output: [],
              },
            }),
          );
        });
      },
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-model-transition-ws",
      revision: 32,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "transition-ws-provider-secret",
      protocolMode: "native_responses",
      model: "model-c",
    });
    const nonce = "transition-nonce-ws";
    lease.setModelTransition(
      {
        revision: 31,
        upstreamBaseUrl: `${upstream.baseUrl}/v1`,
        apiKey: "source-transition-ws-provider-secret",
        protocolMode: "native_responses",
        model: "model-a",
        pricing: leaseMetering.pricing,
      },
      nonce,
    );
    const downstream = await connectGatewayWebSocket(gateway, lease.token);

    const uncorrelatedRejected = nextWebSocketJson(downstream.socket);
    downstream.socket.send(
      JSON.stringify({
        type: "response.create",
        model: "model-a",
        input: "uncorrelated transition",
        client_metadata: {
          "x-codex-turn-metadata": modelTransitionMetadata(nonce),
        },
      }),
    );
    expect(await uncorrelatedRejected).toMatchObject({
      type: "error",
      status: 403,
      error: { code: "model_not_authorized" },
    });

    lease.setTurnCorrelation({
      turnId: "turn-transition-ws",
      codexTurnId: null,
      modelTransitionNonce: nonce,
    });

    const ordinaryRejected = nextWebSocketJson(downstream.socket);
    downstream.socket.send(
      JSON.stringify({
        type: "response.create",
        model: "model-a",
        input: "ordinary old-model frame",
      }),
    );
    expect(await ordinaryRejected).toMatchObject({
      type: "error",
      status: 403,
      error: { code: "model_not_authorized" },
    });

    const wrongNonceRejected = nextWebSocketJson(downstream.socket);
    downstream.socket.send(
      JSON.stringify({
        type: "response.create",
        model: "model-a",
        input: "wrong nonce",
        client_metadata: {
          "x-codex-turn-metadata": modelTransitionMetadata("wrong-nonce"),
        },
      }),
    );
    expect(await wrongNonceRejected).toMatchObject({
      type: "error",
      status: 403,
      error: { code: "model_not_authorized" },
    });

    for (const metadata of [
      "{",
      modelTransitionMetadata(nonce, { trigger: "manual" }),
      modelTransitionMetadata(nonce, { phase: "mid_turn" }),
      modelTransitionMetadata(nonce, { reason: "context_limit" }),
      modelTransitionMetadata(null),
    ]) {
      const rejected = nextWebSocketJson(downstream.socket);
      downstream.socket.send(
        JSON.stringify({
          type: "response.create",
          model: "model-a",
          input: "untrusted compaction metadata",
          client_metadata: { "x-codex-turn-metadata": metadata },
        }),
      );
      expect(await rejected).toMatchObject({
        type: "error",
        status: 403,
        error: { code: "model_not_authorized" },
      });
    }

    const transportRejected = nextWebSocketJson(downstream.socket);
    downstream.socket.send(
      JSON.stringify({
        type: "response.create",
        model: "model-a",
        input: "trusted transition compaction",
        client_metadata: {
          "x-codex-turn-metadata": modelTransitionMetadata(nonce),
        },
      }),
    );
    expect(await transportRejected).toMatchObject({
      type: "error",
      status: 403,
      error: { code: "model_transition_requires_http" },
    });
    expect(upstreamMessages).toHaveLength(0);

    lease.setModelTransition(null, null);
    const clearedRejected = nextWebSocketJson(downstream.socket);
    downstream.socket.send(
      JSON.stringify({
        type: "response.create",
        model: "model-a",
        input: "cleared transition",
        client_metadata: {
          "x-codex-turn-metadata": modelTransitionMetadata(nonce),
        },
      }),
    );
    expect(await clearedRejected).toMatchObject({
      type: "error",
      status: 403,
      error: { code: "model_not_authorized" },
    });
    expect(upstreamMessages).toHaveLength(0);
    await closeWebSocket(downstream.socket);
  });

  it("closes both sides of an active WebSocket when its lease is released", async () => {
    let upstreamSocket: WebSocket | undefined;
    const upstream = await startWebSocketUpstream({
      onConnection(socket) {
        upstreamSocket = socket;
      },
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-ws-release",
      revision: 19,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "release-ws-provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });
    const downstream = await connectGatewayWebSocket(gateway, lease.token);
    expect(upstreamSocket?.readyState).toBe(WebSocket.OPEN);

    const downstreamClosed = webSocketClosed(downstream.socket);
    const upstreamClosed = webSocketClosed(upstreamSocket!);
    lease.release();
    await Promise.all([downstreamClosed, upstreamClosed]);

    expect(downstream.socket.readyState).toBe(WebSocket.CLOSED);
    expect(upstreamSocket?.readyState).toBe(WebSocket.CLOSED);
    expect(await rejectedWebSocketStatus(gateway, lease.token)).toBe(401);
  });

  it("closes active WebSockets and proxy resources idempotently with the gateway", async () => {
    let upstreamSocket: WebSocket | undefined;
    const upstream = await startWebSocketUpstream({
      onConnection(socket) {
        upstreamSocket = socket;
      },
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-ws-gateway-close",
      revision: 26,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "gateway-close-provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });
    const downstream = await connectGatewayWebSocket(gateway, lease.token);
    const downstreamClosed = webSocketClosed(downstream.socket);
    const upstreamClosed = webSocketClosed(upstreamSocket!);

    await Promise.all([
      gateway.close(),
      gateway.close(),
      downstreamClosed,
      upstreamClosed,
    ]);

    expect(downstream.socket.readyState).toBe(WebSocket.CLOSED);
    expect(upstreamSocket?.readyState).toBe(WebSocket.CLOSED);
  });

  it("rejects a malformed downstream Upgrade before opening a provider WebSocket", async () => {
    let upstreamUpgradeCount = 0;
    const upstream = await startWebSocketUpstream({
      onUpgrade() {
        upstreamUpgradeCount += 1;
      },
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-malformed-ws",
      revision: 21,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "malformed-ws-provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });

    const response = await malformedWebSocketUpgrade(gateway, lease.token);
    const subprotocolResponse = await malformedWebSocketUpgrade(
      gateway,
      lease.token,
      {
        key: Buffer.from("the sample nonce").toString("base64"),
        protocol: "unsupported",
      },
    );

    expect(response).toMatch(/^HTTP\/1\.1 400 Bad Request\r\n/u);
    expect(subprotocolResponse).toMatch(
      /^HTTP\/1\.1 400 Bad Request\r\n/u,
    );
    expect(upstreamUpgradeCount).toBe(0);
  });

  it("closes a WebSocket bridge when queued small frames exceed its memory bound", async () => {
    const { logger, logs } = createCapturingLogger();
    const upstream = await startWebSocketUpstream({
      onConnection(socket) {
        socket.on("message", () => {
          const event = JSON.stringify({
            type: "response.output_text.delta",
            delta: "x".repeat(180),
          });
          for (let index = 0; index < 16; index += 1) socket.send(event);
        });
      },
    });
    const gateway = await startGateway({
      logger,
      webSocketQueueLimit: 32 * 1024 * 1024,
      webSocketQueueMessageLimit: 2,
    });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-ws-backpressure",
      revision: 22,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "backpressure-ws-provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });
    const downstream = await connectGatewayWebSocket(gateway, lease.token);
    const closed = webSocketClosed(downstream.socket);

    downstream.socket.send(
      JSON.stringify({
        type: "response.create",
        model: "model-a",
        input: "flood test",
      }),
    );

    await closed;
    await vi.waitFor(() => {
      expect(logs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            msg: "model gateway websocket queue limit exceeded",
            direction: "upstream",
            messageLimit: 2,
          }),
        ]),
      );
    });
  });

  it("drops provider-private reasoning while preserving portable history", async () => {
    let upstreamBody: JsonObject | undefined;
    const upstream = await startUpstream(async (request, response) => {
      upstreamBody = await readJson(request);
      writeJson(response, 200, {
        id: "resp-portable-history",
        object: "response",
        status: "completed",
        output: [],
      });
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-portable-history",
      revision: 4,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "portable-history-secret",
      protocolMode: "native_responses",
      model: "model-next",
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-next",
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "first question" }],
        },
        {
          type: "reasoning",
          summary: [],
          content: [
            { type: "reasoning_text", text: "provider-private reasoning" },
          ],
          encrypted_content: "",
        },
        {
          type: "message",
          role: "assistant",
          phase: "final_answer",
          content: [{ type: "output_text", text: "first answer" }],
        },
        {
          type: "reasoning",
          summary: [],
          encrypted_content: "portable-encrypted-reasoning",
        },
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "follow up" }],
        },
      ],
      stream: false,
      store: false,
    });

    expect(response.status).toBe(200);
    expect(upstreamBody?.input).toEqual([
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "first question" }],
      },
      {
        type: "message",
        role: "assistant",
        phase: "final_answer",
        content: [{ type: "output_text", text: "first answer" }],
      },
      {
        type: "reasoning",
        summary: [],
        encrypted_content: "portable-encrypted-reasoning",
      },
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "follow up" }],
      },
    ]);

    lease.release();
  });

  it("records provider-reported phase-one memory usage without counting ordinary requests", async () => {
    const upstream = await startUpstream(async (_request, response) => {
      writeJson(response, 200, {
        id: "resp-memory",
        object: "response",
        status: "completed",
        output: [],
        usage: {
          input_tokens: 21,
          input_tokens_details: { cached_tokens: 4 },
          output_tokens: 7,
          output_tokens_details: { reasoning_tokens: 2 },
          total_tokens: 28,
        },
      });
    });
    const captures: RunnerMemoryUsageCapture[] = [];
    const gateway = await startGateway({
      onMemoryUsage: async (capture) => {
        captures.push(capture);
      },
    });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "10000000-0000-4000-8000-000000000002",
      revision: 7,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "memory-provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });

    await requestGateway(
      gateway,
      lease.token,
      { model: "model-a", input: "remember this", stream: false },
      {
        "x-codex-turn-metadata": JSON.stringify({
          request_kind: "memory",
        }),
      },
    );
    await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: "ordinary request",
      stream: false,
    });

    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({
      owner_id: leaseMetering.ownerId,
      conversation_id: "10000000-0000-4000-8000-000000000002",
      operation: "extract",
      model: "model-a",
      measurement_method: "provider",
      token_usage: {
        total_tokens: 28,
        input_tokens: 21,
        cached_input_tokens: 4,
        output_tokens: 7,
        reasoning_output_tokens: 2,
      },
      pricing: leaseMetering.pricing,
    });
  });

  it("records phase-two memory usage with a local estimate when usage is absent", async () => {
    const upstream = await startUpstream(async (_request, response) => {
      writeJson(response, 200, {
        id: "resp-memory-consolidation",
        object: "response",
        status: "completed",
        model: "model-a",
        output: [
          {
            id: "message-1",
            type: "message",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: "consolidated" }],
          },
        ],
      });
    });
    const captures: RunnerMemoryUsageCapture[] = [];
    const gateway = await startGateway({
      onMemoryUsage: async (capture) => {
        captures.push(capture);
      },
    });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "10000000-0000-4000-8000-000000000003",
      revision: 8,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "memory-provider-secret",
      protocolMode: "responses_tool_compat",
      model: "model-a",
    });

    await requestGateway(
      gateway,
      lease.token,
      { model: "model-a", input: "raw memories", stream: false },
      {
        "x-openai-memgen-request": "true",
        "x-openai-subagent": "memory_consolidation",
      },
    );

    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({
      operation: "consolidate",
      measurement_method: "estimated",
    });
    expect(captures[0]!.token_usage.input_tokens).toBeGreaterThan(0);
    expect(captures[0]!.token_usage.output_tokens).toBeGreaterThan(0);
  });

  it("rewrites Responses-only function surfaces and restores namespace calls", async () => {
    let upstreamBody: JsonObject | undefined;
    const upstream = await startUpstream(async (request, response) => {
      upstreamBody = await readJson(request);
      const tools = Array.isArray(upstreamBody.tools) ? upstreamBody.tools : [];
      const namespaceTool = tools.find(
        (tool) =>
          isRecord(tool) &&
          tool.type === "function" &&
          tool.description === "Read a workspace file",
      );
      if (!isRecord(namespaceTool) || typeof namespaceTool.name !== "string") {
        writeJson(response, 400, { error: "missing translated tool" });
        return;
      }
      response.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
      });
      const item = {
        id: "item-namespace",
        type: "function_call",
        status: "completed",
        call_id: "call-namespace",
        name: namespaceTool.name,
        arguments: '{"path":"README.md"}',
      };
      writeSse(response, "response.output_item.added", {
        type: "response.output_item.added",
        output_index: 0,
        sequence_number: 0,
        item: { ...item, status: "in_progress", arguments: "" },
      });
      writeSse(response, "response.function_call_arguments.delta", {
        type: "response.function_call_arguments.delta",
        item_id: item.id,
        output_index: 0,
        sequence_number: 1,
        delta: item.arguments,
      });
      writeSse(response, "response.output_item.done", {
        type: "response.output_item.done",
        output_index: 0,
        sequence_number: 2,
        item,
      });
      writeSse(response, "response.completed", {
        type: "response.completed",
        sequence_number: 3,
        response: {
          id: "resp-compat",
          object: "response",
          status: "completed",
          model: "model-a",
          output: [item],
        },
      });
      response.end();
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-compat",
      revision: 4,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "compat-provider-secret",
      protocolMode: "responses_tool_compat",
      model: "model-a",
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      stream: true,
      input: [
        {
          type: "additional_tools",
          role: "developer",
          tools: [
            {
              type: "namespace",
              name: "mcp__workspace",
              tools: [
                {
                  name: "read_file",
                  description: "Read a workspace file",
                  parameters: {
                    type: "object",
                    properties: { path: { type: "string" } },
                    required: ["path"],
                  },
                },
              ],
            },
          ],
        },
        { type: "message", role: "user", content: "read it" },
      ],
      tools: [{ type: "custom", name: "apply_patch" }],
    });
    const events = await readSse(response);

    expect(response.status).toBe(200);
    expect(upstreamBody?.input).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "additional_tools" }),
      ]),
    );
    expect(upstreamBody?.tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "function",
          description: "Read a workspace file",
        }),
        expect.objectContaining({
          type: "function",
          name: "apply_patch",
        }),
      ]),
    );
    expect(
      events.find(
        (event) =>
          event.event === "response.output_item.done" &&
          isRecord(event.data.item),
      )?.data,
    ).toMatchObject({
      item: {
        type: "function_call",
        namespace: "mcp__workspace",
        name: "read_file",
        arguments: '{"path":"README.md"}',
      },
    });
    expect(
      events.find((event) => event.event === "response.completed")?.data,
    ).toMatchObject({
      response: {
        output: [
          {
            type: "function_call",
            namespace: "mcp__workspace",
            name: "read_file",
          },
        ],
      },
    });
  });

  it("bridges Chat Completions streaming while leaving tool execution to Codex", async () => {
    const upstreamRequests: JsonObject[] = [];
    const upstream = await startUpstream(async (request, response) => {
      expect(request.url).toBe("/v1/chat/completions");
      expect(request.headers.authorization).toBe("Bearer chat-provider-secret");
      const body = await readJson(request);
      upstreamRequests.push(body);
      const tools = Array.isArray(body.tools) ? body.tools : [];
      const namespaceTool = tools.find(
        (tool) =>
          isRecord(tool) &&
          isRecord(tool.function) &&
          tool.function.description === "Search documents",
      );
      if (
        !isRecord(namespaceTool) ||
        !isRecord(namespaceTool.function) ||
        typeof namespaceTool.function.name !== "string"
      ) {
        writeJson(response, 400, { error: "missing chat tool" });
        return;
      }
      response.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
      });
      writeSse(response, "message", {
        id: "chat-1",
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call-search",
                  type: "function",
                  function: {
                    name: namespaceTool.function.name,
                    arguments: '{"query":"contract"}',
                  },
                },
              ],
            },
          },
        ],
      });
      writeSse(response, "message", {
        id: "chat-1",
        choices: [{ index: 0, delta: { content: "Searching." } }],
        usage: {
          prompt_tokens: 12,
          completion_tokens: 4,
          total_tokens: 16,
        },
      });
      response.write("data: [DONE]\n\n");
      response.end();
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-chat",
      revision: 5,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "chat-provider-secret",
      protocolMode: "chat_completions_bridge",
      model: "model-a",
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      stream: true,
      instructions: "Be concise.",
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Find the contract" }],
        },
      ],
      tools: [
        {
          type: "namespace",
          name: "mcp__documents",
          tools: [
            {
              name: "search",
              description: "Search documents",
              parameters: {
                type: "object",
                properties: { query: { type: "string" } },
                required: ["query"],
              },
            },
          ],
        },
      ],
    });
    const events = await readSse(response);

    expect(upstreamRequests).toHaveLength(1);
    expect(upstreamRequests[0]).toMatchObject({
      model: "model-a",
      stream: true,
      messages: [{ role: "system", content: "Be concise." }, { role: "user" }],
    });
    expect(
      events.find(
        (event) =>
          event.event === "response.output_item.done" &&
          isRecord(event.data.item) &&
          event.data.item.type === "function_call",
      )?.data,
    ).toMatchObject({
      item: {
        namespace: "mcp__documents",
        name: "search",
        call_id: "call-search",
        arguments: '{"query":"contract"}',
      },
    });
    expect(
      events.find((event) => event.event === "response.completed")?.data,
    ).toMatchObject({
      response: {
        status: "completed",
        output_text: "Searching.",
        usage: {
          input_tokens: 12,
          output_tokens: 4,
          total_tokens: 16,
        },
      },
    });
    expect(events.map((event) => event.event)).toEqual(
      expect.arrayContaining([
        "response.created",
        "response.in_progress",
        "response.completed",
      ]),
    );
  });

  it.each(["native_responses", "responses_tool_compat"] as const)("preserves separate Responses history items in %s mode", async (protocolMode) => {
    let upstreamBody: JsonObject | undefined;
    const gateway = await startGateway({ fetch: async (url, init) => {
      expect(String(url)).toBe("https://provider.example.test/v1/responses");
      const body: unknown = JSON.parse(String(init?.body));
      if (!isRecord(body)) throw new Error("Missing upstream request");
      upstreamBody = body;
      return Response.json({ id: "resp-history", status: "completed", output: [] });
    } });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "responses-history", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "test-provider-key",
      protocolMode, model: "model-a",
    });
    const input = [
      { type: "function_call", call_id: "call-search", name: "search", arguments: "{}" },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Searching." }] },
      { type: "function_call_output", call_id: "call-search", output: "Contract found." },
    ];

    const response = await requestGateway(gateway, lease.token, { model: "model-a", input, tools: [{ type: "function", name: "search", parameters: { type: "object", properties: {} } }] });

    expect(response.status).toBe(200);
    await response.json();
    expect(upstreamBody?.input).toEqual(input);
    expect(upstreamBody).not.toHaveProperty("messages");
  });

  it.each(["completed", "incomplete"] as const)(
    "streams visible JSON-only %s text once when the provider returns only output_text",
    async status => {
      const gateway = await startGateway({ fetch: async () => Response.json({
        id: "json", status, output_text: "Visible reply",
        ...(status === "incomplete" ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
      }) });
      const lease = gateway.issueLease({
        ...leaseMetering, conversationId: "json-text", revision: 1, upstreamBaseUrl: "https://provider.example.test/v1",
        apiKey: "provider-key", protocolMode: "native_responses", model: "model-a", toolPolicy: "harness-builtin",
        onHarnessUsage: async () => {},
      });
      const events = await readSse(await requestGateway(gateway, lease.token, { model: "model-a", input: "test", stream: true }));
      expect(events.filter(e => e.event === "response.output_text.delta")).toMatchObject([{ data: { delta: "Visible reply" } }]);
      expect(events.filter(e => e.event === "response.output_item.done")).toHaveLength(status === "completed" ? 1 : 0);
      expect(events.at(-1)?.event).toBe("response." + status);
    },
  );

  it("does not complete or run any tool from a failed JSON-only response", async () => {
    const gateway = await startGateway({ fetch: async () => Response.json({
      id: "failed", status: "failed", output: [
        { type: "function_call", name: "write", arguments: "{}", call_id: "failed" },
      ],
    }) });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "json-failed", revision: 1, upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "provider-key", protocolMode: "native_responses", model: "model-a", toolPolicy: "harness-builtin",
      onHarnessUsage: async () => {},
    });
    const events = await readSse(await requestGateway(gateway, lease.token, { model: "model-a", input: "test", stream: true }));
    expect(events.map(event => event.event)).toEqual(["response.created", "response.in_progress", "response.failed"]);
  });

  it("observes public Codex limits on the gateway without adding an internal usage event", async () => {
    const requests: Record<string, unknown>[] = [];
    const gateway = await startGateway({ fetch: async (_, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "cut", status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [] });
    } });
    const onHarnessFinish = vi.fn(async () => {});
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "public-limit", revision: 1, upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "provider-key", protocolMode: "native_responses", model: "model-a", toolPolicy: "none",
      maxOutputTokens: 32000, onHarnessFinish,
    });
    const response = await requestGateway(gateway, lease.token, { model: "model-a", input: "question", stream: true });
    await response.text();
    expect(requests).toMatchObject([{ max_output_tokens: 32000 }]);
    expect(onHarnessFinish).toHaveBeenCalledExactlyOnceWith("max_output_tokens");
  });

  it("streams a JSON-only truncated reply as text without completing a cut-off tool", async () => {
    const fetch = vi.fn(async () => Response.json({
      id: "cut", status: "incomplete", incomplete_details: { reason: "max_output_tokens" },
      output: [
        { type: "message", id: "msg-cut", role: "assistant", content: [{ type: "output_text", text: "Partial result" }] },
        { type: "function_call", id: "tool-cut", name: "write", arguments: "{", call_id: "tool-cut" },
      ],
    }));
    const gateway = await startGateway({ fetch });
    const onHarnessFinish = vi.fn(async () => {});
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "json-cut", revision: 1, upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "provider-key", protocolMode: "native_responses", model: "model-a", toolPolicy: "harness-builtin",
      onHarnessUsage: async () => {}, onHarnessFinish,
    });
    const events = await readSse(await requestGateway(gateway, lease.token, { model: "model-a", input: "test", stream: true }));
    expect(events.filter(e => e.event === "response.output_text.delta")).toMatchObject([{ data: { delta: "Partial result" } }]);
    expect(events.filter(e => e.event.endsWith(".done"))).toHaveLength(0);
    expect(events.at(-1)?.event).toBe("response.incomplete");
    expect(onHarnessFinish).toHaveBeenCalledExactlyOnceWith("max_output_tokens");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(["pi", "dsh"] as const)("omits synthetic %s SDK limits when the channel has no declared output ceiling", async harness => {
    const requests: Record<string, unknown>[] = [];
    const gateway = await startGateway({ fetch: async (_, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "response", status: "completed", output: [] });
    } });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "unknown-limit", revision: 1, model: "model-a", harness,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "test-provider-key", protocolMode: "native_responses",
      toolPolicy: "harness-builtin", modelContextWindow: 128000, onHarnessUsage: async () => {},
    });
    const response = await requestGateway(gateway, lease.token, {
      model: "model-a", input: "hello", reasoning: { effort: "high" }, max_output_tokens: 128000,
    });
    await response.text();
    expect(requests).toMatchObject([{ reasoning: { effort: "high" } }]);
    expect(requests[0]).not.toHaveProperty("max_output_tokens");
  });

  it("budgets two 950 KB view_image results without tokenizing their Base64 or changing the request", { timeout: 20_000 }, async () => {
    const urls = await Promise.all([noisePng(640, 496), noisePng(640, 509)]);
    for (const url of urls) {
      const size = Buffer.from(url.slice(url.indexOf(",") + 1), "base64").length;
      expect(size).toBeGreaterThan(950_000);
      expect(size).toBeLessThan(985_000);
    }
    const { logger, logs } = createCapturingLogger();
    const captures: RunnerHarnessUsage[] = [];
    const upstream = vi.fn<typeof fetch>(async () => Response.json({ id: "ok", status: "completed", output_text: "ready" }));
    const gateway = await startGateway({ logger, fetch: upstream });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "image-budget", revision: 1, model: "deepseek-flash",
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "budget-provider-secret", protocolMode: "native_responses",
      harness: "codex", toolPolicy: "harness-builtin", modelContextWindow: 1_048_576, maxOutputTokens: 393_216,
      supportsImageInput: true, onHarnessUsage: async capture => { captures.push(capture); },
    });
    const input = urls.flatMap((image_url, index) => [
      { type: "function_call", name: "view_image", call_id: "view-" + index, arguments: JSON.stringify({ path: index + ".png" }) },
      { type: "function_call_output", call_id: "view-" + index, output: [
        { type: "input_text", text: "private tool text" }, { type: "input_image", detail: "original", image_url },
      ] },
    ]);
    const response = await requestGateway(gateway, lease.token, { model: "deepseek-flash", input });
    expect({ status: response.status, forwarded: upstream.mock.calls.length }).toEqual({ status: 200, forwarded: 1 });
    await response.text();
    expect(JSON.parse(String(upstream.mock.calls[0]?.[1]?.body))).toEqual({ model: "deepseek-flash", input, max_output_tokens: 393_216 });
    expect(captures[0]?.measurement_method).toBe("estimated");
    expect(captures[0]?.token_usage.input_tokens).toBeGreaterThan(500);
    expect(captures[0]?.token_usage.input_tokens).toBeLessThan(10_000);
    expect(logs).toContainEqual(expect.objectContaining({
      model: "deepseek-flash", harness: "codex", contextWindow: 1_048_576,
      textTokens: expect.any(Number), imageCount: 2, imageTokens: expect.any(Number),
    }));
    expect(JSON.stringify(logs)).not.toMatch(/private tool text|budget-provider-secret|data:image/u);
    expect(JSON.stringify(logs)).not.toContain(urls[0]?.slice(40, 130));
  });

  it.each([
    ["codex", "native_responses"], ["ai-sdk", "responses_tool_compat"],
    ["pi", "chat_completions_bridge"], ["dsh", "native_responses"],
  ] as const)("counts each image occurrence across consecutive %s turns over %s and prefers real usage", async (harness, protocolMode) => {
    const { logger, logs } = createCapturingLogger();
    const urls = [await noisePng(640, 496), await noisePng(640, 509)];
    const captures: RunnerHarnessUsage[] = [];
    const upstream = vi.fn<typeof fetch>(async () => Response.json(protocolMode === "chat_completions_bridge"
      ? { id: "chat", choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 99, completion_tokens: 2, total_tokens: 101 } }
      : { id: "resp", status: "completed", output: [], usage: { input_tokens: 99, output_tokens: 2, total_tokens: 101 } }));
    const gateway = await startGateway({ logger, fetch: upstream });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "continued", revision: 1, harness, model: "generic-vision",
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "fixture", protocolMode,
      modelContextWindow: 8192, maxOutputTokens: 4096, onHarnessUsage: async capture => { captures.push(capture); },
    });
    const image = (index: number) => ({ type: "input_image", image_url: urls[index], detail: "high" });
    const input: JsonObject[] = [{ role: "user", content: [image(0)] }];
    for (const index of [0, 1, 2]) {
      if (index) input.push(
        { type: "function_call", name: "view_image", call_id: "call-" + index, arguments: "{}" },
        { type: "function_call_output", call_id: "call-" + index, output: [image(1)] },
        { role: "user", content: "continue" },
      );
      const response = await requestGateway(gateway, lease.token, { model: "generic-vision", input });
      expect(response.status).toBe(200);
      await response.text();
      const wire = String(upstream.mock.calls[index]?.[1]?.body);
      const budgetField = protocolMode === "chat_completions_bridge" ? "max_tokens" : "max_output_tokens";
      expect(JSON.parse(wire)[budgetField]).toBe(4096);
      expect(wire.split(urls[0] ?? "").length - 1).toBe(1);
      expect(wire.split(urls[1] ?? "").length - 1).toBe(index);
      expect(captures[index]).toMatchObject({ measurement_method: "provider", token_usage: { input_tokens: 99, output_tokens: 2 } });
      expect(logs).toContainEqual(expect.objectContaining({ harness, imageCount: index + 1 }));
    }
    expect(upstream).toHaveBeenCalledTimes(3);
  });

  it.each([false, true])("signals native context overflow for oversized text without contacting the provider (stream=%s)", async stream => {
    const { logger, logs } = createCapturingLogger();
    const onHarnessFailure = vi.fn().mockResolvedValue(undefined);
    const upstream = vi.fn<typeof fetch>();
    const gateway = await startGateway({ fetch: upstream, logger });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "local-overflow", revision: 1, harness: "codex", model: "fixture-model",
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "fixture-secret", protocolMode: "native_responses",
      modelContextWindow: 512, maxOutputTokens: 256, onHarnessUsage: async () => {}, onHarnessFailure,
    });
    const response = await requestGateway(gateway, lease.token, {
      model: "fixture-model", input: "continue", stream, tools: [{ type: "function", name: "test", description: "private-value ".repeat(600) }],
    });
    expect(response.status).toBe(stream ? 200 : 400);
    const error = { code: "context_length_exceeded", type: "invalid_request_error", message: expect.stringContaining("not sent") };
    if (stream) expect(await readSse(response)).toMatchObject([{ event: "response.failed", data: { response: { status: "failed", error } } }]);
    else expect(await response.json()).toMatchObject({ error });
    expect(onHarnessFailure).toHaveBeenCalledExactlyOnceWith("model_request_context_exceeded");
    expect(upstream).not.toHaveBeenCalled();
    expect(logs).toContainEqual(expect.objectContaining({
      model: "fixture-model", harness: "codex", textTokens: expect.any(Number), imageCount: 0, imageTokens: 0,
      contextWindow: 512, rejectionStage: "local_context_budget",
    }));
    expect(JSON.stringify(logs)).not.toMatch(/private-value|fixture-secret/);
  });

  it("enforces the context window even without a model output limit and counts special-token-like text literally", async () => {
    const upstream = vi.fn<typeof fetch>();
    const gateway = await startGateway({ fetch: upstream });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "text-overflow", revision: 1, model: "model-a", harness: "pi",
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "fixture", protocolMode: "native_responses",
      modelContextWindow: 512, onHarnessUsage: async () => {},
    });
    const result = await requestGateway(gateway, lease.token, {
      model: "model-a", max_output_tokens: 512, input: "<|endoftext|>" + "测试".repeat(650),
    });
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({ error: { code: "context_length_exceeded" } });
    expect(upstream).not.toHaveBeenCalled();
  });

  it("budgets a Chat image_url with low detail and preserves the original Chat image part", async () => {
    const { logger, logs } = createCapturingLogger();
    const upstream = vi.fn<typeof fetch>(async () => Response.json({
      id: "chat", choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
    }));
    const gateway = await startGateway({ logger, fetch: upstream });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "chat-images", revision: 1, harness: "pi", model: "gpt-4o",
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "fixture", protocolMode: "chat_completions_bridge",
      modelContextWindow: 512, maxOutputTokens: 500, onHarnessUsage: async () => {},
    });
    const part = { type: "image_url", image_url: { url: await noisePng(640, 496), detail: "low" } };
    const result = await requestGateway(gateway, lease.token, { model: "gpt-4o", input: [{ role: "user", content: [part] }] });
    expect(result.status).toBe(200);
    await result.text();
    const wire = JSON.parse(String(upstream.mock.calls[0]?.[1]?.body));
    expect(wire.messages[0].content[0]?.image_url?.url === part.image_url.url).toBe(true);
    expect(wire.messages[0].content[0].image_url.detail).toBe("low");
    expect(wire.max_tokens).toBeGreaterThan(250);
    expect(wire.max_tokens).toBeLessThan(512 - 85);
    expect(logs).toContainEqual(expect.objectContaining({ imageCount: 1, imageTokens: 85 }));
  });

  it("does not reject on unknown dimensions alone, but rejects confirmed overflow and malformed images locally", async () => {
    const upstream = vi.fn<typeof fetch>(async () => Response.json({ id: "ok", status: "completed", output: [] }));
    const gateway = await startGateway({ fetch: upstream });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "unknown-dimensions", revision: 1, harness: "codex", model: "gpt-4o",
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "fixture", protocolMode: "native_responses",
      modelContextWindow: 512, maxOutputTokens: 256, onHarnessUsage: async () => {},
    });
    const send = (content: unknown[]) => requestGateway(gateway, lease.token, { model: "gpt-4o", input: [{ role: "user", content }] });
    const refs = [{ type: "input_image", file_id: "file-fixture" }, { type: "input_image", image_url: "https://example.test/image.png" }];
    const result = await send(refs);
    expect(result.status).toBe(200);
    await result.text();
    const wire = JSON.parse(String(upstream.mock.calls[0]?.[1]?.body));
    expect(wire.input[0].content).toEqual(refs);
    expect(wire.max_output_tokens).toBeGreaterThan(0);
    expect(wire.max_output_tokens).toBeLessThanOrEqual(256);
    const image = { type: "input_image", image_url: await noisePng(640, 496), detail: "high" };
    const over = await send([image, image, ...refs]);
    expect(over.status).toBe(400);
    expect(await over.json()).toMatchObject({ error: { code: "context_length_exceeded" } });
    const invalid = await send([{ ...image, image_url: "data:image/png;base64,AAAA" }]);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { code: "model_request_image_invalid" } });
    expect(upstream).toHaveBeenCalledOnce();
  });

  it("uses the model output limit and recalculates remaining context per request without changing reasoning", async () => {
    const requests: Record<string, unknown>[] = [];
    const gateway = await startGateway({ fetch: async (_, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "response", status: "completed", output: [] });
    } });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "budget", revision: 1, model: "model-a",
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "test-provider-key", protocolMode: "native_responses",
      toolPolicy: "harness-builtin", modelContextWindow: 50000, maxOutputTokens: 32000, onHarnessUsage: async () => {},
    });
    for (const input of ["hello", "hello ".repeat(30000)]) {
      const response = await requestGateway(gateway, lease.token, {
        model: "model-a", input, reasoning: { effort: "high" }, max_output_tokens: 50000,
      });
      await response.text();
      expect(response.status).toBe(200);
    }
    expect(requests[0]).toMatchObject({ max_output_tokens: 32000, reasoning: { effort: "high" } });
    expect(requests[1]?.max_output_tokens).toBeLessThan(21000);
    expect(requests[1]?.max_output_tokens).toBeGreaterThan(16000);
  });

  it.each(["SSE", "JSON"])("forwards an incomplete %s chat completion without finalizing tools or losing memory usage", async (format) => {
    const captures: RunnerMemoryUsageCapture[] = [];
    const usage = { prompt_tokens: 20, completion_tokens: 5 };
    const toolCall = { index: 0, id: "call-lookup", type: "function", function: { name: "lookup", arguments: '{"query":' } };
    const message = { content: "Partial answer", tool_calls: [toolCall] };
    const fetchUpstream = vi.fn<typeof fetch>(async () => format === "JSON"
      ? Response.json({ choices: [{ message, finish_reason: "length" }], usage })
      : new Response(
          `data: ${JSON.stringify({ choices: [{ delta: message, finish_reason: "length" }] })}\n\n` +
          `data: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        ));
    const gateway = await startGateway({
      fetch: fetchUpstream,
      onMemoryUsage: async (capture) => { captures.push(capture); },
    });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "incomplete-memory-bridge", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "test-provider-key",
      protocolMode: "chat_completions_bridge", model: "model-a",
    });

    const response = await requestGateway(
      gateway, lease.token, { model: "model-a", input: "history", stream: true },
      { "x-codex-turn-metadata": '{"request_kind":"memory"}' },
    );
    expect(response.status).toBe(200);
    const events = await readSse(response);
    expect(events.filter(({ event }) => event === "response.completed" || event.endsWith(".done"))).toEqual([]);
    expect(events.at(-1)).toMatchObject({
      event: "response.incomplete",
      data: { response: {
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output_text: "Partial answer",
        output: expect.arrayContaining([{ id: expect.any(String), type: "function_call", status: "incomplete", call_id: "call-lookup", name: "lookup", arguments: '{"query":' }]),
        usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 },
      } },
    });
    expect(captures).toMatchObject([{
      operation: "extract", measurement_method: "provider",
      token_usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 },
    }]);
    expect(fetchUpstream).toHaveBeenCalledTimes(1);
  });

  it("fails a bridged SSE with truncated tool arguments even when the provider sends [DONE]", async () => {
    const toolCall = { index: 0, id: "call-lookup", type: "function", function: { name: "lookup", arguments: '{"query":' } };
    const fetchUpstream = vi.fn<typeof fetch>(async () => new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [toolCall] } }] })}\n\ndata: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    ));
    const gateway = await startGateway({ fetch: fetchUpstream });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "invalid-bridge-arguments", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "test-provider-key",
      protocolMode: "chat_completions_bridge", model: "model-a",
    });

    const events = await readSse(await requestGateway(gateway, lease.token, { model: "model-a", input: "lookup", stream: true }));
    expect(events.filter(({ event }) => event === "response.completed" || event.endsWith(".done"))).toEqual([]);
    expect(events.at(-1)).toMatchObject({
      event: "response.failed",
      data: { response: { status: "failed", error: { code: "model_gateway_error" } } },
    });
    expect(fetchUpstream).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["project_spend_limit_exceeded", "project_spend_limit_exceeded"],
    ["unknown_spend_limit_exceeded", "model_gateway_error"],
  ])("ends a bridged SSE on %s without exposing provider details", async (code, expected) => {
    const handler = vi.fn(async (_request: IncomingMessage, response: ServerResponse) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(`data: ${JSON.stringify({
        error: { code, message: "private provider billing details", headers: { "Retry-After": "30" } },
      })}\n\n`);
      // Leave the upstream open after emitting the terminal event.
      await new Promise<void>((resolve) => response.once("close", resolve));
    });
    const upstream = await startUpstream(handler);
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-bridge-spend-limit",
      revision: 1,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "spend-fixture-key",
      protocolMode: "chat_completions_bridge",
      model: "model-a",
    });
    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: "continue",
      stream: true,
    });
    const events = await readSse(response);
    expect(events.map(({ event }) => event)).toEqual([
      "response.created",
      "response.in_progress",
      "response.failed",
    ]);
    expect(events.at(-1)).toMatchObject({
      data: { response: { status: "failed", error: { code: expected } } },
    });
    expect(JSON.stringify(events)).not.toMatch(/private provider billing details|retry-after/i);
    expect(handler).toHaveBeenCalledOnce();
  });

  it.each([
    { baseUrl: "https://api.openai.com/v1", stream: true, includeUsage: true },
    { baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", stream: true, includeUsage: true },
    { baseUrl: "https://provider.example.test/v1", stream: true, includeUsage: false },
    { baseUrl: "https://api.openai.com/custom/v1", stream: true, includeUsage: false },
    { baseUrl: "https://api.openai.com/v1", stream: false, includeUsage: false },
  ])("requests usage=$includeUsage from $baseUrl with stream=$stream", async ({ baseUrl, stream, includeUsage }) => {
    const usage = {
      prompt_tokens: 21, completion_tokens: 7, total_tokens: 28,
      prompt_tokens_details: { cached_tokens: 4 },
      completion_tokens_details: { reasoning_tokens: 2 },
    };
    const fetchUpstream = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe(`${baseUrl}/chat/completions`);
      const body: unknown = JSON.parse(String(init?.body));
      if (!isRecord(body)) throw new Error("Missing upstream request");
      if (!includeUsage && Object.hasOwn(body, "stream_options")) {
        return Response.json({ error: "unknown field stream_options" }, { status: 400 });
      }
      if (!stream) {
        return Response.json({ choices: [{ message: { content: "OK" }, finish_reason: "stop" }], usage });
      }
      const frames = [
        { choices: [{ delta: { content: "OK" }, finish_reason: null }], usage: null },
        { choices: [{ delta: {}, finish_reason: "stop" }], usage: null },
      ];
      return new Response(
        frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") +
        (isRecord(body.stream_options) && body.stream_options.include_usage === true
          ? `data: ${JSON.stringify({ choices: [], usage })}\n\n`
          : "") +
        "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    const gateway = await startGateway({ fetch: fetchUpstream });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "bridge-stream-usage", revision: 1,
      upstreamBaseUrl: baseUrl, apiKey: "test-provider-key",
      protocolMode: "chat_completions_bridge", model: "model-a",
    });

    const response = await requestGateway(gateway, lease.token, { model: "model-a", input: "hello", stream });
    expect(response.status).toBe(200);
    const result: unknown = stream ? (await readSse(response)).at(-1)?.data.response : await response.json();
    expect(result).toMatchObject({
      status: "completed", output_text: "OK",
      usage: includeUsage || !stream ? {
        input_tokens: 21, output_tokens: 7, total_tokens: 28,
        input_tokens_details: { cached_tokens: 4 },
        output_tokens_details: { reasoning_tokens: 2 },
      } : null,
    });
    expect(fetchUpstream).toHaveBeenCalledTimes(1);
  });

  it("checks streaming usage support again if the configured chat endpoint is missing", async () => {
    const requests: Array<{ url: string; streamOptions: unknown }> = [];
    const fetchUpstream = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const body: unknown = JSON.parse(String(init?.body));
      if (!isRecord(body)) throw new Error("Missing upstream request");
      requests.push({ url, streamOptions: body.stream_options });
      if (url === "https://api.openai.com/v1/chat/completions") return new Response(null, { status: 404 });
      if (Object.hasOwn(body, "stream_options")) return new Response(null, { status: 400 });
      return new Response(
        'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    const gateway = await startGateway({ fetch: fetchUpstream });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "bridge-stream-usage-fallback", revision: 1,
      upstreamBaseUrl: "https://api.openai.com/v1", apiKey: "test-provider-key",
      protocolMode: "chat_completions_bridge", model: "model-a",
    });

    const response = await requestGateway(gateway, lease.token, { model: "model-a", input: "hello", stream: true });
    expect(response.status).toBe(200);
    expect((await readSse(response)).at(-1)?.data.response).toMatchObject({ status: "completed", usage: null });
    expect(requests).toEqual([
      { url: "https://api.openai.com/v1/chat/completions", streamOptions: { include_usage: true } },
      { url: "https://api.openai.com/chat/completions", streamOptions: undefined },
    ]);
  });

  it.each([false, true])("continues a bridged tool call with commentary through the gateway when streaming is %s", async (stream) => {
    const upstreamRequests: JsonObject[] = [];
    let toolAlias = "";
    const gateway = await startGateway({ fetch: async (url, init) => {
      expect(String(url)).toBe("https://provider.example.test/v1/chat/completions");
      const body: unknown = JSON.parse(String(init?.body));
      if (!isRecord(body)) throw new Error("Missing upstream request");
      upstreamRequests.push(body);
      const tools = Array.isArray(body.tools) ? body.tools : [];
      const tool = tools.find((entry) => isRecord(entry) && isRecord(entry.function));
      if (!isRecord(tool) || !isRecord(tool.function) || typeof tool.function.name !== "string") {
        throw new Error("Missing translated tool");
      }
      toolAlias = tool.function.name;
      const first = upstreamRequests.length === 1;
      const content = first ? "Searching." : "Found the contract.";
      const toolCalls = [{ id: "call-search", type: "function", function: { name: toolAlias, arguments: '{"query":"contract"}' } }];
      if (!stream) {
        return Response.json({ choices: [{ message: { role: "assistant", content, ...(first ? { tool_calls: toolCalls } : {}) } }] });
      }
      const deltas = [
        ...(first ? [{ tool_calls: toolCalls.map((call) => ({ ...call, index: 0 })) }] : []),
        { content },
      ];
      return new Response(deltas.map((delta) => `data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`).join("") + "data: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      });
    } });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "tool-follow-up", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "test-provider-key",
      protocolMode: "chat_completions_bridge", model: "model-a",
    });
    const user = { role: "user", content: "Find the contract." };
    const request = {
      model: "model-a", stream, instructions: "Be concise.",
      tools: [{ type: "namespace", name: "mcp__documents", tools: [{
        name: "search", description: "Search documents", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
      }] }],
    };
    const readCompletion = async (response: Response): Promise<JsonObject> => {
      expect(response.status).toBe(200);
      const completed: unknown = stream
        ? (await readSse(response)).find((event) => event.event === "response.completed")?.data.response
        : await response.json();
      if (!isRecord(completed)) throw new Error("Missing completed response");
      return completed;
    };

    const first = await readCompletion(await requestGateway(gateway, lease.token, { ...request, input: [user] }));
    if (!Array.isArray(first.output)) throw new Error("Missing first response output");
    expect(first.output).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "function_call", namespace: "mcp__documents", name: "search", call_id: "call-search" }),
      expect.objectContaining({ type: "message", role: "assistant" }),
    ]));
    const second = await readCompletion(await requestGateway(gateway, lease.token, {
      ...request,
      input: [user, ...first.output, { type: "function_call_output", call_id: "call-search", output: "Contract found." }],
    }));

    expect(second).toMatchObject({ status: "completed", output_text: "Found the contract." });
    expect(upstreamRequests).toHaveLength(2);
    expect(upstreamRequests[0]?.messages).toEqual([{ role: "system", content: "Be concise." }, user]);
    expect(upstreamRequests[1]?.messages).toEqual([
      { role: "system", content: "Be concise." }, user,
      { role: "assistant", content: "Searching.", tool_calls: [{ id: "call-search", type: "function", function: { name: toolAlias, arguments: '{"query":"contract"}' } }] },
      { role: "tool", tool_call_id: "call-search", content: "Contract found." },
    ]);
  });

  it("uses the authorized transition model throughout the Chat Completions bridge", async () => {
    let upstreamBody: JsonObject | undefined;
    const upstream = await startUpstream(async (request, response) => {
      upstreamBody = await readJson(request);
      writeJson(response, 200, {
        id: "chat-transition",
        object: "chat.completion",
        created: 1_700_000_000,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "Compacted." },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: 8,
          completion_tokens: 2,
          total_tokens: 10,
        },
      });
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-chat-transition",
      revision: 33,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "chat-transition-provider-secret",
      protocolMode: "chat_completions_bridge",
      model: "model-c",
    });
    const nonce = "chat-transition-nonce";
    const metadata = modelTransitionMetadata(nonce);
    lease.setModelTransition(
      {
        revision: 32,
        upstreamBaseUrl: `${upstream.baseUrl}/v1`,
        apiKey: "chat-transition-source-provider-secret",
        protocolMode: "chat_completions_bridge",
        model: "model-a",
        pricing: leaseMetering.pricing,
      },
      nonce,
    );
    lease.setTurnCorrelation({
      turnId: "turn-chat-transition",
      codexTurnId: null,
      modelTransitionNonce: nonce,
    });

    const response = await requestGateway(
      gateway,
      lease.token,
      {
        model: "model-a",
        stream: false,
        input: "compact the existing context",
        client_metadata: { "x-codex-turn-metadata": metadata },
      },
      { "x-codex-turn-metadata": metadata },
    );

    expect(response.status).toBe(200);
    expect(upstreamBody?.model).toBe("model-a");
    expect(await response.json()).toMatchObject({
      status: "completed",
      model: "model-a",
      output_text: "Compacted.",
    });
  });

  it("fails closed for model mismatch, oversized input, and upstream details", async () => {
    const { logger, logs } = createCapturingLogger();
    let gatewayRequestId: string | undefined;
    const upstreamHandler = vi.fn(
      async (request: IncomingMessage, response: ServerResponse) => {
        gatewayRequestId = singleHeader(request, "x-linksense-request-id");
        response.setHeader("x-request-id", "provider-request-1");
        writeJson(response, 401, {
          error: "provider-secret-diagnostic",
        });
      },
    );
    const upstream = await startUpstream(upstreamHandler);
    const gateway = await startGateway({ logger, requestBodyLimit: 256 });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-errors",
      revision: 6,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });
    lease.setTurnCorrelation({
      turnId: "10000000-0000-4000-8000-000000000003",
      codexTurnId: "codex-turn-errors",
      modelTransitionNonce: null,
    });

    const mismatch = await requestGateway(gateway, lease.token, {
      model: "model-b",
      input: "hello",
    });
    expect(mismatch.status).toBe(403);
    expect(upstreamHandler).not.toHaveBeenCalled();

    const oversized = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: "x".repeat(512),
    });
    expect(oversized.status).toBe(413);
    expect(upstreamHandler).not.toHaveBeenCalled();

    const upstreamFailure = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: "hello",
    });
    expect(upstreamFailure.status).toBe(401);
    const errorBody = await upstreamFailure.text();
    expect(errorBody).toContain("model_provider_authentication_failed");
    expect(errorBody).not.toContain("provider-secret-diagnostic");
    expect(errorBody).not.toContain("provider-secret");
    expect(upstreamHandler).toHaveBeenCalledOnce();
    const failureLog = logs.find(
      (entry) => entry.msg === "model provider request failed",
    );
    expect(failureLog).toMatchObject({
      requestId: expect.any(String),
      conversationId: "conversation-errors",
      turnId: "10000000-0000-4000-8000-000000000003",
      codexTurnId: "codex-turn-errors",
      abortSource: null,
      upstreamRequestId: "provider-request-1",
      upstreamStatus: 401,
    });
    expect(gatewayRequestId).toBe(failureLog?.requestId);
  });

  it("logs the correlated request and abort source when upstream headers time out", async () => {
    const { logger, logs } = createCapturingLogger();
    let upstreamRequestId: string | undefined;
    const upstream = await startUpstream(async (request) => {
      upstreamRequestId = singleHeader(request, "x-linksense-request-id");
      await new Promise<void>((resolve) => request.once("close", resolve));
    });
    const gateway = await startGateway({
      logger,
      upstreamHeaderTimeoutMs: 250,
    });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-header-timeout",
      revision: 11,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "timeout-provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });
    const turnId = "10000000-0000-4000-8000-000000000004";
    lease.setTurnCorrelation({
      turnId,
      codexTurnId: null,
      modelTransitionNonce: null,
    });

    const pendingResponse = requestGateway(gateway, lease.token, {
      model: "model-a",
      input: "wait for headers",
      stream: true,
    });
    await vi.waitFor(() =>
      expect(upstreamRequestId).toEqual(expect.any(String)),
    );
    lease.setTurnCorrelation({
      turnId,
      codexTurnId: "codex-turn-timeout",
      modelTransitionNonce: null,
    });

    const response = await pendingResponse;
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      error: { code: "model_provider_timeout" },
    });
    const failureLog = logs.find(
      (entry) => entry.msg === "model gateway request failed",
    );
    expect(failureLog).toMatchObject({
      requestId: upstreamRequestId,
      conversationId: "conversation-header-timeout",
      turnId,
      codexTurnId: "codex-turn-timeout",
      memoryOperation: null,
      abortSource: "upstream_header_timeout",
      errorClass: "AbortError",
      durationMs: expect.any(Number),
    });
  });

  it.each([
    [400, "model_provider_invalid_request"],
    [403, "model_provider_authentication_failed"],
    [429, "model_provider_rate_limited"],
    [503, "model_provider_unavailable"],
    [504, "model_provider_timeout"],
  ] as const)("classifies upstream HTTP %s without exposing its body or replaying the request", async (status, code) => {
    const { logger, logs } = createCapturingLogger();
    const handler = vi.fn(async (_request: IncomingMessage, response: ServerResponse) => {
      writeJson(response, status, {
        error: {
          code: "private-provider-code",
          message: "private-provider-diagnostic",
        },
      });
    });
    const upstream = await startUpstream(handler);
    const gateway = await startGateway({ logger });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-failure-classification",
      revision: 1,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "private-api-key",
      protocolMode: "chat_completions_bridge",
      model: "model-a",
    });
    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: "hello",
    });
    expect(response.status).toBe(status);
    const body = await response.text();
    expect(JSON.parse(body)).toMatchObject({ error: { code } });
    expect(body).not.toContain("private-");
    expect(handler).toHaveBeenCalledOnce();
    expect(logs.find(entry => entry.msg === "model provider request failed")).toMatchObject({
      upstreamStatus: status,
      rejectionStage: "upstream",
      failureCode: code,
      model: "model-a",
    });
    expect(JSON.stringify(logs)).not.toContain("private-");
  });

  it("logs a client response close separately from an upstream timeout", async () => {
    const { logger, logs } = createCapturingLogger();
    const upstream = await startUpstream(async (_request, response) => {
      response.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
      });
      response.write(
        'event: response.in_progress\ndata: {"type":"response.in_progress"}\n\n',
      );
      await new Promise<void>((resolve) => response.once("close", resolve));
    });
    const gateway = await startGateway({ logger });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-client-close",
      revision: 12,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "client-close-provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });
    const turnId = "10000000-0000-4000-8000-000000000005";
    lease.setTurnCorrelation({
      turnId,
      codexTurnId: "codex-turn-client-close",
      modelTransitionNonce: null,
    });
    const clientAbort = new AbortController();
    const downstream = await fetch(`${gateway.baseUrl}/responses`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${lease.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "model-a",
        input: "disconnect while streaming",
        stream: true,
      }),
      signal: clientAbort.signal,
    });

    clientAbort.abort();
    await downstream.text().catch(() => undefined);
    await vi.waitFor(() => {
      expect(
        logs.find((entry) => entry.msg === "model gateway request failed"),
      ).toMatchObject({
        conversationId: "conversation-client-close",
        turnId,
        codexTurnId: "codex-turn-client-close",
        abortSource: "client_response_closed",
        errorClass: "AbortError",
      });
    });
  });

  it.each([
    "native_responses",
    "responses_tool_compat",
    "chat_completions_bridge",
  ] as const)(
    "preserves context_length_exceeded as a sanitized Responses failure in %s mode",
    async (protocolMode) => {
      const upstream = await startUpstream(async (_request, response) => {
        writeJson(response, 400, {
          error: {
            type: "invalid_request_error",
            code: "context_length_exceeded",
            message: "provider-private-context-diagnostic",
          },
        });
      });
      const gateway = await startGateway();
      const lease = gateway.issueLease({
        ...leaseMetering,
        conversationId: `conversation-context-${protocolMode}`,
        revision: 9,
        upstreamBaseUrl: `${upstream.baseUrl}/v1`,
        apiKey: "context-provider-secret",
        protocolMode,
        model: "model-a",
      });

      const response = await requestGateway(gateway, lease.token, {
        model: "model-a",
        input: "continue",
        stream: true,
      });
      const events = await readSse(response);

      expect(response.status).toBe(200);
      expect(events).toEqual([
        {
          event: "response.failed",
          data: {
            type: "response.failed",
            sequence_number: 0,
            response: {
              status: "failed",
              error: {
                type: "invalid_request_error",
                code: "context_length_exceeded",
                message: "The request exceeded the model context window.",
              },
            },
          },
        },
      ]);
      expect(JSON.stringify(events)).not.toContain(
        "provider-private-context-diagnostic",
      );
      expect(JSON.stringify(events)).not.toContain("context-provider-secret");
    },
  );

  it("preserves context_length_exceeded for a non-streaming request without leaking provider details", async () => {
    const upstream = await startUpstream(async (_request, response) => {
      writeJson(response, 400, {
        error: {
          code: "context_length_exceeded",
          message: "provider-private-context-diagnostic",
        },
      });
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-context-non-stream",
      revision: 10,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "context-provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: "continue",
      stream: false,
    });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({
      error: {
        type: "invalid_request_error",
        code: "context_length_exceeded",
        message: "The request exceeded the model context window.",
      },
    });
    expect(JSON.stringify(body)).not.toContain(
      "provider-private-context-diagnostic",
    );
  });

  it.each([
    ["native_responses", "api_key_spend_limit_exceeded"],
    ["responses_tool_compat", "project_spend_limit_exceeded"],
    ["chat_completions_bridge", "organization_spend_limit_exceeded"],
  ] as const)("preserves the native spend limit code in %s without forwarding provider details", async (protocolMode, code) => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => (
      Response.json({
        error: { code, message: "private provider billing details" },
      }, { status: 429, headers: { "retry-after": "30" } })
    ));
    const gateway = await startGateway({ fetch: fetcher });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: `conversation-spend-${protocolMode}`,
      revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "spend-fixture-key",
      protocolMode,
      model: "model-a",
    });

    const response = await requestGateway(gateway, lease.token, { model: "model-a", input: "continue", stream: true });
    const body: unknown = await response.json();

    expect(response.status).toBe(429);
    expect(response.headers.has("retry-after")).toBe(false);
    expect(body).toMatchObject({ error: { code } });
    expect(JSON.stringify(body)).not.toContain("private provider billing details");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([
    ["native_responses", 429, "usage_limit_reached", "spend_limit_reached", true],
    ["responses_tool_compat", 429, "usage_limit_reached", "spend_limit_reached", true],
    ["chat_completions_bridge", 429, "usage_limit_reached", "spend_limit_reached", true],
    ["native_responses", 403, "usage_limit_reached", "spend_limit_reached", false],
    ["native_responses", 429, "rate_limit_error", "spend_limit_reached", false],
    ["native_responses", 429, "usage_limit_reached", "unknown", false],
  ] as const)("scopes Codex gateway spend limits to the native HTTP error in %s (%i, %s, %s)", async (
    protocolMode, status, type, code, recognized,
  ) => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => (
      Response.json({
        error: { type, code, message: "private provider billing details", account: "private account" },
      }, { status, headers: { "retry-after": "30" } })
    ));
    const gateway = await startGateway({ fetch: fetcher });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-gateway-spend",
      revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "spend-fixture-key",
      protocolMode,
      model: "model-a",
    });

    const response = await requestGateway(gateway, lease.token, { model: "model-a", input: "continue", stream: true });
    const body: unknown = await response.json();
    expect(response.status).toBe(status);
    expect(response.headers.has("retry-after")).toBe(false);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(JSON.stringify(body)).not.toContain("private");
    if (recognized) {
      expect(body).toEqual({ error: { type, code } });
    } else {
      expect(body).toMatchObject({ error: {
        type: "model_gateway_error",
        code: status === 429 ? "model_provider_rate_limited" : "model_provider_authentication_failed",
      } });
    }
  });

  it("keeps a sanitized error message for harness clients on a gateway spend limit", async () => {
    const gateway = await startGateway({
      fetch: async () => Response.json({
        error: { type: "usage_limit_reached", code: "spend_limit_reached", message: "private account" },
      }, { status: 429 }),
    });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "harness-spend", revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-key",
      protocolMode: "native_responses", model: "model-a", toolPolicy: "harness-builtin",
      onHarnessUsage: async () => {},
    });
    const response = await requestGateway(gateway, lease.token, { model: "model-a", input: "continue" });
    const body: unknown = await response.json();
    expect(response.status).toBe(429);
    expect(body).toMatchObject({ error: { code: "model_provider_rate_limited", message: expect.any(String) } });
    expect(JSON.stringify(body)).not.toContain("private account");
  });

  it("normalizes vLLM maximum context length errors as sanitized Responses failures", async () => {
    const upstream = await startUpstream(async (_request, response) => {
      writeJson(response, 400, {
        object: "error",
        message:
          "This model's maximum context length is 150000 tokens. However, you requested 0 output tokens and your prompt contains at least 150001 input tokens, for a total of at least 150001 tokens. Please reduce the length of the input prompt or the number of requested output tokens. (parameter=input_tokens, value=150001)",
        type: "BadRequestError",
        param: null,
        code: 400,
      });
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "conversation-context-vllm",
      revision: 11,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "vllm-provider-secret",
      protocolMode: "native_responses",
      model: "model-a",
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: "continue",
      stream: true,
    });
    const events = await readSse(response);

    expect(response.status).toBe(200);
    expect(events).toEqual([
      {
        event: "response.failed",
        data: {
          type: "response.failed",
          sequence_number: 0,
          response: {
            status: "failed",
            error: {
              type: "invalid_request_error",
              code: "context_length_exceeded",
              message: "The request exceeded the model context window.",
            },
          },
        },
      },
    ]);
    expect(JSON.stringify(events)).not.toContain("150001");
    expect(JSON.stringify(events)).not.toContain("vllm-provider-secret");
  });
});

async function startGateway(
  options: {
    edition?: LinkSenseEdition;
    fetch?: typeof fetch;
    logger?: Logger;
    requestBodyLimit?: number;
    incomingRequestBodyLimit?: number;
    webSocketQueueLimit?: number;
    webSocketQueueMessageLimit?: number;
    upstreamHeaderTimeoutMs?: number;
    upstreamIdleTimeoutMs?: number;
    onMemoryUsage?: (capture: RunnerMemoryUsageCapture) => Promise<void>;
    sensitiveDataRelay?: SensitiveDataRelay;
  } = {},
): Promise<ModelGateway> {
  const { logger = pino({ enabled: false }), ...gatewayOptions } = options;
  const gateway = new ModelGateway({
    logger,
    ...gatewayOptions,
  });
  await gateway.start();
  closers.push(() => gateway.close());
  return gateway;
}

async function malformedWebSocketUpgrade(
  gateway: ModelGateway,
  token: string,
  options: { key?: string; protocol?: string } = {},
): Promise<string> {
  const url = new URL(`${gateway.baseUrl}/responses`);
  const socket = createConnection({
    host: url.hostname,
    port: Number(url.port),
  });
  const chunks: Buffer[] = [];
  socket.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.once("connect", resolve);
  });
  const headers = [
      `GET ${url.pathname} HTTP/1.1`,
      `Host: ${url.host}`,
      "Connection: Upgrade",
      "Upgrade: websocket",
      "Sec-WebSocket-Version: 13",
      `Sec-WebSocket-Key: ${options.key ?? "invalid"}`,
      `Authorization: Bearer ${token}`,
    ];
  if (options.protocol) {
    headers.push(`Sec-WebSocket-Protocol: ${options.protocol}`);
  }
  socket.write([...headers, "", ""].join("\r\n"));
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.once("close", () => resolve());
  });
  return Buffer.concat(chunks).toString("utf8");
}

function createCapturingLogger(): {
  logger: Logger;
  logs: JsonObject[];
} {
  const logs: JsonObject[] = [];
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      for (const line of chunk.toString().split("\n")) {
        if (line === "") continue;
        const parsed: unknown = JSON.parse(line);
        if (isRecord(parsed)) logs.push(parsed);
      }
      callback();
    },
  });
  return { logger: pino({}, destination), logs };
}

async function startUpstream(
  handler: (
    request: IncomingMessage,
    response: ServerResponse,
  ) => Promise<void>,
): Promise<{ baseUrl: string; server: Server }> {
  const server = createServer((request, response) => {
    void handler(request, response).catch(() => {
      if (!response.headersSent) writeJson(response, 500, { error: "test" });
      else response.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("test upstream has no TCP address");
  }
  closers.push(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeAllConnections();
      }),
  );
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    server,
  };
}

async function startWebSocketUpstream(
  options: {
    responseHeaders?: Readonly<Record<string, string>>;
    rejectUpgradeStatus?: number;
    upgradePath?: string;
    onUpgrade?: (request: IncomingMessage) => void;
    onConnection?: (socket: WebSocket, request: IncomingMessage) => void;
    onHttpRequest?: (
      request: IncomingMessage,
      response: ServerResponse,
    ) => Promise<void>;
  } = {},
): Promise<{ baseUrl: string; server: Server }> {
  const webSocketServer = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
  });
  if (options.responseHeaders) {
    webSocketServer.on("headers", (headers) => {
      for (const [name, value] of Object.entries(options.responseHeaders!)) {
        headers.push(`${name}: ${value}`);
      }
    });
  }
  if (options.onConnection) {
    webSocketServer.on("connection", options.onConnection);
  }
  const server = createServer((request, response) => {
    void (
      options.onHttpRequest?.(request, response) ??
      Promise.resolve(writeJson(response, 404, { error: "not_found" }))
    ).catch(() => {
      if (!response.headersSent) writeJson(response, 500, { error: "test" });
      else response.destroy();
    });
  });
  server.on("upgrade", (request, socket, head) => {
    options.onUpgrade?.(request);
    const rejectedStatus = options.rejectUpgradeStatus ?? (options.upgradePath && request.url !== options.upgradePath ? 404 : undefined);
    if (rejectedStatus) {
      socket.end(
        [
          `HTTP/1.1 ${rejectedStatus} Service Unavailable`,
          "Connection: close",
          "Content-Length: 0",
          "",
          "",
        ].join("\r\n"),
      );
      return;
    }
    webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
      webSocketServer.emit("connection", webSocket, request);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("test WebSocket upstream has no TCP address");
  }
  closers.push(async () => {
    for (const client of webSocketServer.clients) client.terminate();
    await new Promise<void>((resolve, reject) => {
      webSocketServer.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
      server.closeAllConnections();
    });
  });
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    server,
  };
}

async function startForwardProxy(upstreamBaseUrl: string): Promise<{
  baseUrl: string;
  readonly httpRequests: number;
  readonly upgradeRequests: number;
}> {
  const origin = new URL(upstreamBaseUrl);
  const destination = { host: origin.hostname, port: Number(origin.port) };
  let httpRequests = 0;
  let upgradeRequests = 0;
  const sockets = new Set<Socket>();
  const server = createServer((request, response) => {
    httpRequests += 1;
    let target: URL;
    try {
      target = new URL(request.url ?? "");
      if (target.origin !== origin.origin) throw new Error("unexpected test upstream");
    } catch {
      writeJson(response, 400, { error: "invalid_proxy_target" });
      return;
    }
    const headers = { ...request.headers };
    delete headers["proxy-authorization"];
    delete headers["proxy-connection"];
    const upstream = requestHttp(
      { ...destination, path: `${target.pathname}${target.search}`, method: request.method, headers },
      (upstreamResponse) => {
        response.writeHead(
          upstreamResponse.statusCode ?? 502,
          upstreamResponse.headers,
        );
        upstreamResponse.pipe(response);
      },
    );
    upstream.on("error", () => {
      if (!response.headersSent) {
        writeJson(response, 502, { error: "proxy_upstream_failed" });
      } else {
        response.destroy();
      }
    });
    request.pipe(upstream);
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("connect", (request, downstream, head) => {
    httpRequests += 1;
    if (request.url !== origin.host) {
      downstream.destroy();
      return;
    }
    const upstream = createConnection(destination);
    sockets.add(upstream);
    upstream.once("close", () => sockets.delete(upstream));
    const terminateTunnel = () => {
      downstream.destroy();
      upstream.destroy();
    };
    downstream.once("error", terminateTunnel);
    upstream.once("error", terminateTunnel);
    upstream.once("connect", () => {
      downstream.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.byteLength > 0) upstream.write(head);
      downstream.pipe(upstream).pipe(downstream);
    });
  });
  server.on("upgrade", (request, downstream, head) => {
    upgradeRequests += 1;
    let target: URL;
    try {
      target = new URL(request.url ?? "");
      if (target.origin !== origin.origin) throw new Error("unexpected test upstream");
    } catch {
      downstream.destroy();
      return;
    }
    const upstream = createConnection(destination);
    sockets.add(upstream);
    upstream.once("close", () => sockets.delete(upstream));
    const terminateTunnel = () => {
      downstream.destroy();
      upstream.destroy();
    };
    downstream.once("error", terminateTunnel);
    upstream.once("error", terminateTunnel);
    upstream.once("connect", () => {
      const forwardedHeaders: string[] = [];
      for (let index = 0; index < request.rawHeaders.length; index += 2) {
        const name = request.rawHeaders[index];
        const value = request.rawHeaders[index + 1];
        if (!name || value === undefined) continue;
        const normalizedName = name.toLowerCase();
        if (
          normalizedName === "proxy-authorization" ||
          normalizedName === "proxy-connection"
        ) {
          continue;
        }
        forwardedHeaders.push(`${name}: ${value}`);
      }
      upstream.write(
        [
          `${request.method ?? "GET"} ${target.pathname}${target.search} HTTP/1.1`,
          ...forwardedHeaders,
          "",
          "",
        ].join("\r\n"),
      );
      if (head.byteLength > 0) upstream.write(head);
      downstream.pipe(upstream).pipe(downstream);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("test forward proxy has no TCP address");
  }
  closers.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
      server.closeAllConnections();
    });
  });
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    get httpRequests() {
      return httpRequests;
    },
    get upgradeRequests() {
      return upgradeRequests;
    },
  };
}

function setProxyEnvironment(proxyUrl: string): () => void {
  const names = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "all_proxy",
  ] as const;
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  process.env.HTTP_PROXY = proxyUrl;
  process.env.HTTPS_PROXY = proxyUrl;
  for (const name of names) {
    if (name !== "HTTP_PROXY" && name !== "HTTPS_PROXY") {
      delete process.env[name];
    }
  }
  return () => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

async function connectGatewayWebSocket(
  gateway: ModelGateway,
  token: string,
  headers: Record<string, string> = {},
): Promise<{ socket: WebSocket; response: IncomingMessage }> {
  const socket = new WebSocket(gatewayWebSocketUrl(gateway), {
    headers: { authorization: `Bearer ${token}`, ...headers },
    perMessageDeflate: false,
  });
  return await new Promise((resolve, reject) => {
    let response: IncomingMessage | undefined;
    const onError = (error: Error) => reject(error);
    socket.once("upgrade", (upgradeResponse) => {
      response = upgradeResponse;
    });
    socket.once("error", onError);
    socket.once("open", () => {
      socket.off("error", onError);
      socket.on("error", () => undefined);
      if (!response) {
        reject(new Error("test WebSocket opened without an upgrade response"));
        return;
      }
      resolve({ socket, response });
    });
  });
}

async function rejectedWebSocketStatus(
  gateway: ModelGateway,
  token: string,
): Promise<number | undefined> {
  const socket = new WebSocket(gatewayWebSocketUrl(gateway), {
    headers: { authorization: `Bearer ${token}` },
    perMessageDeflate: false,
  });
  return await new Promise((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    socket.once("error", onError);
    socket.once("unexpected-response", (_request, response) => {
      socket.off("error", onError);
      socket.on("error", () => undefined);
      const statusCode = response.statusCode;
      response.resume();
      response.once("end", () => {
        if (socket.readyState !== WebSocket.CLOSED) socket.terminate();
        resolve(statusCode);
      });
    });
  });
}

function gatewayWebSocketUrl(gateway: ModelGateway): string {
  const url = new URL(`${gateway.baseUrl}/responses`);
  url.protocol = "ws:";
  return url.toString();
}

function nextWebSocketJson(socket: WebSocket): Promise<JsonObject> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      socket.off("close", onClose);
      socket.off("error", onError);
      socket.off("message", onMessage);
    };
    const onClose = () => {
      cleanup();
      reject(new Error("test WebSocket closed before receiving a message"));
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onMessage = (data: WebSocket.RawData, isBinary: boolean) => {
      cleanup();
      if (isBinary) {
        reject(new Error("test WebSocket received a binary message"));
        return;
      }
      try {
        resolve(parseWebSocketJson(data.toString()));
      } catch (error) {
        reject(error instanceof Error ? error : new Error("invalid JSON"));
      }
    };
    socket.once("close", onClose);
    socket.once("error", onError);
    socket.once("message", onMessage);
  });
}

function parseWebSocketJson(value: string): JsonObject {
  const parsed: unknown = JSON.parse(value);
  if (!isRecord(parsed))
    throw new Error("test WebSocket data is not an object");
  return parsed;
}

function modelTransitionMetadata(
  nonce: string | null,
  compactionOverrides: JsonObject = {},
): string {
  return JSON.stringify({
    request_kind: "compaction",
    ...(nonce ? { linksense_transition_nonce: nonce } : {}),
    compaction: {
      trigger: "auto",
      reason: "comp_hash_changed",
      implementation: "responses",
      phase: "pre_turn",
      strategy: "memento",
      ...compactionOverrides,
    },
  });
}

function manualModelTransitionMetadata(): string {
  return JSON.stringify({
    request_kind: "compaction",
    compaction: {
      trigger: "manual",
      reason: "user_requested",
      implementation: "responses",
      phase: "standalone_turn",
      strategy: "memento",
    },
  });
}

function webSocketClosed(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve) => socket.once("close", () => resolve()));
}

async function closeWebSocket(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) return;
  const closed = webSocketClosed(socket);
  if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
  else socket.close();
  await closed;
}

function requestGateway(
  gateway: ModelGateway,
  token: string,
  body: JsonObject,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${gateway.baseUrl}/responses`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function singleHeader(
  request: IncomingMessage,
  name: string,
): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

async function readSse(
  response: Response,
): Promise<Array<{ event: string; data: JsonObject }>> {
  if (!response.body) throw new Error("test response has no body");
  const result: Array<{ event: string; data: JsonObject }> = [];
  for await (const event of parseSseStream(response.body)) {
    const data: unknown = JSON.parse(event.data);
    if (!isRecord(data)) throw new Error("test SSE data is not an object");
    result.push({ event: event.event ?? "message", data });
  }
  return result;
}

async function readJson(request: IncomingMessage): Promise<JsonObject> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!isRecord(parsed)) throw new Error("test request is not an object");
  return parsed;
}

function writeSse(
  response: ServerResponse,
  event: string,
  data: JsonObject,
): void {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function writeJson(
  response: ServerResponse,
  statusCode: number,
  data: JsonObject,
): void {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(data));
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
