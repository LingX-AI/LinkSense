import { randomBytes, randomUUID } from "node:crypto";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import type { HarnessTurnEvent } from "../src/harness-v2-session.js";
import { coreMcpServerKey } from "@linksense/shared";
import { MockLanguageModelV4, MockProviderV4, convertArrayToReadableStream } from "ai/test";
import { beforeEach, expect, it, vi } from "vitest";

import { openAiSdkSession } from "../src/ai-sdk-session.js";

const model = "fixture-model";
const mockState = vi.hoisted(() => ({
  provider: undefined as MockProviderV4 | undefined,
}));

vi.mock("ai", async () => {
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    createGateway: () => {
      if (mockState.provider === undefined) throw new Error("No test provider configured");
      return (modelId: string) => mockState.provider!.languageModel(modelId);
    },
  };
});

beforeEach(() => {
  mockState.provider = undefined;
});

function mockSteps(...steps: (string | Extract<LanguageModelV4StreamPart, { type: "tool-call" }>)[]) {
  const mockModel = new MockLanguageModelV4({
    provider: "linksense", modelId: model,
    doStream: steps.map(step => ({
      stream: convertArrayToReadableStream<LanguageModelV4StreamPart>([
        { type: "stream-start", warnings: [] },
        ...(typeof step === "string" ? [
          { type: "text-start" as const, id: "text" },
          { type: "text-delta" as const, id: "text", delta: step },
          { type: "text-end" as const, id: "text" },
        ] : [step]),
        {
          type: "finish",
          finishReason: typeof step === "string"
            ? { unified: "stop", raw: "stop" }
            : { unified: "tool-calls", raw: "tool_calls" },
          usage: {
            inputTokens: { total: 6, noCache: 6, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 3, text: 3, reasoning: 0 },
          },
        },
      ]),
    })),
  });
  mockState.provider = new MockProviderV4({ languageModels: { [model]: mockModel } });
  return mockModel;
}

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

