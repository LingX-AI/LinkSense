import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { findPackageJSON } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HarnessV1Session, HarnessV1StartOptions } from "@ai-sdk/harness";
import { expect, it } from "vitest";
import { z } from "zod";

import {
  AI_HARNESS_VERSIONS,
  createHarness,
  type HarnessV1StreamPart,
} from "../src/index.js";

const model = "fixture-model";
const modelApis = ["openai-completions", "openai-responses"] as const;
const requestFields = {
  model: z.literal(model),
  stream: z.literal(true),
  tools: z.array(z.unknown()).optional(),
};
const messageSchema = z.object({
  role: z.string(),
  type: z.literal("message").optional(),
  id: z.string().optional(),
  status: z.string().optional(),
  content: z.union([
    z.string(),
    z.array(z.object({
      type: z.enum(["text", "input_text", "output_text"]),
      text: z.string(),
    })),
  ]),
});
const completionsRequestSchema = z.object({
  ...requestFields,
  messages: z.array(messageSchema),
});
const responsesRequestSchema = z.object({
  ...requestFields,
  input: z.array(messageSchema),
  store: z.literal(false),
  previous_response_id: z.never().optional(),
});

it.each(modelApis)(
  "%s streams, reopens a completed conversation, and aborts an active turn with the pinned Pi runtime",
  { timeout: 15_000 },
  verifyPiRuntime,
);

