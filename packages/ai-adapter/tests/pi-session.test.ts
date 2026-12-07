import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HarnessV1Session, HarnessV1StreamPart } from "@ai-sdk/harness";
import { expect, it } from "vitest";
import { z } from "zod";

import { openPiSession } from "../src/pi-session.js";

const model = "fixture-provider/fixture-model";
const requestSchema = z.object({
  model: z.literal(model),
  inputs: z.never().optional(),
  input: z.array(z.json()),
  stream: z.literal(true),
  store: z.literal(false),
  tools: z.array(z.never()).optional(),
  reasoning: z.object({ effort: z.literal("max") }),
});

it("runs and resumes text turns through the authorized Responses model and aborts in-flight inference", {
  timeout: 15_000,
}, async () => {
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
    session = (await openPiSession({ ...options, resumeFrom })).session;
    expect(session.isResume).toBe(true);
    parts.length = 0;
    await (await session.doPromptTurn(turn("second prompt"))).done;
    expect(fixtureError).toBeUndefined();
    expect(parts.at(-1)).toMatchObject({ type: "finish" });
    expect(requests[1]?.input).toEqual(expect.arrayContaining([
      { role: "user", content: [{ type: "input_text", text: "first prompt" }] },
      expect.objectContaining({ role: "assistant", content: [
        { type: "output_text", text: "reply", annotations: [] },
      ] }),
      { role: "user", content: [{ type: "input_text", text: "second prompt" }] },
    ]));
    expect(JSON.stringify(requests)).not.toContain("fixture-private");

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

function respond(response: ServerResponse, number: number, holdOpen: boolean): void {
  const text = "reply";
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
