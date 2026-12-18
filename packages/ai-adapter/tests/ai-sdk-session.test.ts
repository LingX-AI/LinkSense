import { randomBytes, randomUUID } from "node:crypto";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { HarnessTurnEvent } from "../src/harness-v2-session.js";
import { coreMcpServerKey } from "@linksense/shared";
import { MockLanguageModelV4, MockProviderV4, convertArrayToReadableStream } from "ai/test";
import { beforeEach, expect, it, vi } from "vitest";

import { openAiSdkSession } from "../src/ai-sdk-session.js";

const model = "fixture-model";
const mockState = vi.hoisted(() => ({
  provider: undefined as MockProviderV4 | undefined,
  calls: [] as unknown[],
}));

vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: (options: unknown) => {
    mockState.calls.push(options);
    if (mockState.provider === undefined) {
      throw new Error("No test provider configured");
    }
    return mockState.provider;
  },
}));

const previousProviders: unknown[] = [];
beforeEach(() => {
  const providerGlobal = globalThis as { AI_SDK_DEFAULT_PROVIDER?: unknown };
  previousProviders.push(providerGlobal.AI_SDK_DEFAULT_PROVIDER);
  mockState.provider = undefined;
  mockState.calls.length = 0;
  return () => {
    providerGlobal.AI_SDK_DEFAULT_PROVIDER = previousProviders.pop();
  };
});

it("rejects invalid AI SDK configuration and unsupported operations", async () => {
  const base = {
    sessionId: randomUUID(),
    workspace: tmpdir(),
    model,
    signal: AbortSignal.timeout(5_000),
    gatewayBaseUrl: "http://127.0.0.1:1/v1",
    gatewayToken: randomBytes(32).toString("base64url"),
    reasoningEffort: "max" as const,
  };
  for (const change of [
    { gatewayBaseUrl: "https://example.invalid/v1" },
    { gatewayToken: "" },
    { reasoningEffort: "ultra" as const },
    { collaborationMode: "plan" as const, goal: { objective: "mixed" } },
    {
      resumeFrom: {
        type: "resume-session" as const,
        harnessId: "ai-sdk" as const,
        specificationVersion: "harness-v2" as const,
        data: {},
      },
    },
  ]) {
    await expect(openAiSdkSession({ ...base, ...change })).rejects.toThrow();
  }
});

