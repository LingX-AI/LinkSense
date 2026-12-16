import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { HarnessV1Session, HarnessV1StreamPart } from "@ai-sdk/harness";
import { beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";

import { isPiCompactionNotNeeded, openPiSession } from "../src/pi-session.js";

const model = "fixture-provider/fixture-model";
const requestSchema = z.object({
  model: z.literal(model),
  inputs: z.never().optional(),
  input: z.array(z.json()),
  stream: z.literal(true),
  store: z.literal(false),
  tools: z.array(z.object({ name: z.string() })).optional(),
  tool_choice: z.unknown().optional(),
  reasoning: z.object({ effort: z.literal("max") }),
});

beforeEach(async () => {
  const sessionHome = await mkdtemp(join(tmpdir(), "linksense-pi-home-"));
  vi.stubEnv("HOME", sessionHome);
  return async () => {
    vi.unstubAllEnvs();
    await rm(sessionHome, { recursive: true, force: true });
  };
});

/** Narrow a Responses input item that carries a discriminator `type`. */
function typedInputItem(item: unknown): { type?: unknown } | undefined {
  return typeof item === "object" && item !== null && !Array.isArray(item) &&
    "type" in item && typeof item.type === "string"
    ? { type: item.type }
    : undefined;
}

/**
 * The session advertises Pi's builtin tools under their native names and never
 * restricts the model's choice: isolation comes from the Worker, as it does for
 * Codex. The adapter maps them to the cross-harness names on the wire.
 */
function expectBuiltinTools(request: z.infer<typeof requestSchema>): void {
  const names = request.tools?.map(({ name }) => name) ?? [];
  for (const expected of ["read", "write", "edit", "bash", "grep", "find", "ls"]) {
    expect(names).toContain(expected);
  }
  expect(request.tool_choice).not.toBe("none");
}

it.each(["inline", "disk"] as const)("resumes Pi's %s history and aborts in-flight inference", {
  timeout: 15_000,
}, async (storage) => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-pi-session-"));
  const token = randomBytes(32).toString("base64url");
  const settle = new AbortController();
  const requests: Array<z.infer<typeof requestSchema>> = [];
  let abortClosedResponse = false;
  let fixtureError: unknown;
  const server = createServer(async (request, response) => {
    try {
      expect(request.method).toBe("POST");
      expect(request.url).toBe("/v1/responses");
      if (request.headers.authorization !== `Bearer ${token}`) {
        throw new Error("Pi did not use the gateway lease token");
      }
      let body = "";
      request.setEncoding("utf8");
      for await (const chunk of request) body += chunk;
      requests.push(requestSchema.parse(JSON.parse(body)));
      const holdOpen = requests.length === 3;
      if (holdOpen) response.once("close", () => { abortClosedResponse = true; });
      respond(response, requests.length, holdOpen);
    } catch (error) {
      fixtureError = error;
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });

  let session: HarnessV1Session | undefined;
  try {
    await mkdir(join(workspace, ".agents", "skills", "fixture"), { recursive: true });
    await writeFile(join(workspace, "AGENTS.md"), "fixture-private-project-directive");
    await writeFile(join(workspace, ".agents", "skills", "fixture", "SKILL.md"),
      "---\nname: fixture-skill\ndescription: fixture-private-skill\n---\n");
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
    const options: Parameters<typeof openPiSession>[0] = {
      sessionId: randomUUID(),
      workspace,
      model,
      signal: AbortSignal.any([settle.signal, AbortSignal.timeout(10_000)]),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      gatewayToken: token,
      reasoningEffort: "max",
    };
    const parts: HarnessV1StreamPart[] = [];
    const turn = (prompt: string) => ({
      prompt,
      skills: [],
      tools: [],
      emit: (part: HarnessV1StreamPart) => parts.push(part),
    });
    session = (await openPiSession(options)).session;
    await expect(Promise.resolve(session.doPromptTurn({
      ...turn("unsupported"),
      model: "openai/gpt-5",
    }))).rejects.toThrow("Pi session");
    const first = await session.doPromptTurn(turn("first prompt"));
    await first.done;
    expect(fixtureError).toBeUndefined();
    expectBuiltinTools(requests[0]!);
    expect(parts.filter((part) => part.type === "error").map(({ error }) =>
      error instanceof Error ? error.message.replaceAll(token, "[redacted]") : "Pi stream error",
    )).toEqual([]);
    expect(parts).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "reply" }));
    expect(parts.at(-1)).toMatchObject({ type: "finish", totalUsage: {
      inputTokens: { total: 6 },
      outputTokens: { total: 3 },
    } });

    const resumeFrom = await session.doStop();
    session = undefined;
    expect(JSON.stringify(resumeFrom)).not.toContain(token);
    await expect(openPiSession({ ...options, sessionId: randomUUID(), resumeFrom }))
      .rejects.toThrow("Invalid Pi resume state");
    const nativeHistoryPath = join(workspace, "native-history");
    const resumeOptions = storage === "disk" ? { ...options, nativeHistoryPath } : options;
    session = (await openPiSession({ ...resumeOptions, resumeFrom })).session;
    expect(session.isResume).toBe(true);
    parts.length = 0;
    await (await session.doPromptTurn(turn("second prompt"))).done;
    expect(fixtureError).toBeUndefined();
    expectBuiltinTools(requests[1]!);
    expect(parts.at(-1)).toMatchObject({ type: "finish" });
    expect(requests[1]?.input).toEqual(expect.arrayContaining([
      { role: "user", content: [{ type: "input_text", text: "first prompt" }] },
      expect.objectContaining({ role: "assistant", content: [
        { type: "output_text", text: "reply", annotations: [] },
      ] }),
      { role: "user", content: [{ type: "input_text", text: "second prompt" }] },
    ]));
    // Pi works in the task workspace like Codex: project instructions and the
    // skill catalog are part of its context, while the gateway lease stays
    // out of every model request.
    expect(requests[1]?.input?.[0]).toMatchObject({
      role: "developer",
      content: expect.stringContaining("fixture-private-project-directive"),
    });
    expect(JSON.stringify(requests)).not.toContain(token);

    if (storage === "disk") {
      const diskResume = await session.doStop();
      session = undefined;
      expect(diskResume.data).toEqual({ sessionId: options.sessionId, historyOnDisk: true });
      expect(await readFile(nativeHistoryPath, "utf8")).toContain("second prompt");
      await expect(openPiSession({ ...options, resumeFrom: diskResume })).rejects.toThrow("Invalid Pi resume state");
      session = (await openPiSession({ ...resumeOptions, resumeFrom: diskResume })).session;
    }

    parts.length = 0;
    const pending = await session.doPromptTurn(turn("stop after the first delta"));
    try {
      await expect.poll(() => parts.some(({ type }) => type === "text-delta")).toBe(true);
    } finally {
      settle.abort();
    }
    await pending.done;
    await expect.poll(() => abortClosedResponse).toBe(true);
    expect(parts.at(-1)?.type).toBe("error");
    expect(parts.some(({ type }) => type === "finish")).toBe(false);
    expect(requests).toHaveLength(3);
  } finally {
    settle.abort();
    const closed = server.listening
      ? new Promise<void>((resolve) => server.close(() => resolve()))
      : Promise.resolve();
    server.closeAllConnections();
    try {
      await Promise.all([session?.doDestroy(), closed]);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }
});

