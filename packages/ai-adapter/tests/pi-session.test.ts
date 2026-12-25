import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { HarnessTurnEvent } from "../src/harness-v2-session.js";
import { coreMcpServerKey } from "@linksense/shared";
import { expect, it } from "vitest";
import { z } from "zod";

import { openPiSession } from "../src/pi-session.js";

// A built-in OpenAI model must still use the per-turn gateway.
const model = "gpt-6-astra";
const requestSchema = z.object({
  model: z.literal(model),
  stream: z.literal(true),
  input: z.array(z.json()),
  reasoning: z.object({ effort: z.string() }).optional(),
  tools: z.array(z.object({ name: z.string() })).optional(),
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
  await expect(openPiSession({ ...closedInput, gatewayBaseUrl }))
    .rejects.toThrow("Invalid Pi session configuration");
});

it("rejects unsupported Pi configuration and resume state", async () => {
  await expect(openPiSession({ ...closedInput, reasoningEffort: "ultra" }))
    .rejects.toThrow("ultra");
  await expect(openPiSession({
    ...closedInput,
    collaborationMode: "plan",
    goal: { objective: "mixed" },
  })).rejects.toThrow("planning");
  await expect(openPiSession({
    ...closedInput,
    resumeFrom: {
      type: "resume-session",
      harnessId: "pi",
      specificationVersion: "harness-v2",
      data: {},
    },
  })).rejects.toThrow("Invalid resume state");
});

it("streams, resumes, steers, and aborts a Vercel Pi session", {
  timeout: 20_000,
}, async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-pi-session-"));
  const token = randomBytes(32).toString("base64url");
  const requests: z.infer<typeof requestSchema>[] = [];
  const parts: HarnessTurnEvent[] = [];
  let hold: { response: ServerResponse; release: () => void; closed: boolean } | undefined;
  let fixtureError: unknown;
  const server = createServer(async (request, response) => {
    try {
      expect(request.method).toBe("POST");
      expect(request.url).toBe("/v1/responses");
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      let body = "";
      for await (const chunk of request) body += String(chunk);
      const parsed = requestSchema.parse(JSON.parse(body));
      requests.push(parsed);
      if (requests.length === 3 || requests.length === 5) {
        response.once("close", () => {
          if (hold?.response === response) hold.closed = true;
        });
        respond(response, requests.length, "partial", true);
        hold = {
          response,
          closed: false,
          release: () => {
            finishResponse(response, requests.length, "partial");
          },
        };
        return;
      }
      respond(response, requests.length, `reply-${requests.length}`, false);
    } catch (error) {
      fixtureError = error;
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });

  let session: Awaited<ReturnType<typeof openPiSession>>["session"] | undefined;
  try {
    await listen(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
    const options: Parameters<typeof openPiSession>[0] = {
      sessionId: randomUUID(),
      workspace,
      model,
      signal: AbortSignal.timeout(18_000),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      gatewayToken: token,
      reasoningEffort: "max",
    };
    const turn = (prompt: string, abortSignal = options.signal) => ({
      prompt,
      abortSignal,
      emit: (part: HarnessTurnEvent) => parts.push(part),
    });

    session = (await openPiSession(options)).session;
    expect(session).not.toHaveProperty("doCompact");
    await session.stream(turn("first prompt"));
    expect(fixtureError).toBeUndefined();
    expect(parts.filter((part) => part.type === "text-delta")
      .map((part) => part.delta).join("")).toBe("reply-1");
    expect(requests[0]?.reasoning?.effort).toBe("max");
    expect(JSON.stringify(requests[0]?.input[0])).toContain(`Current working directory: ${workspace}`);
    expect(requests[0]?.tools?.map(({ name }) => name)).toEqual(expect.arrayContaining([
      "read",
      "write",
      "edit",
      "bash",
      "grep",
      "find",
      "ls",
    ]));
    expect(requests[0]?.tools?.map(({ name }) => name)).not.toContain("askUserQuestions");

    const resumeFrom = await session.exportCheckpoint();
    expect(resumeFrom).toMatchObject({
      type: "resume-session",
      harnessId: "pi",
      specificationVersion: "harness-v2",
    });
    await expect(openPiSession({
      ...options,
      sessionId: randomUUID(),
      resumeFrom,
    })).rejects.toThrow("does not match");
    session = (await openPiSession({ ...options, resumeFrom })).session;
    expect(session.isResume).toBe(true);
    parts.length = 0;
    await session.stream(turn("second prompt"));
    expect(requests[1]?.input).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: "user" }),
      expect.objectContaining({ role: "assistant" }),
    ]));
    expect(JSON.stringify(requests[1])).toContain("second prompt");
    const secondResume = await session.exportCheckpoint();
    session = (await openPiSession({
      ...options,
      resumeFrom: secondResume,
    })).session;

    parts.length = 0;
    const steer = session.stream(turn("steer this turn"));
    await expect.poll(() => parts.some((part) =>
      part.type === "text-delta" && part.delta === "partial")).toBe(true);
    if (!session.steer) throw new Error("Pi steering is unavailable");
    await session.steer("new input during inference");
    hold?.release();
    await steer;
    await expect.poll(() => requests.length).toBe(4);
    expect(JSON.stringify(requests[3])).toContain("new input during inference");
    const steerResume = await session.exportCheckpoint();
    session = (await openPiSession({
      ...options,
      resumeFrom: steerResume,
    })).session;

    parts.length = 0;
    const abort = new AbortController();
    const pending = session.stream(turn(
      "abort this turn",
      AbortSignal.any([abort.signal, options.signal]),
    ));
    await expect.poll(() => parts.some((part) =>
      part.type === "text-delta" && part.delta === "partial")).toBe(true);
    abort.abort();
    await expect(pending).rejects.toThrow();
    await expect.poll(() => hold?.closed).toBe(true);
    expect(fixtureError).toBeUndefined();
  } finally {
    server.closeAllConnections();
    await Promise.all([
      session?.close(),
      server.listening ? new Promise<void>((resolve) => server.close(() => resolve())) : undefined,
    ]);
    await rm(workspace, { recursive: true, force: true });
  }
});

