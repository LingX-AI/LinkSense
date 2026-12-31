import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { HarnessTurnEvent } from "../src/harness-v2-session.js";
import { coreMcpServerKey } from "@linksense/shared";
import { expect, it } from "vitest";
import { z } from "zod";

import { openClaudeSession } from "../src/claude-session.js";

const model = "fixture-model";
const requestSchema = z.object({
  model: z.string(),
  stream: z.literal(true),
  messages: z.array(z.json()),
  tools: z.array(z.object({ name: z.string() })).optional(),
});
const mcpToolName = `mcp__harness__mcp__${coreMcpServerKey}__fixture_core_tool`;

it("rejects invalid Claude configuration and resume state", async () => {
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
    { reasoningEffort: "minimal" as const },
    { reasoningEffort: "ultra" as const },
    { collaborationMode: "plan" as const, goal: { objective: "mixed" } },
    {
      resumeFrom: {
        type: "resume-session" as const,
        harnessId: "claude" as const,
        specificationVersion: "harness-v2" as const,
        data: {},
      },
    },
  ]) {
    await expect(openClaudeSession({ ...base, ...change })).rejects.toThrow();
  }
});

it("runs Vercel Claude Code with host tools, resumes, and keeps the gateway credential private", {
  timeout: 45_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), "linksense-claude-"));
  const workspace = join(root, "workspace");
  const runtimeHome = join(root, "runtime");
  const token = randomBytes(32).toString("base64url");
  const marker = `core-${randomUUID()}`;
  const requests: z.infer<typeof requestSchema>[] = [];
  const responses: (string | { tool: string; input: Record<string, unknown> })[] = [
    "first-answer",
    "steered-answer",
    { tool: mcpToolName, input: { query: "hello" } },
    "second-answer",
    "second-answer",
  ];
  const errors: unknown[] = [];
  const server = createServer(async (request, response) => {
    try {
      expect(request.method).toBe("POST");
      expect(new URL(request.url ?? "/", "http://fixture").pathname).toBe("/v1/messages");
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      let body = "";
      for await (const chunk of request) body += String(chunk);
      expect(body).not.toContain(token);
      const parsed = requestSchema.parse(JSON.parse(body));
      const index = requests.push(parsed) - 1;
      if (index === 0) await session?.steer?.("steering-marker");
      const next = responses[index];
      if (next === undefined) throw new Error("Unexpected Claude request");
      respond(response, typeof next === "string" ? next : next.tool, typeof next === "string" ? undefined : next.input);
    } catch (error) {
      errors.push(error);
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });
  let session: Awaited<ReturnType<typeof openClaudeSession>>["session"] | undefined;
  try {
    await Promise.all([mkdir(workspace), mkdir(runtimeHome)]);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
    const options: Parameters<typeof openClaudeSession>[0] = {
      sessionId: randomUUID(),
      workspace,
      runtimeHome,
      model,
      signal: AbortSignal.timeout(35_000),
      gatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      gatewayToken: token,
      reasoningEffort: "max",
      mcpServers: {
        [coreMcpServerKey]: {
          command: process.execPath,
          args: [fileURLToPath(new URL("./fixtures/core-mcp-fixture-server.mjs", import.meta.url))],
          env: { LINKSENSE_FIXTURE_MARKER: marker },
        },
      },
    };
    const parts: HarnessTurnEvent[] = [];
    const turn = (prompt: string) => ({
      prompt,
      emit: (part: HarnessTurnEvent) => parts.push(part),
    });
    session = (await openClaudeSession(options)).session;
    expect(session.steer).toBeDefined();
    await session.stream(turn("first prompt"));
    expect(JSON.stringify(requests[1]?.messages).split("steering-marker")).toHaveLength(2);
    await expect(session.steer?.("late")).rejects.toThrow("No active turn");
    expect(requests[0]?.tools?.map(({ name }) => name)).toEqual(expect.arrayContaining([
      "Read",
      "Write",
      "Edit",
      "Glob",
      "Grep",
      mcpToolName,
    ]));
    expect(parts.filter((part) => part.type === "text-delta")
      .map((part) => part.delta).join("")).toBe("first-answersteered-answer");
    const resumeFrom = await session.exportCheckpoint();
    expect(resumeFrom).toMatchObject({
      type: "resume-session",
      harnessId: "claude",
      specificationVersion: "harness-v2",
    });
    expect(JSON.stringify(resumeFrom)).not.toContain(token);

    session = (await openClaudeSession({
      ...options,
      resumeFrom,
      collaborationMode: "plan",
    })).session;
    expect(session.isResume).toBe(true);
    expect(session.steer).toBeUndefined();
    parts.length = 0;
    await session.stream(turn("second prompt"));
    expect(requests[2]?.tools?.map(({ name }) => name)).toEqual(expect.arrayContaining([
      "Read",
      mcpToolName,
    ]));
    expect(requests[2]?.tools?.map(({ name }) => name)).toEqual(["Read", mcpToolName]);
    expect(JSON.stringify(requests[3]?.messages)).toContain(marker);
    expect(JSON.stringify(requests[3]?.messages).split("steering-marker")).toHaveLength(2);
    expect(parts.filter((part) => part.type === "text-delta")
      .map((part) => part.delta).join("")).toBe("second-answer");
    expect(errors).toEqual([]);
    await session.exportCheckpoint();
  } finally {
    await session?.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

function respond(
  response: ServerResponse,
  result: string,
  toolInput?: Record<string, unknown>,
): void {
  const usage = {
    input_tokens: 7,
    output_tokens: 3,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  };
  const send = (type: string, data: Record<string, unknown> = {}) => {
    response.write(`event: ${type}\ndata: ${JSON.stringify({
      type,
      ...data,
    })}\n\n`);
  };
  response.writeHead(200, { "content-type": "text/event-stream" });
  send("message_start", {
    message: {
      id: `msg_${randomUUID()}`,
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage,
    },
  });
  if (toolInput === undefined) {
    send("content_block_start", {
      index: 0,
      content_block: { type: "text", text: "" },
    });
    send("content_block_delta", {
      index: 0,
      delta: { type: "text_delta", text: result },
    });
  } else {
    send("content_block_start", {
      index: 0,
      content_block: {
        type: "tool_use",
        id: `toolu_${randomUUID()}`,
        name: result,
        input: {},
      },
    });
    send("content_block_delta", {
      index: 0,
      delta: {
        type: "input_json_delta",
        partial_json: JSON.stringify(toolInput),
      },
    });
  }
  send("content_block_stop", { index: 0 });
  send("message_delta", {
    delta: {
      stop_reason: toolInput === undefined ? "end_turn" : "tool_use",
      stop_sequence: null,
    },
    usage,
  });
  send("message_stop");
  response.end();
}
