import { randomBytes, randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AiSdkDefaultBuiltinTools } from "@ai-sdk/harness-ai-sdk/builtin-tools";
import type { HarnessTurnEvent } from "../src/harness-v2-session.js";
import { expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
  codexSettings: undefined as unknown,
  agentOptions: undefined as unknown,
  prompts: [] as string[],
  steerPrompts: [] as string[],
}));

vi.mock("@ai-sdk/harness-codex", () => ({
  createCodex: (settings: unknown) => {
    mockState.codexSettings = settings;
    return { harnessId: "codex" };
  },
}));

vi.mock("@ai-sdk/harness/agent", () => ({
  HarnessAgent: class {
    constructor(options: unknown) {
      mockState.agentOptions = options;
    }

    async createSession() {
      return { id: "codex-session" };
    }

    async stream(input: { prompt: string }) {
      mockState.prompts.push(input.prompt);
      return {
        fullStream: (async function* () {
          yield { type: "reasoning-start", id: "summary" };
          yield { type: "reasoning-delta", id: "summary", text: "Checking files", providerMetadata: { signature: "private" } };
          yield { type: "reasoning-end", id: "summary" };
          yield { type: "text-delta", id: "answer", text: "codex-answer" };
          yield {
            type: "finish-step",
            response: { modelId: "provider-reported-alias" },
            usage: {
              inputTokens: 2, outputTokens: 1, raw: { totalTokens: 4, apiKey: "unexpected-private-field" },
              inputTokenDetails: { cacheReadTokens: 1 },
              outputTokenDetails: { reasoningTokens: 1 },
            },
          };
          yield {
            type: "finish",
            finishReason: "stop",
            rawFinishReason: "stop",
            totalUsage: {
              inputTokens: 2,
              inputTokenDetails: {
                noCacheTokens: 2,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
              },
              outputTokens: 1,
              outputTokenDetails: {
                reasoningTokens: 0,
                textTokens: 1,
              },
            },
          };
        })(),
      };
    }

    async steer(input: { prompt: string }) {
      mockState.steerPrompts.push(input.prompt);
    }

    async cancel() {}

    async exportCheckpoint() {
      return { runId: "codex-run", data: { cursor: 1 } };
    }
  },
}));

const { openCodexSession } = await import("../src/codex-session.js");

function input(workspace: string, overrides: Record<string, unknown> = {}) {
  return {
    sessionId: randomUUID(),
    workspace,
    model: "fixture-model",
    signal: AbortSignal.timeout(10_000),
    gatewayBaseUrl: "http://127.0.0.1:4321/v1",
    gatewayToken: randomBytes(32).toString("base64url"),
    reasoningEffort: "max" as const,
    ...overrides,
  };
}