it.each(["default", "plan"] as const)(
  "bridges the core MCP tools through a Vercel Pi host tool in %s mode",
  { timeout: 15_000 },
  async (collaborationMode) => {
    const workspace = await mkdtemp(join(tmpdir(), "linksense-pi-mcp-"));
    const token = randomBytes(32).toString("base64url");
    const marker = `core-${randomUUID()}`;
    const coreToolName = `mcp__${coreMcpServerKey}__fixture_core_tool`;
    const requests: z.infer<typeof requestSchema>[] = [];
    let fixtureError: unknown;
    const server = createServer(async (request, response) => {
      try {
        expect(request.headers.authorization).toBe(`Bearer ${token}`);
        let body = "";
        for await (const chunk of request) body += String(chunk);
        const parsed = requestSchema.parse(JSON.parse(body));
        const index = requests.push(parsed) - 1;
        const names = parsed.tools?.map(({ name }) => name) ?? [];
        expect(names).toContain(coreToolName);
        if (collaborationMode === "plan") {
          expect(names.sort()).toEqual([
            coreToolName,
            "read",
          ].sort());
        } else {
          expect(names).toEqual(expect.arrayContaining(["bash", "edit", "write"]));
        }
        if (index === 0) {
          respondWithToolCall(response, index, coreToolName, { input: "handbook" });
          return;
        }
        expect(JSON.stringify(parsed.input)).toContain(marker);
        respond(response, index, "core-reply", false);
      } catch (error) {
        fixtureError = error;
        if (response.headersSent) response.destroy();
        else response.writeHead(400).end();
      }
    });
    let session: Awaited<ReturnType<typeof openPiSession>>["session"] | undefined;
    try {
      await listen(server);
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
      const parts: HarnessTurnEvent[] = [];
      session = (await openPiSession({
        sessionId: randomUUID(),
        workspace,
        model,
        signal: AbortSignal.timeout(12_000),
        gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
        gatewayToken: token,
        reasoningEffort: "max",
        collaborationMode,
        mcpServers: {
          [coreMcpServerKey]: {
            command: process.execPath,
            args: [fileURLToPath(new URL("./fixtures/core-mcp-fixture-server.mjs", import.meta.url))],
            env: { LINKSENSE_FIXTURE_MARKER: marker },
          },
        },
      })).session;
      await session.stream({
        prompt: "use the core tool",
        emit: (part) => { parts.push(part); },
      });
      expect(fixtureError).toBeUndefined();
      expect(parts).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "core-reply" }));
    } finally {
      server.closeAllConnections();
      await Promise.all([
        session?.close(),
        server.listening ? new Promise<void>((resolve) => server.close(() => resolve())) : undefined,
      ]);
      await rm(workspace, { recursive: true, force: true });
    }
  },
);