async function verifyPiRuntime(api: (typeof modelApis)[number]): Promise<void> {
  const packageFile = findPackageJSON(
    "@earendil-works/pi-coding-agent",
    import.meta.resolve("@ai-sdk/harness-pi"),
  );
  if (!packageFile) throw new Error("Pi runtime package is not installed");
  expect(z.object({ version: z.string() }).parse(
    JSON.parse(await readFile(packageFile, "utf8")),
  ).version).toBe(AI_HARNESS_VERSIONS.runtimes.pi);

  const root = await mkdtemp(join(tmpdir(), "linksense-pi-test-"));
  const workDir = join(root, "workspace");
  const agentDir = join(root, "agent");
  const usesResponses = api === "openai-responses";
  const requests: Array<z.infer<typeof completionsRequestSchema>> = [];
  const abort = new AbortController();
  let pendingResponseClosed = false;
  const server = createServer(async (request, response) => {
    try {
      const endpoint = usesResponses ? "/v1/responses" : "/v1/chat/completions";
      if (request.method !== "POST" || request.url !== endpoint) {
        response.writeHead(404).end();
        return;
      }
      if (
        request.headers.authorization !== "Bearer fixture-key" ||
        !request.headers["content-type"]?.startsWith("application/json")
      ) {
        response.writeHead(401).end();
        return;
      }
      let body = "";
      request.setEncoding("utf8");
      for await (const chunk of request) body += chunk;
      const parsed: unknown = JSON.parse(body);
      if (usesResponses) {
        const { input, ...fields } = responsesRequestSchema.parse(parsed);
        requests.push({ ...fields, messages: input });
      } else {
        requests.push(completionsRequestSchema.parse(parsed));
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      const holdOpen = requests.length === 3;
      if (holdOpen) {
        response.once("close", () => { pendingResponseClosed = true; });
      }
      if (usesResponses) {
        writeResponsesStream(
          response,
          requests.length,
          holdOpen ? ["partial"] : ["Pi ", "reply"],
          holdOpen,
        );
      } else if (holdOpen) {
        writeChunk(response, { role: "assistant", content: "partial" });
      } else {
        writeChunk(response, { role: "assistant", content: "Pi " });
        writeChunk(response, { content: "reply" });
        writeChunk(response, {}, "stop");
        response.end("data: [DONE]\n\n");
      }
    } catch {
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });

  let session: HarnessV1Session | undefined;
  try {
    await Promise.all([mkdir(workDir), mkdir(agentDir)]);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");

    const newHarness = () => createHarness("pi", {
      agentDir,
      auth: {},
      reattachInProcess: false,
      providers: {
        fixture: {
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          api,
          apiKey: "fixture-key",
          models: [{
            id: model,
            name: "Fixture model",
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128_000,
            maxTokens: 4_096,
          }],
        },
      },
    });
    const start: HarnessV1StartOptions = {
      sessionId: randomUUID(),
      sessionWorkDir: workDir,
      sandboxSession: emptyWorkspace(workDir),
      builtinToolFiltering: { mode: "allow", toolNames: [] },
    };
    const parts: HarnessV1StreamPart[] = [];
    const turn = (prompt: string, abortSignal = AbortSignal.timeout(4_000)) => ({
      prompt,
      model: `fixture/${model}`,
      skills: [],
      tools: [],
      abortSignal,
      emit: (part: HarnessV1StreamPart) => parts.push(part),
    });

    session = await newHarness().doStart(start);
    expect(session.isResume).toBe(false);
    const first = await session.doPromptTurn(turn("first prompt"));
    await first.done;
    expectFinishedReply(parts);
    if (usesResponses) expectResponsesUsage(parts);

    const resumeFrom = await session.doStop();
    expect(resumeFrom).toMatchObject({
      type: "resume-session",
      harnessId: "pi",
      specificationVersion: "harness-v1",
    });
    session = await newHarness().doStart({ ...start, resumeFrom: structuredClone(resumeFrom) });
    expect(session.isResume).toBe(true);
    expect(session.sessionId).toBe(start.sessionId);
    parts.length = 0;
    const second = await session.doPromptTurn(turn("second prompt"));
    await second.done;
    expectFinishedReply(parts);
    if (usesResponses) expectResponsesUsage(parts);

    parts.length = 0;
    const pending = await session.doPromptTurn(turn(
      "abort this prompt",
      AbortSignal.any([abort.signal, AbortSignal.timeout(4_000)]),
    ));
    try {
      await expect.poll(() => streamedText(parts)).toBe("partial");
    } finally {
      abort.abort();
    }
    await pending.done;
    await expect.poll(() => pendingResponseClosed).toBe(true);
    expect(parts.at(-1)?.type).toBe("error");
    expect(parts.some(({ type }) => type === "finish")).toBe(false);

    expect(requests).toHaveLength(3);
    const history = requests[1]?.messages.filter(({ role }) => role !== "system");
    expect(requests.every(({ tools }) => !tools?.length)).toBe(true);
    if (usesResponses) {
      expect(history).toEqual([
        { role: "user", content: [{ type: "input_text", text: "first prompt" }] },
        {
          id: "msg_fixture_1",
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: "Pi reply" }],
        },
        { role: "user", content: [{ type: "input_text", text: "second prompt" }] },
      ]);
    } else {
      expect(history?.map(({ role, content }) => [
        role,
        typeof content === "string" ? content : content.map(({ text }) => text).join(""),
      ])).toEqual([
        ["user", "first prompt"],
        ["assistant", "Pi reply"],
        ["user", "second prompt"],
      ]);
    }
  } finally {
    abort.abort();
    const closed = server.listening
      ? new Promise<void>((resolve) => server.close(() => resolve()))
      : Promise.resolve();
    server.closeAllConnections();
    try {
      await Promise.all([session?.doDestroy(), closed]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
}

function expectResponsesUsage(parts: HarnessV1StreamPart[]): void {
  expect(parts.at(-1)).toMatchObject({
    type: "finish",
    totalUsage: {
      inputTokens: { total: 11, noCache: 8, cacheRead: 3, cacheWrite: 0 },
      outputTokens: { total: 5, text: 5, reasoning: 0 },
    },
  });
}

function writeResponsesStream(
  response: ServerResponse,
  requestNumber: number,
  deltas: string[],
  holdOpen: boolean,
): void {
  let sequence = 0;
  const send = (type: string, data: object) => {
    response.write(`event: ${type}\ndata: ${JSON.stringify({
      type,
      sequence_number: sequence++,
      ...data,
    })}\n\n`);
  };
  const item = {
    id: `msg_fixture_${requestNumber}`,
    type: "message",
    role: "assistant",
    status: "in_progress",
    content: [],
  };
  const result = {
    id: `resp_fixture_${requestNumber}`,
    object: "response",
    model,
    created_at: 1,
    status: "in_progress",
    output: [],
  };
  const location = { item_id: item.id, output_index: 0, content_index: 0 };
  const content = { type: "output_text", text: "", annotations: [] };
  send("response.created", { response: result });
  send("response.output_item.added", { output_index: 0, item });
  send("response.content_part.added", { ...location, part: content });
  for (const delta of deltas) send("response.output_text.delta", { ...location, delta });
  if (holdOpen) return;

  const text = deltas.join("");
  const part = { ...content, text };
  const completed = { ...item, status: "completed", content: [part] };
  send("response.output_text.done", { ...location, text });
  send("response.content_part.done", { ...location, part });
  send("response.output_item.done", { output_index: 0, item: completed });
  send("response.completed", {
    response: {
      ...result,
      status: "completed",
      output: [completed],
      usage: {
        input_tokens: 11,
        input_tokens_details: { cached_tokens: 3 },
        output_tokens: 5,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: 16,
      },
    },
  });
  response.end();
}

function writeChunk(response: ServerResponse, delta: object, finishReason: string | null = null): void {
  response.write(`data: ${JSON.stringify({
    id: "chatcmpl-fixture",
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`);
}

function streamedText(parts: HarnessV1StreamPart[]): string {
  return parts.filter((part) => part.type === "text-delta").map(({ delta }) => delta).join("");
}

function expectFinishedReply(parts: HarnessV1StreamPart[]): void {
  expect(streamedText(parts)).toBe("Pi reply");
  expect(parts.map(({ type }) => type).filter(
    (type) => type.startsWith("text-") || type === "error" || type === "finish",
  )).toEqual(["text-start", "text-delta", "text-delta", "text-end", "finish"]);
  expect(parts.at(-1)).toMatchObject({ type: "finish", finishReason: { unified: "stop" } });
}

function emptyWorkspace(workDir: string): HarnessV1StartOptions["sandboxSession"] {
  const agents = join(workDir, "AGENTS.md");
  const skills = join(workDir, ".agents", "skills");
  const forbidden = async (): Promise<never> => { throw new Error("Sandbox operation is not allowed in this test"); };
  return {
    description: "Empty test workspace; executable tools disabled",
    async run({ command }) {
      // Use the upstream test boundary for path discovery; never run model-supplied shell.
      const target = command.match(/^target='([^']+)'/u)?.[1];
      const marker = command.match(/realpath_marker='([^']+)'/u)?.[1];
      if (!marker || (target !== workDir && target !== agents && target !== skills)) {
        return forbidden();
      }
      return { exitCode: 0, stdout: Buffer.from(target).toString("base64") + marker, stderr: "" };
    },
    async readTextFile({ path }) {
      expect(path).toBe(agents);
      return null;
    },
    async listDirectory({ path }) {
      expect(path).toBe(skills);
      return null;
    },
    spawn: forbidden,
    readFile: forbidden,
    readBinaryFile: forbidden,
    writeFile: forbidden,
    writeBinaryFile: forbidden,
    writeTextFile: forbidden,
    stat: forbidden,
    deleteFile: forbidden,
  };
}
