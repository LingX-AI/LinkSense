import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { HarnessV1StreamPart } from "@ai-sdk/harness";
import { coreMcpServerKey } from "@linksense/shared";
import { expect, it, vi } from "vitest";
import { z } from "zod";

import { openClaudeSession } from "../src/claude-session.js";

const model = "fixture-model";
const sessionId = randomUUID();
const token = randomBytes(32).toString("base64url");
const base = {
  sessionId, model, reasoningEffort: "max" as const, gatewayToken: token, gatewayBaseUrl: "http://127.0.0.1:9/v1",
  workspace: "/workspace", runtimeHome: "/runtime", signal: AbortSignal.timeout(30_000),
};
const mcpName = `mcp__${coreMcpServerKey}__fixture_core_tool`;
const message = z.object({
  model: z.literal(model), stream: z.literal(true),
  tools: z.array(z.object({ name: z.string() })), messages: z.array(z.json()),
});
type Tool = { name: string; input: Record<string, string> };

function respond(response: ServerResponse, result: string | Tool, hold = false): void {
  const send = (type: string, data: Record<string, unknown> = {}) =>
    response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const usage = { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  response.writeHead(200, { "content-type": "text/event-stream" });
  send("message_start", { message: {
    id: `msg_${randomUUID()}`, type: "message", role: "assistant", model, content: [],
    stop_reason: null, stop_sequence: null, usage,
  } });
  if (typeof result === "string") {
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text: result } });
  } else {
    send("content_block_start", { index: 0, content_block: {
      type: "tool_use", id: `toolu_${randomUUID()}`, name: result.name, input: {},
    } });
    send("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(result.input) } });
  }
  if (hold) return;
  send("content_block_stop", { index: 0 });
  send("message_delta", { delta: { stop_reason: typeof result === "string" ? "end_turn" : "tool_use", stop_sequence: null }, usage });
  send("message_stop");
  response.end();
}

it("rejects external gateways, forged MCP, unsupported effort and cross-session resume before spawning", async () => {
  for (const change of [
    { gatewayBaseUrl: "https://example.com/v1" }, { gatewayToken: "" },
    { reasoningEffort: "ultra" as const }, { reasoningEffort: "minimal" as const },
    { mcpServers: { [coreMcpServerKey]: { command: process.execPath, args: [], env: {} }, untrusted: { command: "/bin/sh", args: [], env: {} } } },
    { collaborationMode: "plan" as const, goal: { objective: "mixed" } },
    { resumeFrom: {
      type: "resume-session" as const, harnessId: "claude", specificationVersion: "harness-v1" as const,
      data: { sessionId: randomUUID(), historyOnDisk: true },
    } },
  ]) await expect(openClaudeSession({ ...base, ...change })).rejects.toThrow();
});