it("runs the AI SDK harness with core MCP tools and restores the global provider", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-ai-sdk-"));
  const token = randomBytes(32).toString("base64url");
  const marker = `core-${randomUUID()}`;
  const toolName = `mcp__${coreMcpServerKey}__fixture_core_tool`;
  const usage = {
    inputTokens: {
      total: 6,
      noCache: 6,
      cacheRead: 0,
      cacheWrite: 0,
    },
    outputTokens: { total: 3, text: 3, reasoning: 0 },
  };
  const mockModel = new MockLanguageModelV4({
    provider: "linksense",
    modelId: model,
    doStream: [
      {
        stream: convertArrayToReadableStream([
          { type: "stream-start", warnings: [] },
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName,
            input: JSON.stringify({ query: "hello" }),
          },
          {
            type: "finish",
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            usage,
          },
        ]),
      },
      {
        stream: convertArrayToReadableStream([
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "text-1" },
          { type: "text-delta", id: "text-1", delta: "final-answer" },
          { type: "text-end", id: "text-1" },
          {
            type: "finish",
            finishReason: { unified: "stop", raw: "stop" },
            usage,
          },
        ]),
      },
    ],
  });
  mockState.provider = new MockProviderV4({
    languageModels: { [model]: mockModel },
  });
  const providerGlobal = globalThis as { AI_SDK_DEFAULT_PROVIDER?: unknown };
  const sentinel = { sentinel: true };
  providerGlobal.AI_SDK_DEFAULT_PROVIDER = sentinel;
  const parts: HarnessTurnEvent[] = [];
  let session: Awaited<ReturnType<typeof openAiSdkSession>>["session"] | undefined;
  try {
    session = (await openAiSdkSession({
      sessionId: randomUUID(),
      workspace,
      model,
      signal: AbortSignal.timeout(15_000),
      gatewayBaseUrl: "http://127.0.0.1:4321/v1",
      gatewayToken: token,
      reasoningEffort: "max",
      mcpServers: {
        [coreMcpServerKey]: {
          command: process.execPath,
          args: [fileURLToPath(new URL("./fixtures/core-mcp-fixture-server.mjs", import.meta.url))],
          env: { LINKSENSE_FIXTURE_MARKER: marker },
        },
      },
    })).session;
    expect(mockState.calls).toEqual([{
      name: "linksense",
      baseURL: "http://127.0.0.1:4321/v1",
      apiKey: token,
    }]);
    expect(providerGlobal.AI_SDK_DEFAULT_PROVIDER).toBe(mockState.provider);
    await session.stream({
      prompt: "use the core tool",
      emit: (part) => { parts.push(part); },
    });
    expect(JSON.stringify(mockModel.doStreamCalls[1]?.prompt)).toContain(marker);
    expect(parts).toContainEqual(expect.objectContaining({
      type: "tool-call",
      toolName,
    }));
    expect(parts).toContainEqual(expect.objectContaining({
      type: "tool-result",
      toolName,
      isError: false,
    }));
    expect(parts.filter((part) => part.type === "text-delta")
      .map((part) => part.delta).join("")).toBe("final-answer");
    expect(parts.at(-1)).toMatchObject({
      type: "finish",
      finishReason: "stop",
    });
    await session.exportCheckpoint();
    expect(providerGlobal.AI_SDK_DEFAULT_PROVIDER).toBe(sentinel);
  } finally {
    await session?.close();
    providerGlobal.AI_SDK_DEFAULT_PROVIDER = sentinel;
    await rm(workspace, { recursive: true, force: true });
  }
});

