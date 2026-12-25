import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { type ReadableStream as WebReadableStream } from "node:stream/web";
import jwt from "@fastify/jwt";
import {
  DESKTOP_LOCAL_MODEL_PATH,
  desktopLocalModelGrantResultSchema,
  type ModelProviderProtocolMode,
  type PrivacyMaskingRuntime,
} from "@linksense/shared";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { registerMaintenanceGuard } from "../src/app.js";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { sha256 } from "../src/lib/crypto.js";
import { AppError } from "../src/lib/errors.js";
import { sendAppError } from "../src/lib/http.js";
import type { AuthenticatedUser } from "../src/modules/auth/types.js";
import { desktopLocalModelRoutes } from "../src/modules/model-proxy/local-routes.js";
import { reserveLocalModelSlot } from "../src/modules/model-proxy/request-slots.js";
import type { StoredSensitiveDataSettings } from "../src/modules/sensitive-data/settings.js";
import type { ModelProviderSettingsService } from "../src/modules/system/model-provider-settings.js";
import type { ModelUsageRecorder } from "../src/modules/usage/model-usage.js";
import { authenticationPlugin } from "../src/plugins/authentication.js";
import { createRedisFixture } from "./fixtures/redis.js";

const model = "desktop-model";
const upstreamKey = "synthetic-provider-key";
const baseUrl = "https://models.example.test/v1";
const input = { model, input: "Fixture prompt", stream: true };
const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15 };
const pricing = {
  input_price_per_million: "10",
  cached_input_price_per_million: "2",
  output_price_per_million: "20",
};
const masking: PrivacyMaskingRuntime = {
  revision: 1, secrets: true, personal: false, kinds: {}, words: [], words_any_case: true,
  words_whole: true, actions: {}, allow: [], placeholder_key: "0".repeat(64),
};
const completion = {
  id: "fixture-response", object: "response", status: "completed", usage, model,
  output: [{ type: "message", id: "fixture-message", role: "assistant",
    status: "completed", content: [{ type: "output_text", text: "Fixture result" }] }],
};
const completedEvent = { type: "response.completed", response: completion };

function sse(...events: Record<string, unknown>[]): Response {
  return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream", "set-cookie": `private=${upstreamKey}` },
  });
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

const applications: ReturnType<typeof Fastify>[] = [];
let redis: Awaited<ReturnType<typeof createRedisFixture>>;

beforeAll(async () => { redis = await createRedisFixture(); });
afterEach(async () => { await Promise.all(applications.splice(0).map(app => app.close())); });
afterAll(async () => { await redis?.close(); });

async function fixture(protocolMode: ModelProviderProtocolMode = "native_responses") {
  const owner: AuthenticatedUser = {
    id: randomUUID(), email: "desktop@example.test", name: "Desktop owner", avatarObjectKey: null,
    role: "user", status: "active", preferredLocale: "zh-CN", runningMessageAction: "queue",
    lastLoginAt: null, lastLoginMethod: null, passwordUpdatedAt: null,
    authValidAfter: new Date(0), createdAt: new Date(0), updatedAt: new Date(0),
  };
  const current = { revision: 1, protocolMode, enabled: true, maintenance: false };
  const sensitiveSettings: StoredSensitiveDataSettings = {
    enabled: false, revision: 0, inspection: "turn_start", local_model_ids: [], default_model_id: null,
    decision_endpoint: null, decision_model_id: null, detection_prompt: null, decisionApiKey: null, modelBindings: {},
  };
  const resolveDesktopLocalModelGrant = vi.fn<ModelProviderSettingsService["resolveDesktopLocalModelGrant"]>(
    async selected => {
      if (selected !== model || !current.enabled) throw new AppError("MODEL_SELECTION_INVALID");
      return { revision: current.revision, protocolMode: current.protocolMode };
    },
  );
  const resolveDesktopProxyProvider = vi.fn<ModelProviderSettingsService["resolveDesktopProxyProvider"]>(
    async selected => {
      if (selected.model !== model || selected.revision !== current.revision ||
          selected.protocolMode !== current.protocolMode || !current.enabled) {
        throw new AppError("MODEL_SELECTION_INVALID");
      }
      return { baseUrl, apiKey: upstreamKey, supportsImageInput: true, provider: "openai_compatible", pricing };
    },
  );
  const getCurrentUser = vi.fn(async () => ({ ...owner }));
  const runtimeForUser = vi.fn<(id: string) => Promise<PrivacyMaskingRuntime | undefined>>(async () => undefined);
  const assertCanStartTask = vi.fn<(id: string) => Promise<void>>(async () => undefined);
  const fetcher = vi.fn<typeof fetch>(async () => sse(completedEvent));
  const recordModelUsage = vi.fn<ModelUsageRecorder["recordModelUsage"]>(async () => ({ recorded: true }));
  const app = Fastify({ trustProxy: true });
  applications.push(app);
  await app.register(jwt, { secret: randomUUID(), sign: { expiresIn: "5m" } });
  await app.register(authenticationPlugin, {
    prisma: { user: { findUnique: vi.fn(async () => ({ ...owner })) } } as unknown as PrismaClient,
  });
  app.setErrorHandler((error, request, reply) => sendAppError(reply, request, error));
  registerMaintenanceGuard(app, { getMaintenanceStatus: async () => ({
    enabled: current.maintenance, active: current.maintenance, reason: null, start_at: null, end_at: null,
  }) });
  await app.register(desktopLocalModelRoutes, {
    prefix: DESKTOP_LOCAL_MODEL_PATH, auth: { getCurrentUser },
    settings: { resolveDesktopLocalModelGrant, resolveDesktopProxyProvider },
    creditLimits: { assertCanStartTask }, privacyMasking: { runtimeForUser },
    sensitiveData: { read: async () => ({ ...sensitiveSettings }) },
    usage: { recordModelUsage }, redis: redis.client, rateLimitSecret: randomUUID(),
    defaultLocale: "zh-CN", fetcher,
    setupDeadlineMs: 100, streamIdleDeadlineMs: 300,
  });
  const authorization = `Bearer ${app.jwt.sign({
    sub: owner.id, email: owner.email, role: owner.role, auth_valid_after: owner.authValidAfter.toISOString(),
  })}`;
  const grant = (auth = authorization, payload: object = { model }) => app.inject({
    method: "POST", url: `${DESKTOP_LOCAL_MODEL_PATH}/grant`, payload,
    headers: { authorization: auth },
  });
  const issue = async () => {
    const response = await grant();
    expect(response.statusCode).toBe(200);
    return desktopLocalModelGrantResultSchema.parse(response.json().data).token;
  };
  return {
    app, owner, current, sensitiveSettings, grant, issue, authorization, fetcher, recordModelUsage,
    resolveDesktopProxyProvider, resolveDesktopLocalModelGrant, getCurrentUser, runtimeForUser, assertCanStartTask,
    respond: (token: string, payload: object = input) => app.inject({
      method: "POST", url: `${DESKTOP_LOCAL_MODEL_PATH}/responses`, payload,
      headers: { authorization: `Bearer ${token}` },
    }),
  };
}

