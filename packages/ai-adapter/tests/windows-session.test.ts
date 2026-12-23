import { randomBytes, randomUUID } from "node:crypto";
import { win32 } from "node:path";
import type { AiSdkDefaultBuiltinTools } from "@ai-sdk/harness-ai-sdk/builtin-tools";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { openCodexSession } from "../src/codex-session.js";
import { durableBuiltinToolApprovalPolicy } from "../src/harness-v2-session.js";
import { openPiSession } from "../src/pi-session.js";

type AgentOptions = { tools: Pick<AiSdkDefaultBuiltinTools, "readFile"> };
const capture = vi.hoisted(() => ({
  options: vi.fn<(options: AgentOptions) => void>(),
  realpath: vi.fn(async (path: string) => path),
  open: vi.fn<(path: string, flags: number) => Promise<never>>(async () => { throw new Error("reached native reader"); }),
}));
vi.mock("node:path", async (load) => {
  const { win32 } = await load<typeof import("node:path")>();
  return { ...win32, default: win32 };
});
vi.mock("node:fs/promises", async (load) => ({
  ...await load<typeof import("node:fs/promises")>(),
  realpath: capture.realpath,
  lstat: async () => ({ isDirectory: () => true }),
  open: capture.open,
}));
vi.mock("@ai-sdk/harness/agent", () => ({
  HarnessAgent: class {
    constructor(options: AgentOptions) { capture.options(options); }
    async createSession() { return {}; }
  },
}));

const home = "D:\\Team Data\\home";
const attachment = win32.join(home, "workspace", "notes[1].txt");
const settings = {
  sessionId: randomUUID(), workspace: win32.join(home, "projects", "one"),
  readableAttachmentPaths: [attachment], signal: new AbortController().signal,
  gatewayBaseUrl: "http://127.0.0.1:9/v1", gatewayToken: randomBytes(32).toString("base64url"),
  model: "fixture", reasoningEffort: "low" as const,
};
beforeEach(() => {
  vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each(["default", "plan"] as const)("limits %s reads to the Windows workspace and named attachments", async collaborationMode => {
  const { session } = await openPiSession({ ...settings, collaborationMode });
  try {
    expect(capture.options.mock.calls[0]?.[0]).toMatchObject({
      builtinToolApprovalPolicy: { overrides: { fileReads: { status: "denied", rules: [
        { path: "$WORKDIR/**", status: "approved" },
        { path: "/d/Team Data/home/workspace/notes\\[1\\].txt", status: "approved" },
      ] } } },
    });
  } finally {
    await session.close();
  }
});

it("builds durable Windows attachment rules without resolving Worker files on the Controller", async () => {
  const policy = await durableBuiltinToolApprovalPolicy({
    planning: true,
    readableAttachmentPaths: [attachment],
  });
  expect(policy).toMatchObject({
    status: "denied",
    overrides: { fileReads: { status: "denied", rules: [
      { path: "$WORKDIR/**", status: "approved" },
      { path: "/d/Team Data/home/workspace/notes\\[1\\].txt", status: "approved" },
    ] } },
  });
  expect(capture.realpath).not.toHaveBeenCalled();
});

it("maps absolute sandbox paths before checking the Codex attachment allowlist", async () => {
  const { session } = await openCodexSession({ ...settings, collaborationMode: "plan" });
  try {
    const execute = capture.options.mock.calls[0]?.[0].tools.readFile.execute;
    if (!execute) throw new Error("missing reader");
    const read = async (path: string) => execute({ path }, { toolCallId: "read", messages: [], context: undefined });
    await expect(read("/d/Team Data/home/workspace/other.txt")).rejects.toThrow("unavailable");
    await expect(read("/d/Team Data/home/workspace/notes[1].txt")).rejects.toThrow("reached native reader");
    expect(capture.open).toHaveBeenCalledExactlyOnceWith(attachment, expect.any(Number));
  } finally {
    await session.close();
  }
});