it("restricts planning turns to read-only AI SDK tools", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-ai-sdk-plan-"));
  const usage = {
    inputTokens: { total: 6, noCache: 6, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 3, text: 3, reasoning: 0 },
  };
  const mockModel = new MockLanguageModelV4({
    provider: "linksense",
    modelId: model,
    doStream: [{
      stream: convertArrayToReadableStream([
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "text-1" },
        { type: "text-delta", id: "text-1", delta: "plan" },
        { type: "text-end", id: "text-1" },
        {
          type: "finish",
          finishReason: { unified: "stop", raw: "stop" },
          usage,
        },
      ]),
    }],
  });
  mockState.provider = new MockProviderV4({
    languageModels: { [model]: mockModel },
  });
  let session: Awaited<ReturnType<typeof openAiSdkSession>>["session"] | undefined;
  try {
    session = (await openAiSdkSession({
      sessionId: randomUUID(),
      workspace,
      model,
      signal: AbortSignal.timeout(10_000),
      gatewayBaseUrl: "http://127.0.0.1:4321/v1",
      gatewayToken: randomBytes(32).toString("base64url"),
      reasoningEffort: "max",
      collaborationMode: "plan",
    })).session;
    await session.stream({
      prompt: "plan",
      emit: () => undefined,
    });
    const names = mockModel.doStreamCalls[0]?.tools?.map((tool) => tool.name) ?? [];
    expect(names).toEqual(["readFile"]);
    await session.exportCheckpoint();
  } finally {
    await session?.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

it("delivers steering after a running AI SDK tool call", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-ai-sdk-steer-"));
  const usage = {
    inputTokens: { total: 6, noCache: 6, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 3, text: 3, reasoning: 0 },
  };
  const mockModel = new MockLanguageModelV4({
    provider: "linksense",
    modelId: model,
    doStream: [{
      stream: convertArrayToReadableStream([
        { type: "stream-start", warnings: [] },
        {
          type: "tool-call",
          toolCallId: "call-steer",
          toolName: "bash",
          input: JSON.stringify({ command: "sleep 0.5" }),
        },
        {
          type: "finish",
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
          usage,
        },
      ]),
    }, {
      stream: convertArrayToReadableStream([
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "text-2" },
        { type: "text-delta", id: "text-2", delta: "steered-answer" },
        { type: "text-end", id: "text-2" },
        {
          type: "finish",
          finishReason: { unified: "stop", raw: "stop" },
          usage,
        },
      ]),
    }],
  });
  mockState.provider = new MockProviderV4({
    languageModels: { [model]: mockModel },
  });
  const parts: HarnessTurnEvent[] = [];
  let session: Awaited<ReturnType<typeof openAiSdkSession>>["session"] | undefined;
  try {
    session = (await openAiSdkSession({
      sessionId: randomUUID(),
      workspace,
      model,
      signal: AbortSignal.timeout(15_000),
      gatewayBaseUrl: "http://127.0.0.1:4321/v1",
      gatewayToken: randomBytes(32).toString("base64url"),
      reasoningEffort: "max",
    })).session;
    const turn = session.stream({
      prompt: "run the tool",
      emit: (part) => { parts.push(part); },
    });
    if (!session.steer) throw new Error("AI SDK steering is unavailable");
    await vi.waitFor(() => expect(parts).toContainEqual(expect.objectContaining({
      type: "tool-call",
      toolName: "bash",
    })));
    await session.steer("new input during inference");
    await turn;
    expect(JSON.stringify(mockModel.doStreamCalls[1]?.prompt)).toContain("new input during inference");
    expect(parts.filter((part) => part.type === "text-delta")
      .map((part) => part.delta).join("")).toContain("steered-answer");
    await session.exportCheckpoint();
  } finally {
    await session?.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

it.each([false, true])("continues the same turn after a V2 tool decision (approved: %s)", async (approved) => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-ai-sdk-approval-"));
  const file = join(workspace, "approved.txt");
  const token = randomBytes(32).toString("base64url");
  const usage = {
    inputTokens: { total: 6, noCache: 6, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 3, text: 3, reasoning: 0 },
  };
  const mockModel = new MockLanguageModelV4({
    provider: "linksense",
    modelId: model,
    doStream: [{
      stream: convertArrayToReadableStream([
        { type: "stream-start", warnings: [] },
        { type: "tool-call", toolCallId: "gate", toolName: "bash", input: '{"command":"touch approved.txt"}' },
        { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage },
      ]),
    }, {
      stream: convertArrayToReadableStream([
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "text" },
        { type: "text-delta", id: "text", delta: "done" },
        { type: "text-end", id: "text" },
        { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
      ]),
    }],
  });
  mockState.provider = new MockProviderV4({ languageModels: { [model]: mockModel } });
  const approve = vi.fn().mockResolvedValue(approved);
  let session: Awaited<ReturnType<typeof openAiSdkSession>>["session"] | undefined;
  const emitted: HarnessTurnEvent[] = [];
  try {
    session = (await openAiSdkSession({
      sessionId: randomUUID(), workspace, model,
      signal: AbortSignal.timeout(15_000),
      gatewayBaseUrl: "http://127.0.0.1:4321/v1", gatewayToken: token,
      reasoningEffort: "low",
      host: { tools: {}, policy: { status: "user-approval" }, imageInput: false, environment: { HOME: workspace }, approve },
    })).session;
    await session.stream({ prompt: "use the fixture tool", emit: part => emitted.push(part) });
    expect(approve).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ toolName: "bash", toolCallId: "gate" }), expect.any(AbortSignal));
    if (approved) await expect(access(file)).resolves.toBeUndefined();
    else await expect(access(file)).rejects.toMatchObject({ code: "ENOENT" });
    expect(emitted.at(-1)).toMatchObject({ type: "finish", finishReason: "stop" });
    expect(JSON.stringify(mockModel.doStreamCalls[1]?.prompt).split("use the fixture tool")).toHaveLength(2);
    await session.exportCheckpoint();
  } finally {
    await session?.close();
    await rm(workspace, { recursive: true, force: true });
  }
});