describe("standalone desktop model gateway", () => {
  it("keeps active local streams alive past setup time and terminates idle ones", async () => {
    const test = await fixture();
    const server = await test.app.listen({ host: "127.0.0.1", port: 0 });
    const request = async (stream: ReadableStream<Uint8Array>) => {
      test.fetcher.mockResolvedValueOnce(new Response(stream, {
        headers: { "content-type": "text/event-stream" },
      }));
      return fetch(`${server}${DESKTOP_LOCAL_MODEL_PATH}/responses`, {
        method: "POST", headers: { authorization: `Bearer ${await test.issue()}`, "content-type": "application/json" },
        body: JSON.stringify(input),
      });
    };
    const active = await request(new ReadableStream<Uint8Array>({
      async start(stream) {
        await delay(150);
        stream.enqueue(Buffer.from('data: {"type":"response.created"}\n\n'));
        await delay(150);
        stream.enqueue(Buffer.from(`data: ${JSON.stringify(completedEvent)}\n\n`));
        stream.close();
      },
    }));
    expect(active.status).toBe(200);
    expect(await active.text()).toContain("Fixture result");
    const pendingIdle = request(new ReadableStream<Uint8Array>({
      async start(stream) {
        await delay(150);
        stream.enqueue(Buffer.from('data: {"type":"response.created"}\n\n'));
      },
    }));
    const idle = await pendingIdle;
    expect(idle.status).toBe(200);
    await expect(idle.text()).rejects.toThrow();
  });

  it("requires a verified account to issue a grant and accepts only a grant for inference", async () => {
    const test = await fixture();
    expect((await test.grant("")).statusCode).toBe(401);
    expect((await test.respond(test.authorization.slice(7))).statusCode).toBe(401);
    expect((await test.grant(undefined, { model, base_url: baseUrl })).statusCode).toBe(400);
    expect(test.resolveDesktopLocalModelGrant).not.toHaveBeenCalled();
    expect(test.fetcher).not.toHaveBeenCalled();
  });

  it("stores only a scoped hash with a Redis TTL, and admits one of two parallel uses", async () => {
    const test = await fixture();
    const token = await test.issue();
    const key = `linksense:desktop-local-model-grant:${sha256(token)}`;
    expect(await redis.client.ttl(key)).toBeGreaterThan(0);
    expect(await redis.client.ttl(key)).toBeLessThanOrEqual(60);
    expect(await redis.client.get(`linksense:desktop-local-model-grant:${token}`)).toBeNull();
    expect(JSON.parse((await redis.client.get(key)) ?? "null")).toEqual({
      ownerId: test.owner.id, model, revision: 1, protocolMode: "native_responses",
      authValidAfter: test.owner.authValidAfter.toISOString(),
    });
    const results = await Promise.all([test.respond(token), test.respond(token)]);
    expect(results.map(result => result.statusCode).sort()).toEqual([200, 401]);
    expect(test.fetcher).toHaveBeenCalledOnce();
    expect(await redis.client.exists(key)).toBe(0);
  });

  it("rejects a grant expired by Redis and a grant presented for another model", async () => {
    const test = await fixture();
    const expired = await test.issue();
    await redis.client.pexpire(`linksense:desktop-local-model-grant:${sha256(expired)}`, 0);
    expect((await test.respond(expired)).statusCode).toBe(401);
    const token = await test.issue();
    expect((await test.respond(token, { ...input, model: "other-model" })).statusCode).toBe(403);
    expect((await test.respond(token)).statusCode).toBe(401);
    expect(test.fetcher).not.toHaveBeenCalled();
  });

  it.each(["disabled account", "rotated account epoch", "revised provider", "disabled model"] as const)(
    "checks %s again before forwarding",
    async change => {
      const test = await fixture();
      const token = await test.issue();
      if (change === "disabled account") test.owner.status = "disabled";
      if (change === "rotated account epoch") test.owner.authValidAfter = new Date(1000);
      if (change === "revised provider") test.current.revision++;
      if (change === "disabled model") test.current.enabled = false;
      const response = await test.respond(token);
      expect(response.json().error.code).toBe(change.endsWith("account") || change.endsWith("epoch")
        ? "AUTH_SESSION_EXPIRED" : "MODEL_SELECTION_INVALID");
      expect(test.fetcher).not.toHaveBeenCalled();
    },
  );

  it.each(["privacy masking", "organization protection", "quota", "maintenance"] as const)(
    "blocks %s at grant issuance and when the policy changes after issuance",
    async policy => {
      const test = await fixture();
      const token = await test.issue();
      if (policy === "privacy masking") test.runtimeForUser.mockResolvedValue(masking);
      if (policy === "organization protection") test.sensitiveSettings.enabled = true;
      if (policy === "quota") test.assertCanStartTask.mockRejectedValue(new AppError("CREDIT_LIMIT_EXCEEDED"));
      if (policy === "maintenance") test.current.maintenance = true;
      const code = {
        "privacy masking": "DESKTOP_PRIVACY_MASKING_UNAVAILABLE", "organization protection": "FORBIDDEN",
        quota: "CREDIT_LIMIT_EXCEEDED", maintenance: "SYSTEM_MAINTENANCE_ACTIVE",
      }[policy];
      expect((await test.grant()).json().error_code).toBe(code);
      expect((await test.respond(token)).json().error.code).toBe(code);
      expect(test.fetcher).not.toHaveBeenCalled();
    },
  );

  it("rejects excess concurrent inference for an owner without forwarding", async () => {
    const test = await fixture();
    const reservations = await Promise.all(Array.from({ length: 4 }, () => reserveLocalModelSlot(redis.client, test.owner.id)));
    try {
      expect((await test.respond(await test.issue())).statusCode).toBe(429);
      expect(test.fetcher).not.toHaveBeenCalled();
      await reservations[0]!.release();
      expect((await test.respond(await test.issue())).statusCode).toBe(200);
    } finally {
      await Promise.all(reservations.map(reservation => reservation.release()));
    }
  });

  it("releases a Redis slot acquired after the inference client disconnects", async () => {
    const test = await fixture();
    const closed = deferred();
    test.app.addHook("onRequest", (request, reply, done) => {
      if (request.url.endsWith("/responses")) reply.raw.once("close", closed.resolve);
      done();
    });
    const token = await test.issue();
    const server = await test.app.listen({ host: "127.0.0.1", port: 0 });
    const acquired = deferred();
    const unblock = deferred();
    const originalEval = redis.client.eval.bind(redis.client);
    const evaluate = vi.spyOn(redis.client, "eval").mockImplementationOnce(async (...args) => {
      const result = await originalEval(...args);
      acquired.resolve();
      await unblock.promise;
      return result;
    });
    const key = `linksense:desktop-local-model-slots:${test.owner.id}`;
    try {
      const client = new AbortController();
      const request = fetch(`${server}${DESKTOP_LOCAL_MODEL_PATH}/responses`, {
        method: "POST", signal: AbortSignal.any([client.signal, AbortSignal.timeout(2_000)]),
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      const aborted = expect(request).rejects.toMatchObject({ name: "AbortError" });
      await acquired.promise;
      expect(await redis.client.zcard(key)).toBe(1);
      client.abort();
      await Promise.all([aborted, closed.promise]);
      unblock.resolve();
      await vi.waitFor(async () => expect(await redis.client.zcard(key)).toBe(0));
      expect(test.fetcher).not.toHaveBeenCalled();
    } finally {
      unblock.resolve();
      evaluate.mockRestore();
      await redis.client.del(key);
    }
  });

  it("cancels an active provider stream on disconnect and does not charge without usage", async () => {
    const test = await fixture();
    let providerSignal: AbortSignal | null | undefined;
    test.fetcher.mockImplementationOnce(async (_url, init) => {
      providerSignal = init?.signal;
      return new Response(new ReadableStream<Uint8Array>({
        start(stream) {
          stream.enqueue(Buffer.from('data: {"type":"response.created"}\n\n'));
        },
      }), { headers: { "content-type": "text/event-stream" } });
    });
    const token = await test.issue();
    const server = await test.app.listen({ host: "127.0.0.1", port: 0 });
    const client = new AbortController();
    const response = await fetch(`${server}${DESKTOP_LOCAL_MODEL_PATH}/responses`, {
      method: "POST", signal: AbortSignal.any([client.signal, AbortSignal.timeout(2_000)]),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Missing provider fixture stream");
    try {
      expect((await reader.read()).done).toBe(false);
      client.abort();
      await vi.waitFor(async () => {
        expect(providerSignal?.aborted).toBe(true);
        expect(await redis.client.zcard(`linksense:desktop-local-model-slots:${test.owner.id}`)).toBe(0);
      });
      expect(test.fetcher).toHaveBeenCalledOnce();
      expect(test.recordModelUsage).not.toHaveBeenCalled();
    } finally {
      client.abort();
      reader.releaseLock();
    }
  });

  it("strips local metadata and keys, disables provider storage, and charges once without a conversation", async () => {
    const test = await fixture();
    test.fetcher.mockResolvedValueOnce(sse(completedEvent, completedEvent));
    const grant = await test.grant();
    expect(grant.headers["cache-control"]).toBe("no-store");
    expect(grant.body).not.toContain(upstreamKey);
    const token = desktopLocalModelGrantResultSchema.parse(grant.json().data).token;
    const response = await test.respond(token, {
      ...input, store: false, client_metadata: { "x-codex-thread-id": "private-thread-id" },
      prompt_cache_key: "private-cache-key", prompt_cache_options: { ttl: "30m" }, service_tier: "default",
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Fixture result");
    expect(response.headers["set-cookie"]).toBeUndefined();
    const request = test.fetcher.mock.calls[0]?.[1];
    expect(new Headers(request?.headers).get("authorization")).toBe(`Bearer ${upstreamKey}`);
    expect(JSON.parse(String(request?.body))).toEqual({ ...input, store: false });
    expect(test.recordModelUsage).toHaveBeenCalledExactlyOnceWith({
      requestId: expect.stringMatching(/^[a-f0-9-]{36}$/), ownerId: test.owner.id,
      workload: "assistant_response", modelKind: "generation", model, measurementMethod: "provider",
      pricing, tokenUsage: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5, reasoningOutputTokens: 0, totalTokens: 15 },
    });
    expect(test.assertCanStartTask.mock.calls).toEqual([[test.owner.id], [test.owner.id]]);
  });

  it.each([
    { store: true },
    { previous_response_id: "fixture-response" },
    { input: [{ type: "item_reference", id: "stored-item" }] },
    { input: [{ role: "user", content: "hello", user: "other-account" }] },
    { tools: [{ type: "web_search", external_web_access: false }] },
    { tools: [{ type: "mcp", server_url: "https://external.example.test" }] },
  ])("does not forward provider state or hosted tools", async field => {
    const test = await fixture();
    expect((await test.respond(await test.issue(), { ...input, ...field })).statusCode).toBeGreaterThanOrEqual(400);
    expect(test.fetcher).not.toHaveBeenCalled();
  });

  it.each(["native_responses", "responses_tool_compat", "chat_completions_bridge"] as const)(
    "forwards stateless Vercel harness messages and tool results through the %s provider",
    async protocol => {
      const test = await fixture(protocol);
      const chat = protocol === "chat_completions_bridge";
      test.fetcher.mockResolvedValueOnce(chat
        ? Response.json({
            model, choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Fixture result" } }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          })
        : Response.json(completion));
      const messages = [
        { role: "developer", content: "Use the workspace." },
        { role: "user", content: [{ type: "input_text", text: "Read the fixture." }] },
        { role: "assistant", content: "Reading the file." },
        { type: "function_call", call_id: "fixture-call", name: "readFile", arguments: '{"path":"fixture.txt"}' },
        { type: "function_call_output", call_id: "fixture-call", output: "fixture content" },
      ];
      const response = await test.respond(await test.issue(), {
        model, stream: true, store: false, prompt_cache_key: "private-session-key",
        input: messages,
        tools: [{ type: "function", name: "readFile", parameters: { type: "object" } }],
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.body).toContain("Fixture result");
      const body = JSON.parse(String(test.fetcher.mock.calls[0]?.[1]?.body));
      expect(body).not.toHaveProperty("prompt_cache_key");
      if (chat) {
        expect(body.messages).toEqual([
          { role: "system", content: "Use the workspace." },
          { role: "user", content: [{ type: "text", text: "Read the fixture." }] },
          { role: "assistant", content: "Reading the file.", tool_calls: [
            { type: "function", id: "fixture-call", function: { name: "readFile", arguments: '{"path":"fixture.txt"}' } },
          ] },
          { role: "tool", tool_call_id: "fixture-call", content: "fixture content" },
        ]);
      } else {
        expect(body).toMatchObject({ store: false, input: messages });
      }
      expect(test.recordModelUsage).toHaveBeenCalledOnce();
    },
  );

  it("preserves a successful Responses JSON body with error:null when Codex requested a stream", async () => {
    const test = await fixture();
    test.fetcher.mockResolvedValueOnce(Response.json({ ...completion, error: null }));
    const response = await test.respond(await test.issue());
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).toContain("event: response.output_item.done");
    expect(response.body).toContain("event: response.completed");
    expect(response.body).not.toContain("response.failed");
    expect(test.recordModelUsage).toHaveBeenCalledOnce();
  });

  it.each([
    ["missing", undefined],
    ["invalid", { input_tokens: "10", output_tokens: 5 }],
  ] as const)("records estimated usage when a non-stream provider response has %s usage", async (_label, providerUsage) => {
    const test = await fixture();
    const responseBody = { ...completion, usage: providerUsage };
    test.fetcher.mockResolvedValueOnce(Response.json(responseBody));

    const response = await test.respond(await test.issue(), { ...input, stream: false });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Fixture result");
    expect(test.recordModelUsage).toHaveBeenCalledWith(expect.objectContaining({
      measurementMethod: "estimated",
      tokenUsage: expect.objectContaining({
        inputTokens: expect.any(Number),
        outputTokens: expect.any(Number),
      }),
    }));
  });

  it("records estimated usage before completing a provider stream that omits usage", async () => {
    const test = await fixture();
    const response = { ...completion, usage: undefined };
    test.fetcher.mockResolvedValueOnce(sse({
      type: "response.completed",
      response,
    }));

    const result = await test.respond(await test.issue());

    expect(result.statusCode).toBe(200);
    expect(result.body).toContain("event: response.completed");
    expect(test.recordModelUsage).toHaveBeenCalledWith(expect.objectContaining({
      measurementMethod: "estimated",
    }));
  });

  it("estimates Chat Completions output independently of provider chunking metadata", async () => {
    const output = "Canonical output should have stable estimated usage.";
    const run = async (chunks: string[]) => {
      const test = await fixture("chat_completions_bridge");
      const frames = [
        ...chunks.map((content, index) => ({
          id: `chatcmpl-fixture-${index}`,
          object: "chat.completion.chunk",
          created: 1_800_000_000 + index,
          model,
          system_fingerprint: `metadata-${index}-${"x".repeat(80)}`,
          choices: [{ delta: { content }, finish_reason: null }],
        })),
        {
          id: "chatcmpl-fixture-terminal",
          object: "chat.completion.chunk",
          created: 1_800_000_999,
          model,
          system_fingerprint: "terminal-metadata",
          choices: [{ delta: {}, finish_reason: "stop" }],
        },
      ];
      test.fetcher.mockResolvedValueOnce(new Response([
        ...frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`),
        "data: [DONE]\n\n",
      ].join(""), { headers: { "content-type": "text/event-stream" } }));

      const response = await test.respond(await test.issue());
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain("event: response.completed");
      const recorded = test.recordModelUsage.mock.calls[0]?.[0];
      expect(recorded?.measurementMethod).toBe("estimated");
      return recorded?.tokenUsage.outputTokens;
    };

    const singleChunk = await run([output]);
    const manyChunks = await run(output.match(/.{1,3}/gu) ?? []);

    expect(singleChunk).toBeGreaterThan(0);
    expect(manyChunks).toBe(singleChunk);
  });

  it("estimates the same native Responses output for JSON and SSE transports", async () => {
    const response = { ...completion, usage: undefined };
    const json = await fixture();
    json.fetcher.mockResolvedValueOnce(Response.json(response));
    expect((await json.respond(await json.issue(), { ...input, stream: false })).statusCode).toBe(200);

    const streamed = await fixture();
    streamed.fetcher.mockResolvedValueOnce(sse({
      type: "response.completed",
      response,
    }));
    expect((await streamed.respond(await streamed.issue())).statusCode).toBe(200);

    const jsonUsage = json.recordModelUsage.mock.calls[0]?.[0];
    const streamedUsage = streamed.recordModelUsage.mock.calls[0]?.[0];
    expect(jsonUsage?.measurementMethod).toBe("estimated");
    expect(streamedUsage?.measurementMethod).toBe("estimated");
    expect(streamedUsage?.tokenUsage.outputTokens).toBe(jsonUsage?.tokenUsage.outputTokens);
  });

  it("prefers provider usage that follows a Chat Completions finish chunk", async () => {
    const test = await fixture("chat_completions_bridge");
    test.fetcher.mockResolvedValueOnce(new Response([
      `data: ${JSON.stringify({ choices: [{ delta: { content: "Fixture result" }, finish_reason: null }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`,
      "data: [DONE]\n\n",
    ].join(""), { headers: { "content-type": "text/event-stream" } }));

    const response = await test.respond(await test.issue());

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("event: response.completed");
    expect(test.recordModelUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      measurementMethod: "provider",
      tokenUsage: expect.objectContaining({
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15,
      }),
    }));
  });

  it("records an incomplete terminal from its canonical output without claiming completion", async () => {
    const test = await fixture();
    const incomplete = {
      ...completion,
      status: "incomplete",
      usage: undefined,
      incomplete_details: { reason: "max_output_tokens" },
      output: completion.output.map(item => ({ ...item, status: "incomplete" })),
    };
    test.fetcher.mockResolvedValueOnce(sse({
      type: "response.incomplete",
      response: incomplete,
    }));

    const response = await test.respond(await test.issue());

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("event: response.incomplete");
    expect(response.body).not.toContain("event: response.completed");
    expect(test.recordModelUsage).toHaveBeenCalledWith(expect.objectContaining({
      measurementMethod: "estimated",
      tokenUsage: expect.objectContaining({ outputTokens: expect.any(Number) }),
    }));
    expect(test.recordModelUsage.mock.calls[0]?.[0].tokenUsage.outputTokens).toBeGreaterThan(0);
  });

  it("does not record estimated usage or emit completion for an abruptly closed Chat Completions stream", async () => {
    const test = await fixture("chat_completions_bridge");
    test.fetcher.mockResolvedValueOnce(new Response(
      `data: ${JSON.stringify({
        choices: [{ delta: { content: "Partial output" }, finish_reason: null }],
      })}\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    ));
    const server = await test.app.listen({ host: "127.0.0.1", port: 0 });
    const response = await fetch(`${server}${DESKTOP_LOCAL_MODEL_PATH}/responses`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await test.issue()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
    });
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Missing local model response body");
    const decoder = new TextDecoder();
    let observed = "";
    let failed = false;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        observed += decoder.decode(part.value, { stream: true });
      }
    } catch {
      failed = true;
    }

    expect(response.status).toBe(200);
    expect(failed).toBe(true);
    expect(observed).not.toContain("response.completed");
    expect(test.recordModelUsage).not.toHaveBeenCalled();
  });

  it("fails a non-stream response when usage persistence fails", async () => {
    const test = await fixture();
    test.fetcher.mockResolvedValueOnce(Response.json(completion));
    test.recordModelUsage.mockRejectedValueOnce(new Error("database unavailable"));

    const response = await test.respond(await test.issue(), { ...input, stream: false });

    expect(response.statusCode).toBe(502);
    expect(response.json().error.code).toBe("MODEL_PROVIDER_CONNECTION_FAILED");
    expect(response.body).not.toContain("database unavailable");
  });

  it("terminates a stream before its completion event when usage persistence fails", async () => {
    const test = await fixture();
    test.fetcher.mockResolvedValueOnce(sse(
      { type: "response.created", response: { id: completion.id, status: "in_progress" } },
      completedEvent,
    ));
    test.recordModelUsage.mockRejectedValueOnce(new Error("database unavailable"));
    const server = await test.app.listen({ host: "127.0.0.1", port: 0 });
    const response = await fetch(`${server}${DESKTOP_LOCAL_MODEL_PATH}/responses`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await test.issue()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
    });

    expect(response.status).toBe(200);
    await expect(response.text()).rejects.toThrow();
    expect(test.recordModelUsage).toHaveBeenCalledOnce();
  });

  it.each(["chat_completions_bridge", "responses_tool_compat"] as const)(
    "translates streamed custom tool calls using the existing %s bridge",
    async protocol => {
      const test = await fixture(protocol);
      test.fetcher.mockImplementationOnce(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        const alias = protocol === "chat_completions_bridge" ? body.tools[0].function.name : body.tools[0].name;
        const args = JSON.stringify({ input: "fixture tool input" });
        if (protocol === "chat_completions_bridge") {
          return sse(
            { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_fixture", function: { name: alias, arguments: args } }] } }] },
            { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
            { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
          );
        }
        return sse({
          type: "response.output_item.done", output_index: 0,
          item: { type: "function_call", id: "fixture-item", call_id: "call_fixture", name: alias, arguments: args },
        }, completedEvent);
      });
      const response = await test.respond(await test.issue(), {
        ...input,
        tool_choice: "auto", parallel_tool_calls: false,
        tools: [{ type: "custom", name: "apply_patch", format: { type: "text" } }],
      });
      expect(response.statusCode).toBe(200);
      expect(test.fetcher.mock.calls[0]?.[0]?.toString()).toBe(`${baseUrl}/${protocol === "chat_completions_bridge" ? "chat/completions" : "responses"}`);
      expect(response.body).toContain('"type":"custom_tool_call"');
      expect(response.body).toContain('"name":"apply_patch"');
      expect(response.body).toContain('"input":"fixture tool input"');
      expect(response.body).toContain("event: response.completed");
      expect(test.recordModelUsage).toHaveBeenCalledOnce();
    },
  );

  it("tries one missing-endpoint fallback and preserves only safe error codes after streaming starts", async () => {
    const test = await fixture();
    test.fetcher.mockResolvedValueOnce(new Response(null, { status: 404 }));
    test.fetcher.mockResolvedValueOnce(sse({
      type: "response.failed", response: { error: { code: "context_length_exceeded", message: upstreamKey } },
    }));
    const response = await test.respond(await test.issue());
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("context_length_exceeded");
    expect(response.body).not.toContain("response.completed");
    expect(response.body).not.toContain(upstreamKey);
    expect(test.recordModelUsage).toHaveBeenCalledWith(expect.objectContaining({
      measurementMethod: "estimated",
      tokenUsage: expect.objectContaining({ outputTokens: 0 }),
    }));
    expect(test.fetcher.mock.calls.map(([url]) => url.toString())).toEqual([
      `${baseUrl}/responses`, "https://models.example.test/responses",
    ]);
  });

  it("redacts upstream JSON error details and does not retry throttled requests", async () => {
    const test = await fixture();
    test.fetcher.mockResolvedValueOnce(Response.json({
      error: { code: "rate_limit_exceeded", message: upstreamKey },
    }, { status: 429 }));
    const response = await test.respond(await test.issue());
    expect(response.statusCode).toBe(429);
    expect(response.json().error.code).toBe("rate_limit_exceeded");
    expect(response.body).not.toContain(upstreamKey);
    expect(test.fetcher).toHaveBeenCalledOnce();
  });

  it.runIf(Boolean(process.env.LINKSENSE_TEST_CODEX_PATH)).each([
    "native_responses", "responses_tool_compat", "chat_completions_bridge",
  ] as const)("runs a real Codex tool round trip through the %s gateway", async protocol => {
    const test = await fixture(protocol);
    let inference = 0;
    const terminal = { object: "response", model, status: "completed", usage };
    const callId = "fixture-call";
    const marker = "linksense-local-tool-output";
    const chat = protocol === "chat_completions_bridge";
    test.fetcher.mockImplementation(async (url, init) => {
      expect(url.toString()).toBe(`${baseUrl}/${chat ? "chat/completions" : "responses"}`);
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${upstreamKey}`);
      const request = z.record(z.string(), z.unknown()).parse(JSON.parse(String(init?.body)));
      expect(request).not.toHaveProperty("client_metadata");
      expect(request).not.toHaveProperty("prompt_cache_key");
      if (!chat) expect(request.store).toBe(false);
      expect(request.model).toBe(model);
      inference++;
      if (inference === 1) {
        const argumentsJson = JSON.stringify({ cmd: `printf '%s' '${marker}'` });
        expect(request.tools).toEqual(expect.arrayContaining([chat
          ? expect.objectContaining({ function: expect.objectContaining({ name: "exec_command" }) })
          : expect.objectContaining({ name: "exec_command" })]));
        return chat ? Response.json({
          model, choices: [{ finish_reason: "tool_calls", message: { role: "assistant", tool_calls: [{
            id: callId, type: "function", function: { name: "exec_command", arguments: argumentsJson },
          }] } }], usage,
        }) : Response.json({
          ...terminal, id: "fixture-first", output: [{
            type: "function_call", id: "fixture-item", call_id: callId, name: "exec_command", arguments: argumentsJson,
          }],
        });
      }
      expect(inference).toBe(2);
      const callOutput = chat
        ? { role: "tool", tool_call_id: callId, content: expect.stringContaining(marker) }
        : { type: "function_call_output", call_id: callId, output: expect.stringContaining(marker) };
      expect(chat ? request.messages : request.input).toEqual(expect.arrayContaining([expect.objectContaining(callOutput)]));
      return chat ? Response.json({
        model, choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Fixture result" } }], usage,
      }) : Response.json(completion);
    });
    const api = `${await test.app.listen({ host: "127.0.0.1", port: 0 })}${DESKTOP_LOCAL_MODEL_PATH}`;
    const relay = Fastify();
    applications.push(relay);
    const relayToken = randomUUID();
    relay.post("/responses", async (request, reply) => {
      expect(request.headers.authorization).toBe(`Bearer ${relayToken}`);
      const grant = await fetch(`${api}/grant`, {
        method: "POST", headers: { authorization: test.authorization, "content-type": "application/json" },
        body: JSON.stringify({ model }),
      });
      expect(grant.status).toBe(200);
      const { token } = desktopLocalModelGrantResultSchema.parse((await grant.json()).data);
      const result = await fetch(`${api}/responses`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(request.body),
      });
      const type = result.headers.get("content-type");
      expect(result.status, await (result.ok ? Promise.resolve("") : result.text())).toBe(200);
      if (!result.body || !type) throw new Error("Missing fixture response");
      return reply.type(type).send(Readable.fromWeb(result.body as WebReadableStream<Uint8Array>));
    });
    const base = await relay.listen({ host: "127.0.0.1", port: 0 });
    const notification = await runInstalledCodex(base, relayToken);
    expect(notification).toMatchObject({ status: "completed" });
    expect(inference).toBe(2);
    expect(test.recordModelUsage).toHaveBeenCalledTimes(2);
    const charges = test.recordModelUsage.mock.calls.map(([charge]) => charge);
    expect(charges[0]?.requestId).not.toBe(charges[1]?.requestId);
    for (const charge of charges) {
      expect(charge).toMatchObject({ ownerId: test.owner.id, model, workload: "assistant_response" });
      expect(charge).not.toHaveProperty("conversationId");
      expect(charge).not.toHaveProperty("turnId");
    }
    }, 25_000);
});

async function runInstalledCodex(base: string, relayToken: string): Promise<unknown> {
  const command = z.string().min(1).parse(process.env.LINKSENSE_TEST_CODEX_PATH);
  const temporary = await mkdtemp(join(tmpdir(), "ls-codex-wire-"));
  const home = join(temporary, "home");
  const workspace = join(temporary, "workspace");
  await Promise.all([mkdir(home), mkdir(workspace)]);
  const provider = "linksense";
  const envKey = "LINKSENSE_TEST_CODEX_RELAY";
  const args = [
    `model_provider="${provider}"`,
    `model_providers.${provider}.name="LinkSense fixture"`,
    `model_providers.${provider}.base_url=${JSON.stringify(base)}`,
    `model_providers.${provider}.env_key="${envKey}"`,
    `model_providers.${provider}.wire_api="responses"`,
    `model_providers.${provider}.supports_websockets=false`,
    `model_providers.${provider}.requires_openai_auth=false`,
    `web_search="disabled"`, "check_for_update_on_startup=false",
    "analytics.enabled=false", "feedback.enabled=false", "features.apps=false", "features.memories=false",
    "features.plugins=false", "features.hooks=false", "features.shell_snapshot=false",
    `shell_environment_policy.inherit="none"`,
  ];
  const child = spawn(command, ["app-server", "--listen", "stdio://", ...args.flatMap(arg => ["-c", arg])], {
    cwd: workspace,
    env: {
      PATH: `${dirname(command)}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      HOME: home, CODEX_HOME: home, [envKey]: relayToken,
      CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED: "1",
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const exit = once(child, "exit");
  const lines = createInterface({ input: child.stdout });
  const rpc = z.object({ id: z.number().optional(), error: z.unknown().optional(),
    result: z.unknown().optional(), method: z.string().optional(), params: z.unknown().optional() });
  const send = (frame: Record<string, unknown>) => child.stdin.write(`${JSON.stringify(frame)}\n`);
  const read = lines[Symbol.asyncIterator]();
  const deadline = setTimeout(() => child.kill("SIGKILL"), 15_000);
  try {
    send({ id: 1, method: "initialize", params: {
      clientInfo: { name: "linksense_local_model_test", version: "1.0.0" },
      capabilities: { experimentalApi: true },
    } });
    for (;;) {
      const frame = await read.next();
      if (frame.done) throw new Error("Installed Codex closed before completing the tool round trip");
      const message = rpc.parse(JSON.parse(frame.value));
      if (message.error) throw new Error(`Codex RPC ${message.id}: ${JSON.stringify(message.error)}`);
      if (message.id === 1 && message.result) {
        send({ method: "initialized", params: {} });
        send({ id: 2, method: "thread/start", params: {
          model, modelProvider: provider, cwd: workspace, runtimeWorkspaceRoots: [workspace],
          approvalPolicy: "never", sandbox: "workspace-write",
        } });
      }
      if (message.id === 2 && message.result) {
        const { thread } = z.object({ thread: z.object({ id: z.string() }) }).parse(message.result);
        send({ id: 3, method: "turn/start", params: {
          threadId: thread.id, model, effort: "medium",
          input: [{ type: "text", text: "Use the local fixture tool and report the result." }],
        } });
      }
      if (message.method === "turn/completed") {
        return z.object({ turn: z.unknown() }).parse(message.params).turn;
      }
    }
  } finally {
    clearTimeout(deadline);
    lines.close();
    child.kill("SIGTERM");
    await exit;
    await rm(temporary, { force: true, recursive: true });
  }
}