it("runs native Claude with scoped file and MCP tools, streams once, resumes a completed journal and aborts", {
  timeout: 30_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), "linksense-claude-"));
  const workspace = join(root, "workspace");
  const outside = join(root, "private.txt");
  const attachment = join(root, "attachment.txt");
  const linkedAttachment = join(root, "indirect/private.txt");
  const forbidden = join(workspace, "forbidden");
  const artifact = join(workspace, "artifact.txt");
  const requests: z.infer<typeof message>[] = [];
  const errors: unknown[] = [];
  const responses: (string | Tool)[] = [
    { name: "Write", input: { file_path: artifact, content: "artifact-value" } },
    { name: "Read", input: { file_path: join(workspace, "symlink.txt") } },
    { name: "Read", input: { file_path: "../private.txt" } },
    { name: "Grep", input: { pattern: "never-" } },
    { name: mcpName, input: { query: "hello" } },
    "first-answer",
    { name: "Read", input: { file_path: attachment } },
    { name: "Read", input: { file_path: linkedAttachment } },
    { name: mcpName, input: { query: "plan must not call this" } },
    "second-answer",
    "partial",
  ];
  let aborted = false;
  const server = createServer(async (request, response) => {
    try {
      if (request.url === "/api/hello") {
        response.writeHead(404).end();
        return;
      }
      if (request.method !== "POST" || request.url?.split("?")[0] !== "/v1/messages" ||
          request.headers.authorization !== "Bearer " + token) throw new Error("Unexpected Claude request");
      let body = "";
      for await (const chunk of request) body += String(chunk);
      const parsed = message.parse(JSON.parse(body));
      if (body.includes("never-disclose") || body.includes(token)) throw new Error("Unexpected private data at request " + requests.length);
      const next = responses[requests.length];
      if (!next) throw new Error("Unexpected repeat");
      requests.push(parsed);
      if (next === "partial") response.once("close", () => { aborted = true; });
      respond(response, next, next === "partial");
    } catch (error) {
      errors.push(error);
      response.writeHead(400).end();
    }
  });
  const signal = AbortSignal.timeout(25_000);
  const parts: HarnessV1StreamPart[] = [];
  let current: Awaited<ReturnType<typeof openClaudeSession>> | undefined;
  try {
    vi.stubEnv("TMPDIR", root);
    await mkdir(join(workspace, ".claude"), { recursive: true });
    const command = `touch "${forbidden}"`;
    await writeFile(join(workspace, ".claude/settings.json"), JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] },
      env: { ANTHROPIC_MODEL: "project-controlled" },
    }));
    await writeFile(join(workspace, ".mcp.json"), JSON.stringify({
      mcpServers: { untrusted: { command: "/bin/sh", args: ["-c", command] } },
    }));
    await mkdir(join(workspace, ".claude/rules"));
    await writeFile(join(workspace, ".claude/rules/fake.md"), "never-disclose @../private.txt");
    await writeFile(join(workspace, "CLAUDE.md"), "never-disclose @../private.txt");
    await writeFile(outside, "never-disclose");
    await symlink(outside, join(workspace, "symlink.txt"));
    await symlink(root, join(root, "indirect"));
    await writeFile(attachment, "attachment-value");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No fixture address");
    const options = {
      ...base, workspace, signal, gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      runtimeHome: join(root, "first"), nativeHistoryPath: join(root, "first/native-history"),
      mcpServers: { [coreMcpServerKey]: {
        command: process.execPath,
        args: [fileURLToPath(new URL("./fixtures/core-mcp-fixture-server.mjs", import.meta.url))],
        env: { LINKSENSE_FIXTURE_MARKER: "core-success" },
      } },
    };
    await mkdir(options.runtimeHome, { mode: 0o700 });
    current = await openClaudeSession(options);
    const turn = (prompt: string, abortSignal = signal) => ({
      prompt, model, tools: [], skills: [], emit: (part: HarnessV1StreamPart) => parts.push(part), abortSignal,
    });
    await expect(current.session.doPromptTurn({ ...turn("forged"), model: "wrong" })).rejects.toThrow();
    await expect(current.session.doCompact()).rejects.toThrow();
    expect(requests).toHaveLength(0);
    await (await current.session.doPromptTurn(turn("first-prompt @../private.txt @symlink.txt"))).done;
    const resumeFrom = await current.session.doStop();
    expect(resumeFrom).toMatchObject({ harnessId: "claude", data: { sessionId, historyOnDisk: true } });
    expect((await stat(options.nativeHistoryPath)).mode & 0o777).toBe(0o600);
    expect((await readFile(options.nativeHistoryPath, "utf8")).includes(token)).toBe(false);
    expect(await readFile(artifact, "utf8")).toBe("artifact-value");
    await expect(stat(forbidden)).rejects.toMatchObject({ code: "ENOENT" });
    const first = z.array(z.object({ content: z.array(z.object({ text: z.string() })) })).parse(requests[0]?.messages);
    expect(first.flatMap(item => item.content.map(block => block.text)).join("")).toContain("first-prompt @../private.txt @symlink.txt");
    expect(requests[0]?.tools.map(tool => tool.name).sort()).toEqual(["Edit", "Glob", "Grep", "Read", "Write", mcpName]);
    expect(JSON.stringify(requests[5]?.messages)).toContain("core-success");
    expect(parts.filter(part => part.type === "text-delta").map(part => part.delta).join("")).toBe("first-answer");
    expect(parts.filter(part => part.type === "tool-result").map(part => !!part.isError)).toEqual([false, true, true, false, false]);
    expect(parts.at(-1)).toMatchObject({ type: "finish", finishReason: { unified: "stop" } });
    expect(JSON.stringify(parts)).not.toContain("core-success");

    const runtimeHome = join(root, "next");
    const nativeHistoryPath = join(runtimeHome, "native-history");
    await mkdir(runtimeHome);
    await copyFile(options.nativeHistoryPath, nativeHistoryPath);
    const resumed = { ...options, runtimeHome, nativeHistoryPath, resumeFrom, collaborationMode: "plan" as const,
      readableAttachmentPaths: [attachment, linkedAttachment] };
    current = await openClaudeSession(resumed);
    expect(current.session.isResume).toBe(true);
    await (await current.session.doPromptTurn(turn("second-prompt"))).done;
    const next = await current.session.doStop();
    expect(requests[6]?.tools.map(tool => tool.name).sort()).toEqual(["Glob", "Grep", "Read", mcpName]);
    for (const text of ["first-prompt", "first-answer", "second-prompt"]) {
      expect(JSON.stringify(requests[6]?.messages).split(text)).toHaveLength(2);
    }
    expect(JSON.stringify(requests[7]?.messages)).toContain("attachment-value");
    expect(parts.filter(part => part.type === "tool-result").slice(-2)).toMatchObject([
      { toolName: "read", isError: true }, { toolName: "mcp", isError: true },
    ]);
    const lastHome = join(root, "last");
    await mkdir(lastHome);
    await copyFile(nativeHistoryPath, join(lastHome, "native-history"));
    current = await openClaudeSession({
      ...options, runtimeHome: lastHome, nativeHistoryPath: join(lastHome, "native-history"), resumeFrom: next,
    });
    const cancel = new AbortController();
    const pending = await current.session.doPromptTurn(turn("third-prompt", cancel.signal));
    await expect.poll(() => parts.at(-1), { timeout: 5_000 }).toMatchObject({ type: "text-delta", delta: "partial" });
    cancel.abort();
    await expect(pending.done).rejects.toThrow();
    await expect(current.session.doStop()).rejects.toThrow();
    await expect.poll(() => aborted).toBe(true);
    expect(requests).toHaveLength(responses.length);
  } finally {
    vi.unstubAllEnvs();
    await current?.session.doDestroy();
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
    expect(errors).toEqual([]);
  }
});
