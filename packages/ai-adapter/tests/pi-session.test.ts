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

function listen(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
}

function respond(
  response: ServerResponse,
  number: number,
  text: string,
  holdOpen: boolean,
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
  finishResponse(response, number, text, item, completed, send);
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
      usage: { input_tokens: 6, output_tokens: 3, total_tokens: 9 },
    },
  });
  response.end();
}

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
      usage: { input_tokens: 6, output_tokens: 3, total_tokens: 9 },
    },
  });
  response.end();
}
