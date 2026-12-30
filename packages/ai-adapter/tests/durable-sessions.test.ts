import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HarnessSandboxAuthenticationError } from "@ai-sdk/harness";
import { beforeEach, describe, expect, it, vi } from "vitest";

type CapturedOptions = {
  id: string;
  harness: unknown;
  auth: (input: { sessionId: string }) => Promise<unknown>;
  prepareCall: (input: {
    options: { sessionId: string };
    model: unknown;
    [key: string]: unknown;
  }) => Promise<Record<string, unknown>>;
  getSandboxSession: (input: { sandboxId: string }) => Promise<unknown>;
  tools?: Record<string, unknown>;
  builtinToolApprovalPolicy?: unknown;
};

const state = vi.hoisted(() => ({
  agentOptions: new Map<string, CapturedOptions>(),
  settings: {} as Record<string, unknown>,
}));

vi.mock("@ai-sdk/harness/agent", () => ({
  HarnessAgent: class {
    constructor(options: CapturedOptions) {
      state.agentOptions.set(options.id, options);
    }
  },
}));

vi.mock("@ai-sdk/harness-ai-sdk", () => ({
  createAiSdk: (settings: unknown) => {
    state.settings["ai-sdk"] = settings;
    return { harnessId: "ai-sdk" };
  },
}));
vi.mock("@ai-sdk/harness-codex", () => ({
  createCodex: (settings: unknown) => {
    state.settings.codex = settings;
    return { harnessId: "codex" };
  },
}));
vi.mock("@ai-sdk/harness-claude-code", () => ({
  createClaudeCode: (settings: unknown) => {
    state.settings.claude = settings;
    return { harnessId: "claude" };
  },
}));
vi.mock("@ai-sdk/harness-pi", () => ({
  createPi: (settings: unknown) => {
    state.settings.pi = settings;
    return { harnessId: "pi" };
  },
}));

const {
  createDurableAiSdkAgent,
  DURABLE_AI_SDK_AGENT_ID,
} = await import("../src/ai-sdk-session.js");
const {
  createDurableCodexAgent,
  DURABLE_CODEX_AGENT_ID,
} = await import("../src/codex-session.js");
const {
  createDurableClaudeAgent,
  DURABLE_CLAUDE_AGENT_ID,
} = await import("../src/claude-session.js");
const {
  createDurablePiAgent,
  DURABLE_PI_AGENT_ID,
} = await import("../src/pi-session.js");
const { durableBuiltinToolApprovalPolicy, mergeHarnessInstructions } = await import("../src/harness-v2-session.js");

import type { Experimental_SandboxSession } from "@ai-sdk/provider-utils";
import type { DurableHarnessSessionContextBase, DurableHarnessWorld } from "../src/durable-agent.js";

const world = {} as DurableHarnessWorld;

function fakeSandbox(id: string) {
  return { sandboxId: id, defaultWorkingDirectory: `/workspace/${id}` } as unknown as Experimental_SandboxSession;
}

type TestContext = DurableHarnessSessionContextBase & {
  readonly instructions?: string | undefined;
  readonly contextWindow?: number | undefined;
  readonly collaborationMode?: "default" | "plan" | undefined;
};

function makeContext(sessionId: string, overrides: Record<string, unknown> = {}): TestContext {
  return {
    model: `model-${sessionId}`,
    reasoningEffort: "high" as const,
    gatewayBaseUrl: `http://127.0.0.1:${sessionId.length}/v1`,
    gatewayToken: `token-${sessionId}`,
    sandboxId: `sandbox-${sessionId}`,
    getSandbox: async () => fakeSandbox(sessionId),
    ...overrides,
  } as TestContext;
}

beforeEach(() => {
  state.agentOptions.clear();
  state.settings = {};
});