it("runs the official Codex V2 harness with gateway auth, tools, and steering", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-codex-session-"));
  const parts: HarnessTurnEvent[] = [];
  let session: Awaited<ReturnType<typeof openCodexSession>>["session"] | undefined;
  try {
    session = (await openCodexSession(input(workspace, {
      contextWindow: 100000,
      toolEnvironment: { PATH: "/usr/bin:/bin", BASH_ENV: "/tmp/bash-env" },
      host: { tools: {}, environment: {}, imageInput: true, approve: async () => false },
    }))).session;
    const agent = mockState.agentOptions as {
      auth: unknown;
      builtinToolApprovalPolicy: unknown;
      harness: unknown;
    };
    expect(mockState.codexSettings).toEqual({
      webSearch: false,
      codexConfig: { model_context_window: 100000, model_auto_compact_token_limit: 85000, model_auto_compact_token_limit_scope: "total" },
    });
    expect(agent).toMatchObject({
      harness: { harnessId: "codex" },
      auth: {
        mode: "direct",
        provider: "openai",
        env: {
          OPENAI_BASE_URL: "http://127.0.0.1:4321/v1",
          OPENAI_API_KEY: expect.any(String),
        },
      },
      builtinToolApprovalPolicy: { status: "approved" },
    });

    const turn = session.stream({
      prompt: "hello",
      emit: (part) => { parts.push(part); },
    });
    await session.steer?.("change direction");
    await turn;
    expect(mockState.prompts).toEqual(["hello"]);
    expect(mockState.steerPrompts).toEqual(["change direction"]);
    expect(parts).toContainEqual({ type: "reasoning-delta", id: "summary", delta: "Checking files" });
    expect(parts).toContainEqual({ type: "reasoning-end", id: "summary" });
    expect(parts).toContainEqual({
      type: "text-delta",
      id: "answer",
      delta: "codex-answer",
    });
    expect(parts).toContainEqual({
      type: "usage", inputTokens: 2, outputTokens: 1,
      cachedInputTokens: 1, reasoningOutputTokens: 1, requestTotalTokens: 4,
    });
    expect(JSON.stringify(parts)).not.toMatch(/provider-reported-alias|unexpected-private-field/u);
    expect(await session.exportCheckpoint()).toMatchObject({
      harnessId: "codex",
      data: { runId: "codex-run", data: { cursor: 1 } },
    });
  } finally {
    await session?.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

it("lets Codex Plan read workspace files and only the attachments named for that turn", async () => {
  const root = await mkdtemp(join(tmpdir(), "linksense-codex-plan-"));
  const workspace = join(root, "workspace");
  const attachment = join(root, "attachment.txt");
  const linkedAttachment = join(root, "linked-attachment.txt");
  const otherFile = join(root, "other.txt");
  let session: Awaited<ReturnType<typeof openCodexSession>>["session"] | undefined;
  try {
    await mkdir(workspace);
    await Promise.all([
      writeFile(join(workspace, "project.txt"), "project contents"),
      writeFile(attachment, "declared attachment contents"),
      writeFile(otherFile, "other file contents"),
      writeFile(join(workspace, "large.txt"), Buffer.alloc(2 * 1024 * 1024, 65)),
      symlink(join(workspace, "project.txt"), join(workspace, "linked.txt")),
      symlink(root, join(workspace, "linked-directory")),
      symlink(otherFile, linkedAttachment),
    ]);
    await link(otherFile, join(workspace, "hard-link.txt"));
    session = (await openCodexSession(input(workspace, {
      collaborationMode: "plan",
      readableAttachmentPaths: [attachment, linkedAttachment],
    }))).session;
    expect(mockState.agentOptions).toMatchObject({
      builtinToolApprovalPolicy: { status: "denied" },
    });
    const options = mockState.agentOptions as { tools: { readFile?: AiSdkDefaultBuiltinTools["readFile"] } };
    const execute = options.tools.readFile?.execute;
    if (!execute) throw new Error("Codex Plan did not expose a file reader");
    const read = async (path: string) => execute({ path }, { toolCallId: "plan-read", messages: [], context: undefined });

    await expect(read("project.txt")).resolves.toMatchObject({ content: "1\tproject contents" });
    await expect(read("../attachment.txt")).resolves.toMatchObject({ content: "1\tdeclared attachment contents" });
    await expect(read(otherFile)).rejects.toThrow();
    await expect(read(linkedAttachment)).rejects.toThrow();
    await expect(read("linked.txt")).rejects.toThrow();
    await expect(read("linked-directory/attachment.txt")).rejects.toThrow();
    await expect(read("hard-link.txt")).rejects.toThrow();
    await expect(read("large.txt")).rejects.toThrow();
    expect(Object.keys(options.tools)).toEqual(["readFile"]);
  } finally {
    await session?.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps workspace patching available with an external attachment and omits the reader in public sessions", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-codex-attachment-"));
  try {
    const attachment = join(workspace, "fixture.txt");
    await writeFile(attachment, "fixture");
    const normal = await openCodexSession(input(workspace, { readableAttachmentPaths: [attachment] }));
    try {
      expect(mockState.agentOptions).toMatchObject({
        tools: { readFile: { execute: expect.any(Function) } },
        builtinToolApprovalPolicy: {
          status: "denied",
          overrides: {
            fileEdits: {
              status: "denied",
              rules: [{ path: "$WORKDIR/**", status: "approved" }],
            },
          },
        },
      });
      expect(mockState.agentOptions).not.toHaveProperty("builtinToolApprovalPolicy.overrides.fileReads");
    } finally {
      await normal.session.close();
    }
    const publicTurn = await openCodexSession(input(workspace, { disableBuiltinTools: true }));
    try {
      expect(mockState.agentOptions).toMatchObject({ tools: {}, builtinToolApprovalPolicy: { status: "denied" } });
      expect(mockState.agentOptions).not.toHaveProperty("tools.readFile");
      expect(mockState.codexSettings).toMatchObject({
        webSearch: false, codexConfig: { "features.shell_tool": false, "features.shell_snapshot": false },
      });
    } finally {
      await publicTurn.session.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

it("rejects unsupported reasoning and invalid gateway configuration", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-codex-invalid-"));
  try {
    await expect(openCodexSession(input(workspace, {
      reasoningEffort: "ultra",
    }))).rejects.toThrow();
    await expect(openCodexSession(input(workspace, {
      gatewayBaseUrl: "https://example.invalid/v1",
    }))).rejects.toThrow();
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