it("emits a file change for a successful Pi write", { timeout: 15_000 }, async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-pi-file-change-"));
  const path = "package.json";
  const before = '{"version":"0.0.0"}\n';
  const after = '{"version":"0.0.1"}\n';
  await writeFile(join(workspace, path), before);
  let fixtureError: unknown;
  let requests = 0;
  const server = createServer(async (request, response) => {
    try {
      let body = "";
      for await (const chunk of request) body += String(chunk);
      requestSchema.parse(JSON.parse(body));
      if (requests++ === 0) {
        respondWithToolCall(response, 0, "write", { path, content: after });
      } else {
        respond(response, 1, "done", false);
      }
    } catch (error) {
      fixtureError = error;
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });
  let session: Awaited<ReturnType<typeof openPiSession>>["session"] | undefined;
  try {
    await listen(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
    const parts: HarnessTurnEvent[] = [];
    session = (await openPiSession({
      sessionId: randomUUID(), workspace, model,
      signal: AbortSignal.timeout(12_000),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      gatewayToken: randomBytes(32).toString("base64url"),
      reasoningEffort: "max",
    })).session;
    await session.stream({ prompt: "update the version", emit: part => parts.push(part) });
    expect(fixtureError).toBeUndefined();
    expect(await readFile(join(workspace, path), "utf8")).toBe(after);
    expect(parts).toContainEqual({
      type: "file-change", toolCallId: "call_write_0|fc_write_0", files: [{
        path, operation: "update", before, after,
      }],
    });
    await session.exportCheckpoint();
  } finally {
    server.closeAllConnections();
    await Promise.all([
      session?.close(),
      server.listening ? new Promise<void>(resolve => server.close(() => resolve())) : undefined,
    ]);
    await rm(workspace, { recursive: true, force: true });
  }
});

it("restricts Plan file reads to the workspace and named attachments", {
  timeout: 15_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), "linksense-pi-plan-"));
  const workspace = join(root, "workspace");
  const attachmentPath = join(root, "attachment.txt");
  const privateText = `private-${randomUUID()}`;
  const publicText = `attachment-${randomUUID()}`;
  await mkdir(workspace);
  await writeFile(join(root, "private.txt"), privateText);
  await symlink(join(root, "private.txt"), join(workspace, "linked.txt"));
  await writeFile(attachmentPath, publicText);
  const calls = [
    { path: "../attachment.txt" },
    { path: "../private.txt" },
    { path: "linked.txt" },
  ];
  const requests: z.infer<typeof requestSchema>[] = [];
  let fixtureError: unknown;
  const server = createServer(async (request, response) => {
    try {
      let body = "";
      for await (const chunk of request) body += String(chunk);
      const parsed = requestSchema.parse(JSON.parse(body));
      const index = requests.push(parsed) - 1;
      const call = calls[index];
      if (call) respondWithToolCall(response, index, "read", call);
      else respond(response, index, "done", false);
    } catch (error) {
      fixtureError = error;
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });
  let session: Awaited<ReturnType<typeof openPiSession>>["session"] | undefined;
  try {
    await listen(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
    const parts: HarnessTurnEvent[] = [];
    session = (await openPiSession({
      sessionId: randomUUID(),
      workspace,
      model,
      collaborationMode: "plan",
      readableAttachmentPaths: [attachmentPath],
      signal: AbortSignal.timeout(12_000),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      gatewayToken: randomBytes(32).toString("base64url"),
      reasoningEffort: "max",
    })).session;
    await session.stream({
      prompt: "Inspect the attachment",
      emit: (part) => { parts.push(part); },
    });
    expect(fixtureError).toBeUndefined();
    expect(requests).toHaveLength(calls.length + 1);
    for (const request of requests) {
      expect(request.tools?.map(({ name }) => name)).toEqual(["read"]);
    }
    expect(JSON.stringify(requests[1]?.input)).toContain(publicText);
    expect(JSON.stringify(requests[2]?.input)).not.toContain(privateText);
    expect(JSON.stringify(requests[3]?.input)).not.toContain(privateText);
    expect(parts).not.toContainEqual(expect.objectContaining({ type: "tool-approval-request" }));
    await expect(readFile(join(workspace, "created.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    server.closeAllConnections();
    await Promise.all([
      session?.close(),
      server.listening ? new Promise<void>((resolve) => server.close(() => resolve())) : undefined,
    ]);
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps linked attachments read-only during an ordinary Pi turn", {
  timeout: 15_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), "linksense-pi-attachment-"));
  const workspace = join(root, "workspace");
  const attachmentPath = join(root, "attachment.txt");
  const original = `attachment-${randomUUID()}`;
  await mkdir(workspace);
  await writeFile(attachmentPath, original);
  const requests: z.infer<typeof requestSchema>[] = [];
  let fixtureError: unknown;
  const server = createServer(async (request, response) => {
    try {
      let body = "";
      for await (const chunk of request) body += String(chunk);
      const parsed = requestSchema.parse(JSON.parse(body));
      const index = requests.push(parsed) - 1;
      if (index === 0) {
        respondWithToolCall(response, index, "write", {
          path: "../attachment.txt",
          content: "unexpected",
        });
      } else {
        respond(response, index, "done", false);
      }
    } catch (error) {
      fixtureError = error;
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });
  let session: Awaited<ReturnType<typeof openPiSession>>["session"] | undefined;
  try {
    await listen(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
    const parts: HarnessTurnEvent[] = [];
    session = (await openPiSession({
      sessionId: randomUUID(),
      workspace,
      model,
      readableAttachmentPaths: [attachmentPath],
      signal: AbortSignal.timeout(12_000),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      gatewayToken: randomBytes(32).toString("base64url"),
      reasoningEffort: "max",
    })).session;
    await session.stream({
      prompt: "Update the attachment",
      emit: (part) => { parts.push(part); },
    });
    expect(fixtureError).toBeUndefined();
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1]?.input)).toContain("denied");
    expect(await readFile(attachmentPath, "utf8")).toBe(original);
    expect(parts).not.toContainEqual(expect.objectContaining({ type: "tool-approval-request" }));
  } finally {
    server.closeAllConnections();
    await Promise.all([
      session?.close(),
      server.listening ? new Promise<void>((resolve) => server.close(() => resolve())) : undefined,
    ]);
    await rm(root, { recursive: true, force: true });
  }
});