it("runs the AI SDK harness with core MCP tools and leaves the global provider untouched", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-ai-sdk-"));
  const token = randomBytes(32).toString("base64url");
  const marker = `core-${randomUUID()}`;
  const toolName = `mcp__${coreMcpServerKey}__fixture_core_tool`;
  const mockModel = mockSteps({
    type: "tool-call", toolCallId: "call-1", toolName, input: JSON.stringify({ query: "hello" }),
  }, "final-answer");
  const previous = globalThis.AI_SDK_DEFAULT_PROVIDER;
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
    expect(globalThis.AI_SDK_DEFAULT_PROVIDER).toBe(previous);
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
      outcome: "completed",
    }));
    expect(parts.filter((part) => part.type === "text-delta")
      .map((part) => part.delta).join("")).toBe("final-answer");
    expect(parts.at(-1)).toMatchObject({
      type: "finish",
      finishReason: "stop",
    });
    await session.exportCheckpoint();
    expect(globalThis.AI_SDK_DEFAULT_PROVIDER).toBe(previous);
  } finally {
    await session?.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

it("emits a file change for an AI SDK writeFile tool", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-ai-sdk-file-change-"));
  const path = "package.json";
  await writeFile(join(workspace, path), '{"version":"0.0.0"}\n');
  const next = '{"version":"0.0.1"}\n';
  const mockModel = mockSteps({
    type: "tool-call", toolCallId: "write-1", toolName: "writeFile",
    input: JSON.stringify({ path, content: next }),
  }, "done");
  const parts: HarnessTurnEvent[] = [];
  let session: Awaited<ReturnType<typeof openAiSdkSession>>["session"] | undefined;
  try {
    session = (await openAiSdkSession({
      sessionId: randomUUID(), workspace, model,
      signal: AbortSignal.timeout(15_000),
      gatewayBaseUrl: "http://127.0.0.1:4321/v1",
      gatewayToken: randomBytes(32).toString("base64url"),
      reasoningEffort: "max",
      host: { tools: {}, environment: {}, imageInput: true, approve: async () => false },
    })).session;
    await session.stream({ prompt: "update the version", emit: part => parts.push(part) });
    expect(await access(join(workspace, path))).toBeUndefined();
    expect(parts).toContainEqual({
      type: "file-change", toolCallId: "write-1", files: [{
        path, operation: "update", before: '{"version":"0.0.0"}\n', after: next,
      }],
    });
    expect(mockModel.doStreamCalls).toHaveLength(2);
    const requestUsage = {
      type: "usage", inputTokens: 6, outputTokens: 3,
      cachedInputTokens: 0, cacheWriteTokens: 0, reasoningOutputTokens: 0,
    };
    expect(parts.filter(part => part.type === "usage")).toEqual([requestUsage, requestUsage]);
    await session.exportCheckpoint();
  } finally {
    await session?.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

it("restricts planning turns to read-only AI SDK tools", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-ai-sdk-plan-"));
  const mockModel = mockSteps("plan");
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
  const mockModel = mockSteps({
    type: "tool-call", toolCallId: "call-steer", toolName: "bash", input: JSON.stringify({ command: "sleep 0.5" }),
  }, "steered-answer");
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
    const preview = { type: "commandExecution" as const, command: "sleep 0.5", commandActions: [] };
    const plan = [{ step: "Run the test tool", status: "inProgress" as const }];
    const projectToolPreview = vi.fn(() => preview);
    const projectToolPlan = vi.fn(() => plan);
    const artifactRef = { key: "a".repeat(64), display_name: "report.txt" };
    const projectArtifactRef = vi.fn(() => artifactRef);
    const turn = session.stream({
      prompt: "run the tool",
      emit: (part) => { parts.push(part); },
      projectToolPreview,
      projectToolPlan,
      projectArtifactRef,
    });
    if (!session.steer) throw new Error("AI SDK steering is unavailable");
    await vi.waitFor(() => expect(parts).toContainEqual(expect.objectContaining({
      type: "tool-call",
      toolName: "bash",
      canonicalKind: "shell",
      preview,
      plan,
      artifactRef,
    })));
    expect(projectToolPreview).toHaveBeenCalledWith(expect.objectContaining({ input: { command: "sleep 0.5" } }));
    expect(projectArtifactRef).toHaveBeenCalledWith(expect.objectContaining({ input: { command: "sleep 0.5" } }));
    expect(projectToolPlan).toHaveBeenCalledWith(expect.objectContaining({ input: { command: "sleep 0.5" } }));
    const toolCall = parts.find((part) => part.type === "tool-call");
    expect(toolCall).not.toHaveProperty("input");
    expect(toolCall).not.toHaveProperty("toolMetadata");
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
  const mockModel = mockSteps({
    type: "tool-call", toolCallId: "gate", toolName: "bash", input: '{"command":"touch approved.txt"}',
  }, "done");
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

it("compacts old history on the session model, hides the summary, and resumes without replaying it", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-ai-sdk-compact-"));
  const options = {
    sessionId: randomUUID(), workspace, model, signal: AbortSignal.timeout(10_000),
    gatewayBaseUrl: "http://127.0.0.1:4321/v1", gatewayToken: randomBytes(32).toString("base64url"),
    host: { tools: {}, imageInput: false, environment: { HOME: workspace }, approve: async () => false },
  };
  const parts: HarnessTurnEvent[] = [];
  const emit = (part: HarnessTurnEvent) => parts.push(part);
  const mockModel = mockSteps("old-answer", "private-summary", "new-answer", "resumed");
  const unexpectedRoutes: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    unexpectedRoutes.push(String(url));
    return new Response(null, { status: 403 });
  });
  let session: Awaited<ReturnType<typeof openAiSdkSession>>["session"] | undefined;
  try {
    session = (await openAiSdkSession(options)).session;
    await session.stream({ prompt: "old-detail" + "a".repeat(8_000), emit });
    const previous = await session.exportCheckpoint();
    expect(mockModel.doStreamCalls).toHaveLength(1);
    const resume = { ...options, contextWindow: 4096, resumeFrom: previous };
    const prompt = "new-detail" + "b".repeat(14_000);
    const stop = new AbortController();
    session = (await openAiSdkSession(resume)).session;
    const summarize = vi.spyOn(mockModel, "doStream").mockImplementationOnce(async () => {
      stop.abort();
      throw stop.signal.reason;
    });
    await expect(session.stream({ prompt, emit, abortSignal: stop.signal })).rejects.toThrow();
    expect(summarize).toHaveBeenCalledOnce();
    expect(JSON.stringify(summarize.mock.calls[0]?.[0].prompt)).toContain("old-detail");
    await expect(session.exportCheckpoint()).rejects.toThrow("No completed harness turn");
    await expect(session.steer?.("late")).rejects.toThrow("No active turn");
    await session.close();
    summarize.mockRestore();
    session = (await openAiSdkSession(resume)).session;
    try {
      await session.stream({ prompt, emit });
    } finally {
      expect(unexpectedRoutes).toEqual([]);
    }
    expect(mockModel.doStreamCalls).toHaveLength(3);
    expect(JSON.stringify(mockModel.doStreamCalls[1]?.prompt)).toContain("old-detail");
    const after = JSON.stringify(mockModel.doStreamCalls[2]?.prompt);
    expect(after).toContain("private-summary");
    expect(after).toContain("new-detail");
    expect(after).not.toContain("old-detail");
    expect(parts).toContainEqual(expect.objectContaining({ type: "compaction" }));
    const compacted = await session.exportCheckpoint();
    expect(JSON.stringify(compacted)).not.toContain(options.gatewayToken);
    session = (await openAiSdkSession({ ...options, contextWindow: 128_000, resumeFrom: compacted })).session;
    await session.stream({ prompt: "continue", emit });
    expect(mockModel.doStreamCalls).toHaveLength(4);
    expect(JSON.stringify(mockModel.doStreamCalls[3]?.prompt)).toContain("private-summary");
    expect(JSON.stringify(parts)).not.toContain("private-summary");
    await session.exportCheckpoint();
  } finally {
    vi.unstubAllGlobals();
    await session?.close();
    await rm(workspace, { recursive: true, force: true });
  }
});