describe("durable harness agent definitions", () => {
  const sessionId = randomUUID();
  const workspace = "/home/linksense/task-" + sessionId;
  it("Codex Plan reads files that live only in the Worker", async () => {
    const worker = {
      defaultWorkingDirectory: workspace,
      readTextFile: vi.fn(async () => "project contents"),
    };
    const ctx = makeContext(sessionId, {
      workspace,
      collaborationMode: "plan",
      getSandbox: async () => worker,
    });
    createDurableCodexAgent({ world, resolveContext: () => ctx });
    const agent = state.agentOptions.get(DURABLE_CODEX_AGENT_ID)!;
    const prepared = await agent.prepareCall({ options: { sessionId }, model: "x" });
    const tool = agent.tools?.readFile as {
      execute: (args: unknown, opts: unknown) => Promise<unknown>;
    };
    const toolsContext = prepared.toolsContext as { readFile: unknown };
    const read = (path: string) => tool.execute({ path }, {
      messages: [],
      toolCallId: "read-1",
      context: toolsContext.readFile,
      experimental_sandbox: worker,
    });
    expect(JSON.stringify(await read("project.txt"))).toContain("project contents");
    await expect(read("../other-task.txt")).rejects.toThrow(/unavailable/u);
    expect(worker.readTextFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: "project.txt" }));
  });

  it("AI SDK can prepare authorized attachments only accessible on Worker", async () => {
    const ctx = makeContext(sessionId, {
      workspace,
      readableAttachmentPaths: ["/home/linksense/attachments/" + sessionId + ".txt"],
    });
    createDurableAiSdkAgent({ world, resolveContext: () => ctx });
    const agent = state.agentOptions.get(DURABLE_AI_SDK_AGENT_ID)!;
    const prepared = await agent.prepareCall({ options: { sessionId }, model: "x" });
    expect(prepared.builtinToolApprovalPolicy).toMatchObject({
      overrides: { fileReads: { status: "denied", rules: expect.arrayContaining([
        { path: ctx.readableAttachmentPaths?.[0], status: "approved" },
      ]) } },
    });
  });

  it("uses distinct stable Agent ids for the four Postgres World harnesses", () => {
    expect([
      DURABLE_AI_SDK_AGENT_ID,
      DURABLE_CODEX_AGENT_ID,
      DURABLE_CLAUDE_AGENT_ID,
      DURABLE_PI_AGENT_ID,
    ]).toEqual([
      "linksense-ai-sdk-v1",
      "linksense-codex-v1",
      "linksense-claude-v1",
      "linksense-pi-v1",
    ]);
  });

  it.each(["default", "plan"] as const)("restores missing Codex tools only on enabled %s turns of the same session", async (collaborationMode) => {
    const sessionId = randomUUID();
    let organizationMemoryEnabled = false;
    createDurableCodexAgent({ world, resolveContext: () => makeContext(sessionId, {
      collaborationMode, organizationMemoryEnabled,
      mcpServers: { linksense_core: { type: "http", url: "http://worker.invalid/core" } },
    }) });
    const settings = state.settings.codex as {
      codexConfig: (input: { sessionId: string }) => Promise<{ mcp_servers?: { linksense_core: { enabled_tools: string[]; tools?: unknown } } }>;
    };
    for (const enabled of [false, true, false]) {
      organizationMemoryEnabled = enabled;
      const config = await settings.codexConfig({ sessionId });
      expect(config.mcp_servers?.linksense_core.tools).toEqual(collaborationMode === "default" ? {
        list_capabilities: { approval_mode: "approve" },
        read_capability_skill: { approval_mode: "approve" },
        call_capability_tool: { approval_mode: "approve" },
      } : undefined);
      expect(config.mcp_servers?.linksense_core.enabled_tools ?? []).toEqual([
        ...(collaborationMode === "default" ? [
          "request_user_form", "view_image", "list_capabilities", "read_capability_skill", "call_capability_tool",
        ] : []),
        ...(enabled ? ["get_full_organization_memory", "get_organization_memory_entry"] : []),
        ...(enabled && collaborationMode === "default" ? ["propose_organization_memory_update"] : []),
      ]);
    }
  });

  it("resolves Codex per-session gateway, codex config, attachment fence and Plan policy", async () => {
    const sessionA = randomUUID();
    const sessionB = randomUUID();
    const contexts = new Map<string, TestContext>([
      [sessionA, makeContext(sessionA, {
        instructions: "instructions-a",
        contextWindow: 200_000,
        collaborationMode: "plan" as const,
      })],
      [sessionB, makeContext(sessionB, {
        instructions: "instructions-b",
        readableAttachmentPaths: ["/tmp/attachment-b.txt"],
        gatewayToken: "token-b",
      })],
    ]);
    createDurableCodexAgent({ world, resolveContext: (id) => contexts.get(id) });
    const agent = state.agentOptions.get(DURABLE_CODEX_AGENT_ID)!;
    const settings = state.settings.codex as {
      codexConfig: (input: { sessionId: string }) => Promise<Record<string, unknown>>;
    };

    await expect(settings.codexConfig({ sessionId: sessionA })).resolves.toEqual({
      model_context_window: 200_000,
      model_auto_compact_token_limit: 170_000,
      model_auto_compact_token_limit_scope: "total",
    });
    await expect(agent.auth({ sessionId: sessionA })).resolves.toMatchObject({
      mode: "direct",
      provider: "openai",
      env: {
        OPENAI_BASE_URL: contexts.get(sessionA)!.gatewayBaseUrl,
        OPENAI_API_KEY: `token-${sessionA}`,
      },
    });
    await expect(agent.auth({ sessionId: sessionB })).resolves.toMatchObject({
      env: { OPENAI_API_KEY: "token-b" },
    });
    await expect(agent.getSandboxSession({ sandboxId: sessionB })).resolves.toEqual(
      fakeSandbox(sessionB),
    );
    await expect(agent.auth({ sessionId: randomUUID() })).rejects.toThrow(/authorized/u);

    const planned = await agent.prepareCall({
      options: { sessionId: sessionA },
      model: "ignored",
    });
    expect(planned).toMatchObject({
      model: `model-${sessionA}`,
      reasoning: "high",
      instructions: mergeHarnessInstructions("instructions-a"),
      activeTools: ["readFile"],
      toolsContext: {
        readFile: {
          workspace: `/workspace/${sessionA}`,
          readableAttachmentPaths: [],
        },
      },
      builtinToolApprovalPolicy: { status: "denied" },
    });

    const attached = await agent.prepareCall({
      options: { sessionId: sessionB },
      model: "ignored",
    });
    expect(attached).toMatchObject({
      activeTools: ["shell", "apply_patch", "readFile"],
      toolsContext: {
        readFile: {
          readableAttachmentPaths: ["/tmp/attachment-b.txt"],
        },
      },
      builtinToolApprovalPolicy: {
        status: "denied",
        overrides: { fileEdits: { status: "denied" } },
      },
    });
    expect(agent.tools?.readFile).toBeDefined();
    expect(agent.builtinToolApprovalPolicy).toEqual({ status: "denied" });
  });

  it("rejects Codex unsupported combinations and unknown sessions", async () => {
    const ultra = randomUUID();
    const planGoal = randomUUID();
    const contexts = new Map<string, TestContext>([
      [ultra, makeContext(ultra, { reasoningEffort: "ultra" as const })],
      [planGoal, makeContext(planGoal, {
        collaborationMode: "plan" as const,
        goal: { objective: "ship" },
      })],
    ]);
    createDurableCodexAgent({ world, resolveContext: (id) => contexts.get(id) });
    const agent = state.agentOptions.get(DURABLE_CODEX_AGENT_ID)!;
    await expect(agent.prepareCall({ options: { sessionId: ultra }, model: "x" }))
      .rejects.toThrow(/ultra/u);
    await expect(agent.prepareCall({ options: { sessionId: planGoal }, model: "x" }))
      .rejects.toThrow(/planning turn/u);
    await expect(agent.prepareCall({ options: { sessionId: randomUUID() }, model: "x" }))
      .rejects.toThrow(/authorized/u);
  });

  it("isolates Claude config directories, gateway origins, tools and approvals per session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "linksense-durable-claude-"));
    const attachment = join(dir, "claude-attachment.txt");
    await writeFile(attachment, "attachment");
    try {
    const sessionA = randomUUID();
    const sessionB = randomUUID();
    const contexts = new Map<string, TestContext>([
      [sessionA, makeContext(sessionA, {
        gatewayBaseUrl: "http://127.0.0.1:4101/v1",
        collaborationMode: "plan" as const,
      })],
      [sessionB, makeContext(sessionB, {
        gatewayBaseUrl: "http://127.0.0.1:4102/v1",
        readableAttachmentPaths: [attachment],
        collaborationMode: "default" as const,
      })],
    ]);
    createDurableClaudeAgent({ world, resolveContext: (id) => contexts.get(id) });
    const agent = state.agentOptions.get(DURABLE_CLAUDE_AGENT_ID)!;
    const settings = state.settings.claude as {
      env: (input: { sessionId: string; sandboxHomeDir: string }) => Record<string, string>;
    };
    expect(settings.env({ sessionId: sessionA, sandboxHomeDir: "/home/owner" }))
      .toMatchObject({ CLAUDE_CONFIG_DIR: `/home/owner/.linksense/claude/${sessionA}` });
    expect(settings.env({ sessionId: sessionB, sandboxHomeDir: "/home/owner" }))
      .toMatchObject({ CLAUDE_CONFIG_DIR: `/home/owner/.linksense/claude/${sessionB}` });

    await expect(agent.auth({ sessionId: sessionA })).resolves.toEqual({
      mode: "direct",
      provider: "anthropic",
      env: {
        ANTHROPIC_BASE_URL: "http://127.0.0.1:4101",
        ANTHROPIC_AUTH_TOKEN: `token-${sessionA}`,
      },
    });
    await expect(agent.auth({ sessionId: sessionB })).resolves.toEqual({
      mode: "direct",
      provider: "anthropic",
      env: {
        ANTHROPIC_BASE_URL: "http://127.0.0.1:4102",
        ANTHROPIC_AUTH_TOKEN: `token-${sessionB}`,
      },
    });
    const planned = await agent.prepareCall({
      options: { sessionId: sessionA },
      model: "ignored",
    });
    expect(planned).toMatchObject({
      activeTools: ["Read"],
      builtinToolApprovalPolicy: { status: "denied" },
    });
    const normal = await agent.prepareCall({
      options: { sessionId: sessionB },
      model: "ignored",
    });
    expect(normal).toMatchObject({
      activeTools: ["Read", "Write", "Edit", "Glob", "Grep"],
      builtinToolApprovalPolicy: { status: "approved", overrides: { fileReads: { status: "denied" } } },
    });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("builds Pi provider from the session lease and keeps A/B models and leases separate", async () => {
    const sessionA = randomUUID();
    const sessionB = randomUUID();
    const contexts = new Map<string, TestContext>([
      [sessionA, makeContext(sessionA, {
        gatewayBaseUrl: "http://127.0.0.1:5101/v1",
        contextWindow: 111_000,
      })],
      [sessionB, makeContext(sessionB, {
        gatewayBaseUrl: "http://127.0.0.1:5102/v1",
        contextWindow: 222_000,
      })],
    ]);
    createDurablePiAgent({ world, resolveContext: (id) => contexts.get(id) });
    const agent = state.agentOptions.get(DURABLE_PI_AGENT_ID)!;
    const settings = state.settings.pi as {
      providers: (input: { sessionId: string; authentication: unknown }) => Promise<{
        linksense: {
          baseUrl: string;
          apiKey: string;
          models: Array<{ id: string; contextWindow: number }>;
        };
      }>;
    };
    const providersA = await settings.providers({ sessionId: sessionA, authentication: {} });
    const providersB = await settings.providers({ sessionId: sessionB, authentication: {} });
    expect(providersA.linksense).toMatchObject({
      baseUrl: "http://127.0.0.1:5101/v1",
      apiKey: `token-${sessionA}`,
      models: [{ id: `model-${sessionA}`, contextWindow: 111_000 }],
    });
    expect(providersB.linksense).toMatchObject({
      baseUrl: "http://127.0.0.1:5102/v1",
      apiKey: `token-${sessionB}`,
      models: [{ id: `model-${sessionB}`, contextWindow: 222_000 }],
    });
    expect(providersA.linksense.models[0]?.id).not.toBe(providersB.linksense.models[0]?.id);

    const normal = await agent.prepareCall({
      options: { sessionId: sessionA },
      model: "ignored",
    });
    expect(normal).toMatchObject({
      model: `linksense/model-${sessionA}`,
      activeTools: ["read", "write", "edit", "bash", "grep", "find", "ls"],
      builtinToolApprovalPolicy: { status: "approved" },
    });
    await expect(agent.auth({ sessionId: sessionB })).resolves.toMatchObject({
      mode: "direct",
      provider: "openai",
      env: {
        OPENAI_API_KEY: `token-${sessionB}`,
        OPENAI_BASE_URL: "http://127.0.0.1:5102/v1",
      },
    });
  });

  it("applies Plan and attachment fences to the durable AI SDK agent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "linksense-durable-ai-sdk-"));
    const attachment = join(dir, "ai-sdk-attachment.txt");
    await writeFile(attachment, "attachment");
    try {
    const sessionA = randomUUID();
    const sessionB = randomUUID();
    const contexts = new Map<string, TestContext>([
      [sessionA, makeContext(sessionA, { collaborationMode: "plan" as const })],
      [sessionB, makeContext(sessionB, {
        readableAttachmentPaths: [attachment],
      })],
    ]);
    createDurableAiSdkAgent({ world, resolveContext: (id) => contexts.get(id) });
    const agent = state.agentOptions.get(DURABLE_AI_SDK_AGENT_ID)!;
    expect(agent.builtinToolApprovalPolicy).toEqual({ status: "denied" });
    const planned = await agent.prepareCall({
      options: { sessionId: sessionA },
      model: "ignored",
    });
    expect(planned).toMatchObject({
      activeTools: ["readFile"],
      builtinToolApprovalPolicy: { status: "denied", overrides: { fileReads: { status: "denied" } } },
    });
    const attached = await agent.prepareCall({
      options: { sessionId: sessionB },
      model: "ignored",
    });
    expect(attached.builtinToolApprovalPolicy).toMatchObject({
      status: "approved",
      overrides: { fileReads: { status: "denied" } },
    });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps Codex attachment policy stricter than the other adapters", async () => {
    await expect(durableBuiltinToolApprovalPolicy({
      planning: false,
      readableAttachmentPaths: ["/tmp/a"],
      codex: true,
    })).resolves.toEqual({
      status: "denied",
      overrides: { fileEdits: { status: "denied", rules: [{ path: "$WORKDIR/**", status: "approved" }] } },
    });
    await expect(durableBuiltinToolApprovalPolicy({
      planning: true,
      readableAttachmentPaths: [],
    })).resolves.toMatchObject({ status: "denied" });
    await expect(durableBuiltinToolApprovalPolicy({
      planning: false,
      readableAttachmentPaths: [],
    })).resolves.toEqual({ status: "approved" });
  });

  it("throws non-retryable HarnessSandboxAuthenticationError when a durable session context is revoked", async () => {
    const sid = randomUUID();
    const missingContext = async () => undefined;
    createDurableCodexAgent({ world, resolveContext: missingContext });
    createDurableAiSdkAgent({ world, resolveContext: missingContext });
    createDurableClaudeAgent({ world, resolveContext: missingContext });
    createDurablePiAgent({ world, resolveContext: missingContext });

    const codexAgent = state.agentOptions.get(DURABLE_CODEX_AGENT_ID)!;
    const aiSdkAgent = state.agentOptions.get(DURABLE_AI_SDK_AGENT_ID)!;
    const claudeAgent = state.agentOptions.get(DURABLE_CLAUDE_AGENT_ID)!;
    const piAgent = state.agentOptions.get(DURABLE_PI_AGENT_ID)!;
    const codexSettings = state.settings.codex as {
      codexConfig: (input: { sessionId: string }) => Promise<unknown>;
    };
    const piSettings = state.settings.pi as {
      providers: (input: { sessionId: string; authentication: unknown }) => Promise<unknown>;
    };

    const checks: Array<() => Promise<unknown>> = [
      () => codexAgent.auth({ sessionId: sid }),
      () => codexAgent.prepareCall({ options: { sessionId: sid }, model: "m" }),
      () => codexAgent.getSandboxSession({ sandboxId: sid }),
      () => codexSettings.codexConfig({ sessionId: sid }),
      () => aiSdkAgent.auth({ sessionId: sid }),
      () => aiSdkAgent.prepareCall({ options: { sessionId: sid }, model: "m" }),
      () => aiSdkAgent.getSandboxSession({ sandboxId: sid }),
      () => claudeAgent.auth({ sessionId: sid }),
      () => claudeAgent.prepareCall({ options: { sessionId: sid }, model: "m" }),
      () => claudeAgent.getSandboxSession({ sandboxId: sid }),
      () => piAgent.auth({ sessionId: sid }),
      () => piAgent.prepareCall({ options: { sessionId: sid }, model: "m" }),
      () => piAgent.getSandboxSession({ sandboxId: sid }),
      () => piSettings.providers({ sessionId: sid, authentication: {} }),
    ];
    for (const run of checks) {
      const error = await run().then(
        () => undefined,
        (err: unknown) => err,
      );
      expect(HarnessSandboxAuthenticationError.isInstance(error)).toBe(true);
      expect((error as Error).message).toContain(sid);
      expect((error as Error).message).toContain("no longer authorized");
    }
  });
});