it("compacts Pi context before a model call and restores it without re-summarizing", {
  timeout: 20_000,
}, async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-pi-compaction-"));
  const token = randomBytes(32).toString("base64url");
  await writeFile(join(workspace, "large.txt"), `LARGE-CONTENT-${"x".repeat(2400)}`);
  const summaryText = `COMPACTED-SUMMARY-${randomUUID()}`;
  const requests: z.infer<typeof requestSchema>[] = [];
  const bodies: string[] = [];
  let fixtureError: unknown;
  const server = createServer(async (request, response) => {
    try {
      let body = "";
      for await (const chunk of request) body += String(chunk);
      bodies.push(body);
      const parsed = requestSchema.parse(JSON.parse(body));
      const index = requests.push(parsed) - 1;
      if (isSummaryRequest(body)) {
        respond(response, index, summaryText, false);
        return;
      }
      const inputText = JSON.stringify(parsed.input);
      if (index === 0) {
        expect(inputText).toContain("ORIGINAL-PROMPT-MARKER");
        respondWithToolCall(response, index, "read", { path: "large.txt" }, {
          input_tokens: 1800, output_tokens: 10, total_tokens: 1810,
        });
        return;
      }
      expect(inputText).toContain(summaryText);
      if (inputText.includes("SECOND-TURN-MARKER")) {
        respond(response, index, "second-reply", false);
        return;
      }
      expect(inputText).toContain("The conversation history before this point was compacted");
      expect(inputText).toContain("LARGE-CONTENT-");
      expect(inputText).not.toContain("ORIGINAL-PROMPT-MARKER");
      respond(response, index, "final-after-compaction", false, {
        input_tokens: 100, output_tokens: 5, total_tokens: 105,
      });
    } catch (error) {
      fixtureError = error;
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });
  let session: Awaited<ReturnType<typeof openPiSession>>["session"] | undefined;
  try {
    await listen(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
    const options: Parameters<typeof openPiSession>[0] = {
      sessionId: randomUUID(),
      workspace,
      model,
      contextWindow: 2000,
      signal: AbortSignal.timeout(18_000),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      gatewayToken: token,
      reasoningEffort: "low",
    };
    const parts: HarnessTurnEvent[] = [];
    session = (await openPiSession(options)).session;
    await session.stream({
      prompt: "ORIGINAL-PROMPT-MARKER inspect large.txt",
      emit: (part) => parts.push(part),
    });
    expect(fixtureError).toBeUndefined();
    expect(requests).toHaveLength(3);
    expect(bodies.filter(isSummaryRequest)).toHaveLength(1);
    expect(parts).toContainEqual(expect.objectContaining({ type: "compaction" }));
    expect(parts.filter((part) => part.type === "text-delta").map((part) => part.delta).join(""))
      .toBe("final-after-compaction");

    const resumeFrom = await session.exportCheckpoint();
    session = (await openPiSession({ ...options, resumeFrom })).session;
    parts.length = 0;
    await session.stream({
      prompt: "SECOND-TURN-MARKER",
      emit: (part) => parts.push(part),
    });
    expect(fixtureError).toBeUndefined();
    expect(bodies.filter(isSummaryRequest)).toHaveLength(1);
    expect(requests).toHaveLength(4);
    expect(parts.filter((part) => part.type === "text-delta").map((part) => part.delta).join(""))
      .toBe("second-reply");
  } finally {
    server.closeAllConnections();
    await Promise.all([
      session?.close(),
      server.listening ? new Promise<void>(resolve => server.close(() => resolve())) : undefined,
    ]);
    await rm(workspace, { recursive: true, force: true });
  }
});

it("skips Pi compaction when summarization fails and continues the turn", {
  timeout: 20_000,
}, async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-pi-compaction-failure-"));
  const token = randomBytes(32).toString("base64url");
  await writeFile(join(workspace, "large.txt"), `LARGE-CONTENT-${"x".repeat(2400)}`);
  const requests: z.infer<typeof requestSchema>[] = [];
  const bodies: string[] = [];
  let fixtureError: unknown;
  const server = createServer(async (request, response) => {
    try {
      let body = "";
      for await (const chunk of request) body += String(chunk);
      bodies.push(body);
      const parsed = requestSchema.parse(JSON.parse(body));
      const index = requests.push(parsed) - 1;
      if (isSummaryRequest(body)) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({
          error: { message: "invalid request", type: "invalid_request_error", code: "invalid_request" },
        }));
        return;
      }
      const inputText = JSON.stringify(parsed.input);
      if (index === 0) {
        respondWithToolCall(response, index, "read", { path: "large.txt" }, {
          input_tokens: 1800, output_tokens: 10, total_tokens: 1810,
        });
        return;
      }
      expect(inputText).toContain("ORIGINAL-PROMPT-MARKER");
      expect(inputText).toContain("LARGE-CONTENT-");
      expect(inputText).not.toContain("The conversation history before this point was compacted");
      respond(response, index, "final-without-compaction", false, {
        input_tokens: 100, output_tokens: 5, total_tokens: 105,
      });
    } catch (error) {
      fixtureError = error;
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });
  let session: Awaited<ReturnType<typeof openPiSession>>["session"] | undefined;
  try {
    await listen(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
    const parts: HarnessTurnEvent[] = [];
    session = (await openPiSession({
      sessionId: randomUUID(),
      workspace,
      model,
      contextWindow: 2000,
      signal: AbortSignal.timeout(18_000),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      gatewayToken: token,
      reasoningEffort: "low",
    })).session;
    await session.stream({
      prompt: "ORIGINAL-PROMPT-MARKER inspect large.txt",
      emit: (part) => parts.push(part),
    });
    expect(fixtureError).toBeUndefined();
    expect(requests).toHaveLength(3);
    expect(bodies.filter(isSummaryRequest)).toHaveLength(1);
    expect(parts).not.toContainEqual(expect.objectContaining({ type: "compaction" }));
    expect(parts.filter((part) => part.type === "text-delta").map((part) => part.delta).join(""))
      .toBe("final-without-compaction");
  } finally {
    server.closeAllConnections();
    await Promise.all([
      session?.close(),
      server.listening ? new Promise<void>(resolve => server.close(() => resolve())) : undefined,
    ]);
    await rm(workspace, { recursive: true, force: true });
  }
});