it("does not treat compaction failures or similar gateway messages as an empty journal", () => {
  expect(isPiCompactionNotNeeded(new Error("Compaction cancelled"))).toBe(false);
  expect(isPiCompactionNotNeeded(new Error("Pi compaction did not produce a valid summary"))).toBe(false);
  expect(isPiCompactionNotNeeded(new Error("Gateway error: Already compacted"))).toBe(false);
  expect(isPiCompactionNotNeeded({ message: "Nothing to compact (session too small)" })).toBe(false);
});

it("steers an active Pi turn and compacts the saved journal through the authorized model without a prompt", {
  timeout: 20_000,
}, async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-pi-control-"));
  const nativeHistoryPath = join(workspace, "native-history");
  const token = randomBytes(32).toString("base64url");
  const requests: string[] = [];
  const errors: unknown[] = [];
  let release: (() => void) | undefined;
  const server = createServer(async (request, response) => {
    try {
      if (request.url !== "/v1/responses" || request.headers.authorization !== `Bearer ${token}`) {
        throw new Error("Pi must use the authorized gateway");
      }
      let body = "";
      for await (const chunk of request) body += String(chunk);
      const parsed = z.object({ model: z.literal(model), input: z.array(z.json()) }).parse(JSON.parse(body));
      const sequence = requests.push(JSON.stringify(parsed.input));
      if (sequence === 1) await new Promise<void>(resolve => { release = resolve; });
      respond(response, sequence, false, sequence === 4 ? "   " : sequence === 5 ? "Native compacted summary" : "reply");
    } catch (error) {
      errors.push(error);
      response.writeHead(400).end();
    }
  });
  let session: HarnessV1Session | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
    const options: Parameters<typeof openPiSession>[0] = {
      sessionId: randomUUID(), workspace, nativeHistoryPath, model, reasoningEffort: "max",
      signal: AbortSignal.timeout(18_000),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`, gatewayToken: token,
    };
    const prompt = (text: string) => ({
      prompt: text, skills: [], tools: [],
      emit(part: HarnessV1StreamPart) { if (part.type === "error") errors.push(part.error); },
    });
    session = (await openPiSession(options)).session;
    await expect(Promise.resolve(session.doCompact())).rejects.toThrow("resumed");
    const turn = await session.doPromptTurn(prompt("Original request"));
    await vi.waitFor(() => expect(release).toBeDefined());
    if (!turn.submitUserMessage) throw new Error("Pi steering is unavailable");
    await turn.submitUserMessage("New input during inference");
    release?.();
    await turn.done;
    expect(requests[1]).toContain("New input during inference");
    expect(requests).toHaveLength(2);
    // Pi currently retains the latest 20k tokens, so leave a full older turn to summarize.
    await (await session.doPromptTurn(prompt("Recent request " + "retained ".repeat(12_000)))).done;
    const saved = await session.doStop();
    session = undefined;
    expect(errors).toEqual([]);
    const previous = await readFile(nativeHistoryPath, "utf8");
    expect(previous).toContain("New input during inference");
    // A successful HTTP response can still have no usable summary.
    session = (await openPiSession({ ...options, resumeFrom: saved })).session;
    await session.doCompact();
    await expect(Promise.resolve(session.doStop())).rejects.toThrow("Pi compaction");
    session = undefined;
    expect(await readFile(nativeHistoryPath, "utf8")).toBe(previous);
    session = (await openPiSession({ ...options, resumeFrom: saved })).session;
    await session.doCompact();
    const compacted = await session.doStop();
    session = undefined;
    expect(errors).toEqual([]);
    expect(requests).toHaveLength(5);
    expect(requests[4]).toContain("Original request");
    const history = z.object({ entries: z.array(z.json()) }).parse(JSON.parse(await readFile(nativeHistoryPath, "utf8")));
    expect(history.entries.at(-1)).toMatchObject({ type: "compaction", summary: "Native compacted summary" });
    session = (await openPiSession({ ...options, resumeFrom: compacted })).session;
    const redundant = Promise.resolve(session.doCompact());
    await expect(redundant).rejects.toThrow("Already compacted");
    await expect(redundant.catch(isPiCompactionNotNeeded)).resolves.toBe(true);
    await session.doDestroy();
    expect(requests).toHaveLength(5);
    session = (await openPiSession({ ...options, resumeFrom: compacted })).session;
    await (await session.doPromptTurn(prompt("Follow up"))).done;
    expect(errors).toEqual([]);
    expect(requests[5]).toContain("Native compacted summary");
    expect(requests[5]).toContain("Recent request");
    expect(requests[5]).not.toContain("Original request");
    expect(requests).toHaveLength(6);
  } finally {
    release?.();
    server.closeAllConnections();
    await Promise.all([session?.doDestroy(), new Promise<void>(resolve => server.close(() => resolve()))]);
    await rm(workspace, { recursive: true, force: true });
  }
});

const closedInput: Parameters<typeof openPiSession>[0] = {
  sessionId: randomUUID(),
  workspace: tmpdir(),
  model,
  signal: new AbortController().signal,
  gatewayBaseUrl: "http://127.0.0.1:1/v1",
  gatewayToken: randomBytes(32).toString("base64url"),
  reasoningEffort: "low",
};

it.each([
  "https://example.invalid/v1",
  "http://127.0.0.1.example.invalid:1/v1",
  "http://127.0.0.1:1/v1?destination=elsewhere",
  "http://name@127.0.0.1:1/v1",
])("rejects a non-gateway endpoint: %s", async (gatewayBaseUrl) => {
  await expect(openPiSession({ ...closedInput, gatewayBaseUrl })).rejects.toThrow("Invalid Pi session configuration");
});

it("rejects unsupported Pi reasoning levels and rejects unfinished resume states", async () => {
  await expect(openPiSession({ ...closedInput, reasoningEffort: "ultra" })).rejects.toThrow("ultra");
  await expect(openPiSession({
    ...closedInput,
    resumeFrom: {
      type: "resume-session",
      harnessId: "pi",
      specificationVersion: "harness-v1",
      data: {},
      continueFrom: { type: "continue-turn", harnessId: "pi", specificationVersion: "harness-v1", data: {} },
    },
  })).rejects.toThrow("Invalid Pi resume state");
});

function respond(response: ServerResponse, number: number, holdOpen: boolean, text = "reply"): void {
  const item = { type: "message", id: `msg_${number}`, role: "assistant" };
  const completedItem = { ...item, status: "completed", content: [
    { type: "output_text", text, annotations: [] },
  ] };
  let sequence = 0;
  const send = (type: string, data: object) => {
    response.write(`event: ${type}\ndata: ${JSON.stringify({
      type, sequence_number: sequence++, ...data,
    })}\n\n`);
  };
  response.writeHead(200, { "content-type": "text/event-stream" });
  send("response.output_item.added", {
    output_index: 0, item: { ...item, status: "in_progress", content: [] },
  });
  send("response.output_text.delta", {
    output_index: 0, content_index: 0, item_id: item.id, delta: text,
  });
  if (holdOpen) return;
  send("response.output_item.done", { output_index: 0, item: completedItem });
  send("response.completed", { response: {
    id: `resp_${number}`,
    object: "response",
    model,
    status: "completed",
    output: [completedItem],
    usage: { input_tokens: 6, output_tokens: 3, total_tokens: 9 },
  } });
  response.end();
}

it("runs Pi's builtin tools in the task workspace and grants read-only access to a linked attachment", { timeout: 15_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "linksense-pi-tools-"));
  const workspace = join(root, "workspace");
  const linkedAttachment = join(root, "linked.txt");
  const linkedText = "attachment from a previous workspace";
  await mkdir(workspace);
  await writeFile(linkedAttachment, linkedText);
  const token = randomBytes(32).toString("base64url");
  const writtenFile = "pi-tool-fixture.txt";
  const writtenText = "written by Pi's write tool\n";
  const requests: Array<z.infer<typeof requestSchema>> = [];
  let fixtureError: unknown;
  const server = createServer(async (request, response) => {
    try {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      let body = "";
      request.setEncoding("utf8");
      for await (const chunk of request) body += chunk;
      const parsed = requestSchema.parse(JSON.parse(body));
      const index = requests.push(parsed) - 1;
      expectBuiltinTools(parsed);
      if (index === 0) {
        respondWithToolCall(response, index, "write", { file_path: writtenFile, content: writtenText });
        return;
      }
      if (index === 1) {
        expect(parsed.input.some((item) => typedInputItem(item)?.type === "function_call_output"),
          "the write result must return to the model");
        respondWithToolCall(response, index, "bash", { command: `set -o pipefail\ncat ${writtenFile}` });
        return;
      }
      const outputs = parsed.input.filter((item) => typedInputItem(item)?.type === "function_call_output");
      expect(outputs.some((item) => JSON.stringify(item).includes(writtenText.trim())),
        "bash must read the file written in the workspace");
      if (index === 2) {
        respondWithToolCall(response, index, "read", { file_path: "../linked.txt" });
        return;
      }
      expect(outputs.some((item) => JSON.stringify(item).includes(linkedText)),
        "read must return the authorized attachment outside the current workspace");
      if (index === 3) {
        respondWithToolCall(response, index, "write", { file_path: "../linked.txt", content: "unwanted write" });
        return;
      }
      respond(response, index, false);
    } catch (error) {
      fixtureError = error;
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });

  let session: HarnessV1Session | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
    session = (await openPiSession({
      sessionId: randomUUID(),
      workspace,
      readableAttachmentPaths: [linkedAttachment],
      model,
      signal: AbortSignal.timeout(10_000),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      gatewayToken: token,
      reasoningEffort: "max",
    })).session;
    const parts: HarnessV1StreamPart[] = [];
    await (await session.doPromptTurn({
      prompt: "write a file and read it back",
      skills: [],
      tools: [],
      emit: (part) => { parts.push(part); },
    })).done;
    expect(fixtureError).toBeUndefined();
    expect(parts.filter((part) => part.type === "tool-call").map(({ toolName }) => toolName))
      .toEqual(["write", "bash", "read", "write"]);
    expect(parts.filter((part) => part.type === "tool-result" && part.isError === true))
      .toHaveLength(1);
    expect(parts).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "reply" }));
    // The tools ran against the task workspace through the sandbox session.
    const { readFile } = await import("node:fs/promises");
    expect(await readFile(join(workspace, writtenFile), "utf8")).toBe(writtenText);
    expect(await readFile(linkedAttachment, "utf8")).toBe(linkedText);
    expect(requests).toHaveLength(5);
  } finally {
    server.closeAllConnections();
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      await Promise.all([session?.doDestroy(), closed]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

it("exposes only read tools while planning and blocks escapes, including symlinks", { timeout: 15_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "linksense-pi-plan-"));
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const token = randomBytes(32).toString("base64url");
  const privateText = randomUUID();
  const publicText = randomUUID();
  const attachmentPath = join(root, "attachment.txt");
  await writeFile(join(root, "private.txt"), privateText);
  await symlink(join(root, "private.txt"), join(workspace, "linked.txt"));
  await writeFile(attachmentPath, publicText);
  const calls = [
    ["read", { file_path: "../attachment.txt" }],
    ["read", { file_path: "../private.txt" }],
    ["read", { file_path: "linked.txt" }],
    ["write", { file_path: "created.txt", content: "unexpected" }],
  ] as const;
  const tools: string[][] = [];
  const toolResults: string[] = [];
  const server = createServer(async (request, response) => {
    try {
      let body = "";
      for await (const chunk of request) body += String(chunk);
      const parsed = requestSchema.parse(JSON.parse(body));
      const index = tools.push(parsed.tools?.map(({ name }) => name) ?? []) - 1;
      toolResults.push(JSON.stringify(parsed.input.filter((item) => typedInputItem(item)?.type === "function_call_output")));
      const call = calls[index];
      if (call) respondWithToolCall(response, index, call[0], call[1]);
      else respond(response, index, false);
    } catch {
      response.writeHead(400).end();
    }
  });
  let session: HarnessV1Session | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture port");
    session = (await openPiSession({
      sessionId: randomUUID(), workspace, model, collaborationMode: "plan",
      readableAttachmentPaths: [attachmentPath], signal: AbortSignal.timeout(10_000),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      gatewayToken: token, reasoningEffort: "max",
    })).session;
    const parts: HarnessV1StreamPart[] = [];
    await (await session.doPromptTurn({
      prompt: "Inspect the attachment", skills: [], tools: [], emit: part => { parts.push(part); },
    })).done;
    expect(tools).toHaveLength(calls.length + 1);
    for (const names of tools) {
      expect(names).toContain("read");
      expect(names.filter(name => !["read", "grep", "ls", "find", "glob"].includes(name))).toEqual([]);
    }
    expect(toolResults[1]).toContain(publicText);
    expect(toolResults.join("")).not.toContain(privateText);
    await expect(readFile(join(workspace, "created.txt"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(parts.some(part => part.type === "tool-approval-request")).toBe(false);
  } finally {
    server.closeAllConnections();
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      await Promise.all([session?.doDestroy(), closed]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

it.each(["default", "plan"] as const)("delivers a core business tool through Pi's native MCP support in %s mode", { timeout: 15_000 }, async (collaborationMode) => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-pi-mcp-"));
  const token = randomBytes(32).toString("base64url");
  const marker = `core-${randomUUID()}`;
  const coreToolName = "mcp__linksense_core__fixture_core_tool";
  const requests: Array<z.infer<typeof requestSchema>> = [];
  let fixtureError: unknown;
  const server = createServer(async (request, response) => {
    try {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      let body = "";
      request.setEncoding("utf8");
      for await (const chunk of request) body += chunk;
      const parsed = requestSchema.parse(JSON.parse(body));
      const index = requests.push(parsed) - 1;
      if (collaborationMode === "default") expectBuiltinTools(parsed);
      else expect(parsed.tools?.map(({ name }) => name).sort()).toEqual(["find", "grep", "ls", coreToolName, "read"]);
      expect(parsed.tools?.map(({ name }) => name)).toContain(coreToolName);
      if (index === 0) {
        respondWithToolCall(response, index, coreToolName, { input: "handbook" });
        return;
      }
      const outputs = parsed.input.filter((item) => typedInputItem(item)?.type === "function_call_output");
      expect(outputs.some((item) => JSON.stringify(item).includes(marker) && JSON.stringify(item).includes("handbook")),
        "the core MCP result must return to the model");
      respond(response, index, false);
    } catch (error) {
      fixtureError = error;
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });

  let session: HarnessV1Session | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
    session = (await openPiSession({
      sessionId: randomUUID(),
      workspace,
      model,
      signal: AbortSignal.timeout(10_000),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      gatewayToken: token,
      reasoningEffort: "max",
      collaborationMode,
      mcpServers: {
        linksense_core: {
          command: process.execPath,
          args: [fileURLToPath(new URL("./fixtures/core-mcp-fixture-server.mjs", import.meta.url))],
          env: { LINKSENSE_FIXTURE_MARKER: marker },
        },
      },
    })).session;
    const parts: HarnessV1StreamPart[] = [];
    await (await session.doPromptTurn({
      prompt: "use the LinkSense core tool",
      skills: [],
      tools: [],
      emit: (part) => { parts.push(part); },
    })).done;
    expect(fixtureError).toBeUndefined();
    expect(parts.filter((part) => part.type === "tool-call").map(({ toolName }) => toolName))
      .toEqual([coreToolName]);
    expect(parts.filter((part) => part.type === "tool-result").every((part) => part.isError !== true))
      .toBe(true);
    expect(parts).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "reply" }));
    expect(requests).toHaveLength(2);
  } finally {
    server.closeAllConnections();
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      await Promise.all([session?.doDestroy(), closed]);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }
});

/** Stream one completed function call so Pi executes the named builtin tool. */
function respondWithToolCall(
  response: ServerResponse,
  number: number,
  toolName: string,
  args: Record<string, unknown>,
): void {
  const item = {
    id: `fc_${toolName}_${number}`,
    call_id: `call_${toolName}_${number}`,
    name: toolName,
    type: "function_call",
    status: "in_progress",
    arguments: "",
  };
  const argumentsJson = JSON.stringify(args);
  let sequence = 0;
  const send = (type: string, data: object) => {
    response.write(`event: ${type}\ndata: ${JSON.stringify({
      type, sequence_number: sequence++, ...data,
    })}\n\n`);
  };
  response.writeHead(200, { "content-type": "text/event-stream" });
  send("response.created", { response: {
    id: `resp_${number}`, object: "response", model, status: "in_progress", output: [],
  } });
  send("response.output_item.added", { output_index: 0, item });
  send("response.function_call_arguments.done", {
    item_id: item.id, output_index: 0, arguments: argumentsJson,
  });
  const completed = { ...item, status: "completed", arguments: argumentsJson };
  send("response.output_item.done", { output_index: 0, item: completed });
  send("response.completed", { response: {
    id: `resp_${number}`, object: "response", model, status: "completed",
    output: [completed], usage: { input_tokens: 6, output_tokens: 3, total_tokens: 9 },
  } });
  response.end();
}