it("compacts and retries once after a recoverable length stop", {
  timeout: 20_000,
}, async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-pi-compaction-length-"));
  const token = randomBytes(32).toString("base64url");
  await writeFile(join(workspace, "large.txt"), `LARGE-CONTENT-${"x".repeat(2400)}`);
  const summaryText = `RECOVERY-SUMMARY-${randomUUID()}`;
  const requests: z.infer<typeof requestSchema>[] = [];
  const bodies: string[] = [];
  let fixtureError: unknown;
  const server = createServer(async (request, response) => {
    try {
      let body = "";
      for await (const chunk of request) body += String(chunk);
      bodies.push(body);
      const parsed = requestSchema.parse(JSON.parse(body));
      const index = requests.push(parsed) - 1;
      if (isSummaryRequest(body)) {
        respond(response, index, summaryText, false);
        return;
      }
      const inputText = JSON.stringify(parsed.input);
      if (index === 0) {
        respondWithToolCall(response, index, "read", { path: "large.txt" }, {
          input_tokens: 100, output_tokens: 10, total_tokens: 110,
        });
        return;
      }
      if (inputText.includes("ORIGINAL-PROMPT-MARKER")) {
        respondIncomplete(response, index, "partial-answer", {
          input_tokens: 1900, output_tokens: 10, total_tokens: 1910,
        });
        return;
      }
      expect(inputText).toContain(summaryText);
      expect(inputText).toContain("LARGE-CONTENT-");
      expect(inputText).not.toContain("ORIGINAL-PROMPT-MARKER");
      respond(response, index, "recovered-after-length", false, {
        input_tokens: 100, output_tokens: 5, total_tokens: 105,
      });
    } catch (error) {
      fixtureError = error;
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });
  let session: Awaited<ReturnType<typeof openPiSession>>["session"] | undefined;
  try {
    await listen(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
    const parts: HarnessTurnEvent[] = [];
    session = (await openPiSession({
      sessionId: randomUUID(),
      workspace,
      model,
      contextWindow: 2000,
      signal: AbortSignal.timeout(18_000),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      gatewayToken: token,
      reasoningEffort: "low",
    })).session;
    await session.stream({
      prompt: "ORIGINAL-PROMPT-MARKER inspect large.txt",
      emit: (part) => parts.push(part),
    });
    expect(fixtureError).toBeUndefined();
    expect(requests).toHaveLength(4);
    expect(bodies.filter(isSummaryRequest)).toHaveLength(1);
    expect(parts).toContainEqual(expect.objectContaining({ type: "compaction" }));
    expect(JSON.stringify(parts)).not.toContain("partial-answer");
    expect(parts.filter((part) => part.type === "text-delta").map((part) => part.delta).join(""))
      .toBe("recovered-after-length");
    await session.exportCheckpoint();
  } finally {
    server.closeAllConnections();
    await Promise.all([
      session?.close(),
      server.listening ? new Promise<void>(resolve => server.close(() => resolve())) : undefined,
    ]);
    await rm(workspace, { recursive: true, force: true });
  }
});

it("compacts and retries a length stop before a tool call and restores the recovered transcript", {
  timeout: 20_000,
}, async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-pi-compaction-tool-"));
  const token = randomBytes(32).toString("base64url");
  await writeFile(join(workspace, "large.txt"), `LARGE-CONTENT-${"x".repeat(2400)}`);
  await writeFile(join(workspace, "small.txt"), `SMALL-CONTENT-${"y".repeat(80)}`);
  const summaryText = `RECOVERY-TOOL-SUMMARY-${randomUUID()}`;
  const requests: z.infer<typeof requestSchema>[] = [];
  const bodies: string[] = [];
  let normalRequests = 0;
  let fixtureError: unknown;
  const server = createServer(async (request, response) => {
    try {
      let body = "";
      for await (const chunk of request) body += String(chunk);
      bodies.push(body);
      const parsed = requestSchema.parse(JSON.parse(body));
      const index = requests.push(parsed) - 1;
      if (isSummaryRequest(body)) {
        respond(response, index, summaryText, false);
        return;
      }
      const normal = normalRequests++;
      const inputText = JSON.stringify(parsed.input);
      if (normal === 0) {
        respondWithToolCall(response, index, "read", { path: "large.txt" }, {
          input_tokens: 100, output_tokens: 10, total_tokens: 110,
        });
        return;
      }
      if (normal === 1) {
        expect(inputText).toContain("ORIGINAL-PROMPT-MARKER");
        respondIncomplete(response, index, "partial-answer", {
          input_tokens: 1900, output_tokens: 10, total_tokens: 1910,
        });
        return;
      }
      if (normal === 2) {
        expect(inputText).toContain(summaryText);
        expect(inputText).toContain("LARGE-CONTENT-");
        expect(inputText).not.toContain("ORIGINAL-PROMPT-MARKER");
        expect(inputText.match(/call_read_0/gu)?.length ?? 0).toBeGreaterThanOrEqual(2);
        respondWithToolCall(response, index, "read", { path: "small.txt" }, {
          input_tokens: 100, output_tokens: 5, total_tokens: 105,
        });
        return;
      }
      if (inputText.includes("AFTER-RESUME-MARKER")) {
        expect(inputText).toContain(summaryText);
        respond(response, index, "resumed-after-recovery", false);
        return;
      }
      expect(inputText).toContain(summaryText);
      expect(inputText).toContain("SMALL-CONTENT-");
      expect(inputText.match(/call_read_3/gu)?.length ?? 0).toBeGreaterThanOrEqual(2);
      respond(response, index, "recovered-tool-final", false, {
        input_tokens: 100, output_tokens: 5, total_tokens: 105,
      });
    } catch (error) {
      fixtureError = error;
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });
  let session: Awaited<ReturnType<typeof openPiSession>>["session"] | undefined;
  try {
    await listen(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
    const options: Parameters<typeof openPiSession>[0] = {
      sessionId: randomUUID(),
      workspace,
      model,
      contextWindow: 2000,
      signal: AbortSignal.timeout(18_000),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      gatewayToken: token,
      reasoningEffort: "low",
    };
    const parts: HarnessTurnEvent[] = [];
    session = (await openPiSession(options)).session;
    await session.stream({
      prompt: "ORIGINAL-PROMPT-MARKER inspect large.txt",
      emit: (part) => parts.push(part),
    });
    expect(fixtureError).toBeUndefined();
    expect(bodies.filter(isSummaryRequest)).toHaveLength(1);
    expect(normalRequests).toBe(4);
    expect(parts).toContainEqual(expect.objectContaining({ type: "compaction" }));
    expect(parts.filter((part) => part.type === "text-delta").map((part) => part.delta).join(""))
      .toContain("recovered-tool-final");

    const resumeFrom = await session.exportCheckpoint();
    session = (await openPiSession({ ...options, resumeFrom })).session;
    parts.length = 0;
    await session.stream({
      prompt: "AFTER-RESUME-MARKER",
      emit: (part) => parts.push(part),
    });
    expect(fixtureError).toBeUndefined();
    expect(bodies.filter(isSummaryRequest)).toHaveLength(1);
    expect(normalRequests).toBe(5);
    expect(parts.filter((part) => part.type === "text-delta").map((part) => part.delta).join(""))
      .toBe("resumed-after-recovery");
  } finally {
    server.closeAllConnections();
    await Promise.all([
      session?.close(),
      server.listening ? new Promise<void>(resolve => server.close(() => resolve())) : undefined,
    ]);
    await rm(workspace, { recursive: true, force: true });
  }
});

it("ignores zero-usage assistant messages when estimating Pi context", {
  timeout: 20_000,
}, async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-pi-compaction-zero-usage-"));
  const token = randomBytes(32).toString("base64url");
  await writeFile(join(workspace, "large.txt"), `LARGE-CONTENT-${"x".repeat(1400)}`);
  const summaryText = `ZERO-USAGE-SUMMARY-${randomUUID()}`;
  const bodies: string[] = [];
  const requests: z.infer<typeof requestSchema>[] = [];
  let fixtureError: unknown;
  const server = createServer(async (request, response) => {
    try {
      let body = "";
      for await (const chunk of request) body += String(chunk);
      bodies.push(body);
      const parsed = requestSchema.parse(JSON.parse(body));
      const index = requests.push(parsed) - 1;
      if (isSummaryRequest(body)) {
        respond(response, index, summaryText, false);
        return;
      }
      const inputText = JSON.stringify(parsed.input);
      if (index === 0) {
        respondWithToolCall(response, index, "read", { path: "large.txt" }, {
          input_tokens: 0, output_tokens: 0, total_tokens: 0,
        });
        return;
      }
      expect(inputText).toContain(summaryText);
      expect(inputText).toContain("LARGE-CONTENT-");
      expect(inputText).not.toContain("ZERO-USAGE-MARKER");
      respond(response, index, "zero-usage-compacted", false, {
        input_tokens: 100, output_tokens: 5, total_tokens: 105,
      });
    } catch (error) {
      fixtureError = error;
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });
  let session: Awaited<ReturnType<typeof openPiSession>>["session"] | undefined;
  try {
    await listen(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
    const parts: HarnessTurnEvent[] = [];
    session = (await openPiSession({
      sessionId: randomUUID(),
      workspace,
      model,
      contextWindow: 2000,
      signal: AbortSignal.timeout(18_000),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      gatewayToken: token,
      reasoningEffort: "low",
    })).session;
    await session.stream({
      prompt: `ZERO-USAGE-MARKER ${"z".repeat(8_000)}`,
      emit: (part) => parts.push(part),
    });
    expect(fixtureError).toBeUndefined();
    expect(bodies.filter(isSummaryRequest)).toHaveLength(1);
    expect(parts).toContainEqual(expect.objectContaining({ type: "compaction" }));
    expect(parts.filter((part) => part.type === "text-delta").map((part) => part.delta).join(""))
      .toBe("zero-usage-compacted");
  } finally {
    server.closeAllConnections();
    await Promise.all([
      session?.close(),
      server.listening ? new Promise<void>(resolve => server.close(() => resolve())) : undefined,
    ]);
    await rm(workspace, { recursive: true, force: true });
  }
});

it("reuses Pi split-turn and file-list summaries for Pi compaction", {
  timeout: 20_000,
}, async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-pi-compaction-split-"));
  const token = randomBytes(32).toString("base64url");
  await writeFile(join(workspace, "early.txt"), "EARLY-CONTENT");
  await writeFile(join(workspace, "large.txt"), `LARGE-CONTENT-${"x".repeat(1400)}`);
  const historySummary = `HISTORY-SUMMARY-${randomUUID()}`;
  const turnSummary = `TURN-SUMMARY-${randomUUID()}`;
  const bodies: string[] = [];
  const requests: z.infer<typeof requestSchema>[] = [];
  let normalRequests = 0;
  let fixtureError: unknown;
  const server = createServer(async (request, response) => {
    try {
      let body = "";
      for await (const chunk of request) body += String(chunk);
      bodies.push(body);
      const parsed = requestSchema.parse(JSON.parse(body));
      const index = requests.push(parsed) - 1;
      if (isSummaryRequest(body)) {
        respond(response, index, body.includes("Create a concise checkpoint") ? turnSummary : historySummary, false);
        return;
      }
      const normal = normalRequests++;
      const inputText = JSON.stringify(parsed.input);
      if (normal === 0) {
        respondWithToolCall(response, index, "read", { path: "early.txt" }, {
          input_tokens: 100, output_tokens: 5, total_tokens: 105,
        });
        return;
      }
      if (normal === 1) {
        respond(response, index, "FIRST-REPLY-MARKER", false, {
          input_tokens: 100, output_tokens: 5, total_tokens: 105,
        });
        return;
      }
      if (normal === 2) {
        expect(inputText).toContain("SECOND-USER-MARKER");
        respondWithToolCall(response, index, "read", { path: "large.txt" }, {
          input_tokens: 1800, output_tokens: 10, total_tokens: 1810,
        });
        return;
      }
      expect(inputText).toContain(historySummary);
      expect(inputText).toContain(turnSummary);
      expect(inputText).toContain("**Turn Context (split turn):**");
      expect(inputText).toContain("<read-files>");
      expect(inputText).toContain("early.txt");
      expect(inputText).toContain("LARGE-CONTENT-");
      expect(inputText).not.toContain("FIRST-USER-MARKER");
      expect(inputText).not.toContain("SECOND-USER-MARKER");
      expect(inputText).not.toContain("FIRST-REPLY-MARKER");
      respond(response, index, "split-turn-final", false, {
        input_tokens: 100, output_tokens: 5, total_tokens: 105,
      });
    } catch (error) {
      fixtureError = error;
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });
  let session: Awaited<ReturnType<typeof openPiSession>>["session"] | undefined;
  try {
    await listen(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
    const parts: HarnessTurnEvent[] = [];
    const options: Parameters<typeof openPiSession>[0] = {
      sessionId: randomUUID(),
      workspace,
      model,
      contextWindow: 2000,
      signal: AbortSignal.timeout(18_000),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      gatewayToken: token,
      reasoningEffort: "low",
    };
    session = (await openPiSession(options)).session;
    await session.stream({
      prompt: "FIRST-USER-MARKER inspect early.txt",
      emit: (part) => parts.push(part),
    });
    expect(fixtureError).toBeUndefined();
    const firstResume = await session.exportCheckpoint();
    session = (await openPiSession({ ...options, resumeFrom: firstResume })).session;
    await session.stream({
      prompt: "SECOND-USER-MARKER inspect large.txt",
      emit: (part) => parts.push(part),
    });
    expect(fixtureError).toBeUndefined();
    expect(bodies.filter(isSummaryRequest)).toHaveLength(2);
    expect(normalRequests).toBe(4);
    expect(parts).toContainEqual(expect.objectContaining({ type: "compaction" }));
    expect(parts.filter((part) => part.type === "text-delta").map((part) => part.delta).join(""))
      .toContain("split-turn-final");
  } finally {
    server.closeAllConnections();
    await Promise.all([
      session?.close(),
      server.listening ? new Promise<void>(resolve => server.close(() => resolve())) : undefined,
    ]);
    await rm(workspace, { recursive: true, force: true });
  }
});

it("compacts after a successful response that silently overflowed the context window", {
  timeout: 20_000,
}, async () => {
  const workspace = await mkdtemp(join(tmpdir(), "linksense-pi-compaction-silent-"));
  const token = randomBytes(32).toString("base64url");
  const summaryText = `SILENT-OVERFLOW-SUMMARY-${randomUUID()}`;
  const bodies: string[] = [];
  const requests: z.infer<typeof requestSchema>[] = [];
  let normalRequests = 0;
  let fixtureError: unknown;
  const server = createServer(async (request, response) => {
    try {
      let body = "";
      for await (const chunk of request) body += String(chunk);
      bodies.push(body);
      const parsed = requestSchema.parse(JSON.parse(body));
      const index = requests.push(parsed) - 1;
      if (isSummaryRequest(body)) {
        respond(response, index, summaryText, false);
        return;
      }
      const normal = normalRequests++;
      const inputText = JSON.stringify(parsed.input);
      if (normal === 0) {
        expect(inputText).toContain("FIRST-TURN-MARKER");
        respond(response, index, "first-reply", false, {
          input_tokens: 100, output_tokens: 5, total_tokens: 105,
        });
        return;
      }
      if (normal === 1) {
        expect(inputText).toContain("SECOND-TURN-MARKER");
        respond(response, index, "silent-overflow-answer", false, {
          input_tokens: 7000, output_tokens: 10, total_tokens: 7010,
        });
        return;
      }
      expect(inputText).toContain(summaryText);
      expect(inputText).toContain("THIRD-TURN-MARKER");
      expect(inputText).not.toContain("FIRST-TURN-MARKER");
      expect(inputText).not.toContain("first-reply");
      respond(response, index, "third-reply", false, {
        input_tokens: 100, output_tokens: 5, total_tokens: 105,
      });
    } catch (error) {
      fixtureError = error;
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });
  let session: Awaited<ReturnType<typeof openPiSession>>["session"] | undefined;
  try {
    await listen(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
    const options: Parameters<typeof openPiSession>[0] = {
      sessionId: randomUUID(),
      workspace,
      model,
      contextWindow: 6000,
      signal: AbortSignal.timeout(18_000),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      gatewayToken: token,
      reasoningEffort: "low",
    };
    const parts: HarnessTurnEvent[] = [];
    session = (await openPiSession(options)).session;
    await session.stream({
      prompt: "FIRST-TURN-MARKER",
      emit: (part) => parts.push(part),
    });
    expect(fixtureError).toBeUndefined();
    const firstResume = await session.exportCheckpoint();
    session = (await openPiSession({ ...options, resumeFrom: firstResume })).session;
    parts.length = 0;
    await session.stream({
      prompt: `SECOND-TURN-MARKER ${"b".repeat(4000)}`,
      emit: (part) => parts.push(part),
    });
    expect(fixtureError).toBeUndefined();
    expect(bodies.filter(isSummaryRequest)).toHaveLength(1);
    expect(parts).toContainEqual(expect.objectContaining({ type: "compaction" }));
    expect(parts.filter((part) => part.type === "text-delta").map((part) => part.delta).join(""))
      .toBe("silent-overflow-answer");

    const resumeFrom = await session.exportCheckpoint();
    session = (await openPiSession({ ...options, resumeFrom })).session;
    parts.length = 0;
    await session.stream({
      prompt: "THIRD-TURN-MARKER",
      emit: (part) => parts.push(part),
    });
    expect(fixtureError).toBeUndefined();
    expect(bodies.filter(isSummaryRequest)).toHaveLength(1);
    expect(parts.filter((part) => part.type === "text-delta").map((part) => part.delta).join(""))
      .toBe("third-reply");
  } finally {
    server.closeAllConnections();
    await Promise.all([
      session?.close(),
      server.listening ? new Promise<void>(resolve => server.close(() => resolve())) : undefined,
    ]);
    await rm(workspace, { recursive: true, force: true });
  }
});

function listen(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
}

type TestUsage = { input_tokens: number; output_tokens: number; total_tokens: number };
const defaultUsage: TestUsage = { input_tokens: 6, output_tokens: 3, total_tokens: 9 };

function isSummaryRequest(body: string): boolean {
  return body.includes("context summarization assistant");
}

function respond(
  response: ServerResponse,
  number: number,
  text: string,
  holdOpen: boolean,
  usage: TestUsage = defaultUsage,
): void {
  const item = {
    type: "message",
    id: `msg_${number}`,
    role: "assistant",
  };
  const completed = {
    ...item,
    status: "completed",
    content: [{ type: "output_text", text, annotations: [] }],
  };
  let sequence = 0;
  const send = (type: string, data: object) => {
    response.write(`event: ${type}\ndata: ${JSON.stringify({
      type,
      sequence_number: sequence++,
      ...data,
    })}\n\n`);
  };
  response.writeHead(200, { "content-type": "text/event-stream" });
  send("response.created", {
    response: {
      id: `resp_${number}`,
      object: "response",
      model,
      status: "in_progress",
      output: [],
    },
  });
  send("response.output_item.added", {
    output_index: 0,
    item: { ...item, status: "in_progress", content: [] },
  });
  send("response.output_text.delta", {
    output_index: 0,
    content_index: 0,
    item_id: item.id,
    delta: text,
  });
  if (holdOpen) return;
  finishResponse(response, number, text, item, completed, send, usage);
}

function finishResponse(
  response: ServerResponse,
  number: number,
  text: string,
  item = { type: "message", id: `msg_${number}`, role: "assistant" },
  completed = {
    ...item,
    status: "completed",
    content: [{ type: "output_text", text, annotations: [] }],
  },
  send?: (type: string, data: object) => void,
  usage: TestUsage = defaultUsage,
): void {
  let sequence = 100;
  const write = send ?? ((type: string, data: object) => {
    response.write(`event: ${type}\ndata: ${JSON.stringify({
      type,
      sequence_number: sequence++,
      ...data,
    })}\n\n`);
  });
  write("response.output_item.done", {
    output_index: 0,
    item: completed,
  });
  write("response.completed", {
    response: {
      id: `resp_${number}`,
      object: "response",
      model,
      status: "completed",
      output: [completed],
      usage,
    },
  });
  response.end();
}

function respondIncomplete(
  response: ServerResponse,
  number: number,
  text: string,
  usage: TestUsage,
): void {
  const item = { type: "message", id: `msg_${number}`, role: "assistant" };
  const completed = {
    ...item,
    status: "incomplete",
    content: [{ type: "output_text", text, annotations: [] }],
  };
  let sequence = 0;
  const send = (type: string, data: object) => {
    response.write(`event: ${type}\ndata: ${JSON.stringify({
      type,
      sequence_number: sequence++,
      ...data,
    })}\n\n`);
  };
  response.writeHead(200, { "content-type": "text/event-stream" });
  send("response.created", {
    response: {
      id: `resp_${number}`,
      object: "response",
      model,
      status: "in_progress",
      output: [],
    },
  });
  send("response.output_item.added", {
    output_index: 0,
    item: { ...item, status: "in_progress", content: [] },
  });
  send("response.output_text.delta", {
    output_index: 0,
    content_index: 0,
    item_id: item.id,
    delta: text,
  });
  send("response.output_item.done", { output_index: 0, item: completed });
  send("response.incomplete", {
    response: {
      id: `resp_${number}`,
      object: "response",
      model,
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output: [completed],
      usage,
    },
  });
  response.end();
}

function respondWithToolCall(
  response: ServerResponse,
  number: number,
  toolName: string,
  args: Record<string, unknown>,
  usage: TestUsage = defaultUsage,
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
      type,
      sequence_number: sequence++,
      ...data,
    })}\n\n`);
  };
  response.writeHead(200, { "content-type": "text/event-stream" });
  send("response.created", {
    response: {
      id: `resp_${number}`,
      object: "response",
      model,
      status: "in_progress",
      output: [],
    },
  });
  send("response.output_item.added", { output_index: 0, item });
  send("response.function_call_arguments.done", {
    item_id: item.id,
    output_index: 0,
    arguments: argumentsJson,
  });
  const completed = { ...item, status: "completed", arguments: argumentsJson };
  send("response.output_item.done", { output_index: 0, item: completed });
  send("response.completed", {
    response: {
      id: `resp_${number}`,
      object: "response",
      model,
      status: "completed",
      output: [completed],
      usage,
    },
  });
  response.end();
}
