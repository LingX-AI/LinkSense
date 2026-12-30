import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";

import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";

import type {
  TaskProtectionRuntime,
  RunnerMemoryUsageCapture,
  RunnerPrivacyMaskingCapture,
} from "@linksense/shared";
import {
  defaultProtectionPolicy,
  MAX_ADVANCED_PRIVACY_MASKING_HITS,
  MAX_ADVANCED_PRIVACY_MASKING_TEXT_LENGTH,
} from "@linksense/shared";

import { ModelGateway } from "../src/model-gateway/model-gateway.js";
import type { SensitiveDataRelay } from "../src/model-gateway/sensitive-data.js";
import { parseSseStream } from "../src/model-gateway/sse.js";

type JsonObject = Record<string, unknown>;

const closers: Array<() => Promise<void>> = [];
const secret = `sk-proj-${"q".repeat(32)}`;
const placeholderKey = "d".repeat(64);
const businessRuleId = "10000000-0000-4000-8000-000000000002";

const masking = {
  organization: defaultProtectionPolicy,
  policy_revision: 1,
  revision: 1,
  secrets: true,
  personal: false,
  kinds: {},
  words: [],
  words_any_case: true,
  words_whole: true,
  actions: {},
  allow: [],
  placeholder_key: placeholderKey,
} satisfies TaskProtectionRuntime;

const leaseMetering = {
  ownerId: "10000000-0000-4000-8000-000000000001",
  pricing: {
    input_price_per_million: "1",
    cached_input_price_per_million: "0.1",
    output_price_per_million: "8",
  },
} as const;

afterEach(async () => {
  await Promise.allSettled(closers.splice(0).map((close) => close()));
});

async function startGateway(
  options: {
    fetch?: typeof fetch;
    onMemoryUsage?: (capture: RunnerMemoryUsageCapture) => Promise<void>;
    onPrivacyMasking?: (
      capture: RunnerPrivacyMaskingCapture,
    ) => Promise<void>;
    sensitiveDataRelay?: SensitiveDataRelay;
  } = {},
): Promise<ModelGateway> {
  const gateway = new ModelGateway({
    logger: pino({ enabled: false }),
    sensitiveDataRelay: async () => ({ action: "forward" }),
    ...options,
  });
  await gateway.start();
  closers.push(() => gateway.close());
  return gateway;
}

async function startUpstream(
  handler: (
    request: IncomingMessage,
    response: ServerResponse,
  ) => Promise<void>,
): Promise<{ baseUrl: string }> {
  const server: Server = createServer((request, response) => {
    void handler(request, response).catch(() => {
      if (!response.headersSent) writeJson(response, 500, { error: "test" });
      else response.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("test upstream has no address");
  }
  closers.push(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  );
  return { baseUrl: `http://127.0.0.1:${address.port}` };
}

function requestGateway(
  gateway: ModelGateway,
  token: string,
  body: JsonObject,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${gateway.baseUrl}/responses`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

async function readJson(request: IncomingMessage): Promise<JsonObject> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!isObject(parsed)) throw new Error("request is not an object");
  return parsed;
}

function writeJson(
  response: ServerResponse,
  status: number,
  body: JsonObject,
): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(body));
}

function writeSse(
  response: ServerResponse,
  event: string,
  body: JsonObject,
): void {
  response.write(`event: ${event}\ndata: ${JSON.stringify(body)}\n\n`);
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readSse(
  response: Response,
): Promise<Array<{ event: string; data: JsonObject }>> {
  if (!response.body) throw new Error("response has no body");
  const events: Array<{ event: string; data: JsonObject }> = [];
  for await (const event of parseSseStream(response.body)) {
    const data: unknown = JSON.parse(event.data);
    if (!isObject(data)) throw new Error("event data is not an object");
    events.push({ event: event.event ?? "message", data });
  }
  return events;
}

function placeholderIn(value: unknown): string | null {
  const match = JSON.stringify(value).match(
    /\{\{[A-Z][A-Z0-9_]*_[0-9a-f]{16,32}\}\}/u,
  );
  return match?.[0] ?? null;
}

describe("ModelGateway privacy masking", () => {
  it("does not consult the relay, mask, or report a normal unprotected HTTP request", async () => {
    const relay = vi.fn<SensitiveDataRelay>().mockRejectedValue(new Error("disabled"));
    const report = vi.fn();
    const upstream = vi.fn<typeof fetch>(async () => Response.json({ status: "completed", output: [] }));
    const gateway = await startGateway({ fetch: upstream, sensitiveDataRelay: relay, onPrivacyMasking: report });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "ordinary", revision: 1, upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "fixture", protocolMode: "native_responses", model: "model-a",
    });
    const response = await requestGateway(gateway, lease.token, { model: "model-a", input: secret });
    expect(response.status).toBe(200);
    await response.text();
    expect(relay).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
    expect(String(upstream.mock.calls[0]?.[1]?.body)).toContain(secret);
  });

  it.each(["unknown", "rejected"] as const)("records %s delivery without exposing input or triggering retries", async outcome => {
    const upstream = vi.fn<typeof fetch>(async () => {
      if (outcome === "unknown") throw new Error("lost response");
      return Response.json({ error: "denied" }, { status: 403 });
    });
    const report = vi.fn();
    const gateway = await startGateway({ fetch: upstream, onPrivacyMasking: report });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "protected", revision: 1, upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "fixture", protocolMode: "native_responses", model: "model-a", privacyMasking: masking,
    });
    const response = await requestGateway(gateway, lease.token, { model: "model-a", input: secret });
    expect(response.ok).toBe(false);
    await response.text();
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(1));
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]?.[0].decision).toMatchObject({ action: "mask", outcome, revision: 1 });
    expect(JSON.stringify(report.mock.calls)).not.toContain(secret);
  });

  it("sends original text for classifier-only inspection, honors a denial and reports no personal rules", async () => {
    const upstream = vi.fn<typeof fetch>(async () => Response.json({ status: "completed", output: [] }));
    const relay = vi.fn<SensitiveDataRelay>(async () => ({ action: "forward" }));
    const report = vi.fn();
    const gateway = await startGateway({ fetch: upstream, sensitiveDataRelay: relay, onPrivacyMasking: report });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "protected", revision: 1, upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "fixture", protocolMode: "native_responses", model: "model-a",
      privacyMasking: { organization: { mode: "classifier" }, revision: 0, policy_revision: 9 },
    });
    const input = { model: "model-a", input: "Synthetic test document" };
    relay.mockResolvedValueOnce({ action: "blocked" });
    const denied = await requestGateway(gateway, lease.token, input);
    expect(denied.status).toBe(422);
    await denied.text();
    expect(upstream).not.toHaveBeenCalled();
    expect(relay.mock.calls[0]?.[1]).toMatchObject({
      kind: "inspect", local_only: false, policy_revision: 9, context: expect.stringContaining(input.input),
    });
    const allowed = await requestGateway(gateway, lease.token, input);
    expect(allowed.ok).toBe(true);
    await allowed.text();
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(upstream.mock.calls[0]?.[1]?.body))).toMatchObject({ input: input.input });
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(2));
    expect(report.mock.calls[0]?.[0].decision).toEqual({ action: "blocked", source: "model", outcome: "not_sent", revision: 9 });
    expect(report.mock.calls[1]?.[0].decision).toEqual({ action: "forward", source: "model", outcome: "accepted", revision: 9 });
    expect(JSON.stringify(report.mock.calls)).not.toContain(input.input);
  });

  it("sends unmasked local-only input exclusively to the approved task model, without a detection context", async () => {
    const upstream = vi.fn<typeof fetch>(async () => Response.json({ status: "completed", output: [] }));
    const relay = vi.fn<SensitiveDataRelay>(async () => ({
      action: "local", runtime: {
        model: "internal", baseUrl: "https://local.example.test/v1", apiKey: "fixture",
        reasoningEffort: "medium", protocolMode: "native_responses", revision: 4, pricing: leaseMetering.pricing,
      },
    }));
    const report = vi.fn();
    const gateway = await startGateway({ fetch: upstream, sensitiveDataRelay: relay, onPrivacyMasking: report });
    const lease = gateway.issueLease({
      ...leaseMetering, conversationId: "protected", revision: 1, upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "fixture", protocolMode: "native_responses", model: "model-a",
      privacyMasking: { organization: { mode: "local" }, revision: 0, policy_revision: 9 },
    });
    const input = { model: "model-a", input: secret };
    relay.mockResolvedValueOnce({ action: "forward" });
    const denied = await requestGateway(gateway, lease.token, input);
    expect(denied.status).toBe(422);
    await denied.text();
    expect(upstream).not.toHaveBeenCalled();
    const allowed = await requestGateway(gateway, lease.token, input);
    expect(allowed.ok).toBe(true);
    await allowed.text();
    expect(relay.mock.calls[1]?.[1]).toMatchObject({ local_only: true, context: null, policy_revision: 9 });
    expect(upstream).toHaveBeenCalledOnce();
    expect(String(upstream.mock.calls[0]?.[0])).toContain("local.example.test");
    expect(JSON.parse(String(upstream.mock.calls[0]?.[1]?.body))).toMatchObject({ model: "internal", input: secret });
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(2));
    expect(report.mock.calls[1]?.[0].decision).toEqual({ action: "local", source: "model", revision: 9, outcome: "accepted" });
    expect(JSON.stringify(report.mock.calls)).not.toContain(secret);
  });

  it("enforces organization terms before the classifier, never sends local context to it, and reports the final outcome", async () => {
    const upstream = vi.fn<typeof fetch>(async () => Response.json({ status: "completed", output: [] }));
    const relay = vi.fn<SensitiveDataRelay>(async () => ({
      action: "local", runtime: {
        model: "internal", baseUrl: "https://local.example.test/v1", apiKey: "fixture",
        reasoningEffort: "medium", protocolMode: "native_responses", revision: 4, pricing: leaseMetering.pricing,
      },
    }));
    const report = vi.fn();
    const gateway = await startGateway({ fetch: upstream, sensitiveDataRelay: relay, onPrivacyMasking: report });
    for (const action of ["block", "local"] as const) {
      const lease = gateway.issueLease({
        ...leaseMetering, conversationId: "protected", revision: 1, upstreamBaseUrl: "https://provider.example.test/v1",
        apiKey: "fixture", protocolMode: "native_responses", model: "model-a",
        privacyMasking: { ...masking, policy_revision: 9, allow: ["internal quote"], organization: {
          mode: "hybrid", words: ["internal quote"], word_action: action, credentials: "mask", outbound: "inspect",
        } },
      });
      const response = await requestGateway(gateway, lease.token, {
        model: "model-a", input: [{ type: "function_call_output", output: "internal quote" }],
      });
      expect(response.status).toBe(action === "block" ? 422 : 200);
      await response.text();
    }
    expect(relay).toHaveBeenCalledTimes(1);
    expect(relay.mock.calls[0]?.[1]).toMatchObject({ local_only: true, context: null, policy_revision: 9 });
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(String(upstream.mock.calls[0]?.[0])).toContain("local.example.test");
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(2));
    expect(report.mock.calls[0]?.[0].decision).toMatchObject({ action: "blocked", outcome: "not_sent" });
    expect(report.mock.calls[1]?.[0].decision).toMatchObject({ action: "local", revision: 9, outcome: "accepted" });
    expect(JSON.stringify(report.mock.calls)).not.toContain("internal quote");
  });

  it("masks a request before sensitive-data inspection and reuses the placeholder upstream", async () => {
    let inspected: JsonObject | null = null;
    const relay = vi.fn<SensitiveDataRelay>(async (_ownerId, input) => {
      if (input.kind === "inspect") {
        inspected = JSON.parse(input.context ?? "null") as JsonObject;
      }
      return { action: "forward" };
    });
    const fetchUpstream = vi.fn<typeof fetch>(async () =>
      Response.json({ id: "masked-routing", status: "completed", output: [] }));
    const gateway = await startGateway({
      fetch: fetchUpstream,
      sensitiveDataRelay: relay,
    });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "masked-sensitive-routing",
      revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: masking,
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: `my key is ${secret}`,
    });

    expect(response.status).toBe(200);
    expect(inspected).not.toBeNull();
    expect(JSON.stringify(inspected)).not.toContain(secret);
    const inspectedPlaceholder = placeholderIn(inspected);
    expect(inspectedPlaceholder).not.toBeNull();
    const forwarded = JSON.parse(
      String(fetchUpstream.mock.calls[0]?.[1]?.body),
    ) as JsonObject;
    expect(JSON.stringify(forwarded)).not.toContain(secret);
    expect(placeholderIn(forwarded)).toBe(inspectedPlaceholder);
  });

  it("blocks privacy policy violations before calling the sensitive-data relay", async () => {
    const relay = vi.fn<SensitiveDataRelay>(async () => ({ action: "forward" }));
    const fetchUpstream = vi.fn<typeof fetch>();
    const gateway = await startGateway({
      fetch: fetchUpstream,
      sensitiveDataRelay: relay,
    });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "blocked-sensitive-routing",
      revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: { ...masking, actions: { API_KEY: "block" } },
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: `my key is ${secret}`,
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      error: { code: "privacy_masking_blocked" },
    });
    expect(relay).not.toHaveBeenCalled();
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it.each([
    { provider: "OpenAI", credential: secret },
    { provider: "Cloudflare", credential: `cfut_${"Ab7Ux3Zm6F".repeat(4)}deadbeef` },
  ])("masks and restores a $provider credential with native Responses", async ({ credential }) => {
    const received: { body: JsonObject | null } = { body: null };
    const upstream = await startUpstream(async (request, response) => {
      received.body = await readJson(request);
      const placeholder = placeholderIn(received.body);
      writeJson(response, 200, {
        id: "resp-masked",
        object: "response",
        status: "completed",
        output: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: `The key is ${placeholder}` }],
          },
        ],
      });
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "native-masking",
      revision: 1,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: masking,
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: `my key is ${credential}`,
      tools: [
        {
          type: "function",
          name: "lookup",
          description: `find ${credential}`,
          parameters: { type: "object", properties: { q: { type: "string" } } },
        },
      ],
      prompt_cache_key: "cache-key",
      metadata: { label: credential },
    });

    expect(response.status).toBe(200);
    const payload = (await response.json()) as JsonObject;
    const upstreamBody = received.body;
    if (!upstreamBody) throw new Error("upstream body missing");
    expect(JSON.stringify(upstreamBody)).not.toContain(credential);
    expect(JSON.stringify(upstreamBody)).toContain("{{API_KEY_");
    expect(JSON.stringify(payload)).toContain(credential);
    expect(upstreamBody).toMatchObject({
      model: "model-a",
      prompt_cache_key: "cache-key",
      tools: [
        {
          type: "function",
          name: "lookup",
          parameters: { type: "object" },
        },
      ],
    });
    const tools = upstreamBody?.tools as Array<JsonObject>;
    expect(String(tools[0]?.description)).not.toContain(credential);
    expect(JSON.stringify(upstreamBody?.metadata)).not.toContain(credential);
  });

  it.each([
    "native_responses",
    "responses_tool_compat",
    "chat_completions_bridge",
  ] as const)("remasks restored assistant history before sending it through %s", async (protocolMode) => {
    const password = "FixturePassword-17!";
    const cardNumber = "4111111111111111";
    const userMessage = (text: string) => ({
      type: "message",
      role: "user",
      content: [{ type: "input_text", text }],
    });
    const original = userMessage(`password=${password}\nbank card number: ${cardNumber}`);
    const fetchUpstream = vi.fn<typeof fetch>(async (_url, init) => {
      const outbound = String(init?.body);
      const passwordTag = outbound.match(/\{\{SECRET_[0-9a-f]{16}\}\}/u)?.[0];
      const cardTag = outbound.match(/\{\{BANK_CARD_[0-9a-f]{16}\}\}/u)?.[0];
      const text = passwordTag && cardTag ? `Echo: ${passwordTag} / ${cardTag}` : "ok";
      if (protocolMode === "chat_completions_bridge") {
        return Response.json({
          id: "chat-history", choices: [{ message: { role: "assistant", content: text } }],
        });
      }
      return Response.json({
        id: "resp-history", object: "response", status: "completed",
        output: [{
          type: "message", role: "assistant", content: [{ type: "output_text", text }],
        }],
      });
    });
    const gateway = await startGateway({ fetch: fetchUpstream });
    const issueLease = () => gateway.issueLease({
      ...leaseMetering,
      conversationId: "restored-assistant-history",
      revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "provider-key",
      protocolMode,
      model: "model-a",
      privacyMasking: { ...masking, personal_rules: { BANK_CARD: "mask" } },
    });
    const lease = issueLease();

    const first = await requestGateway(gateway, lease.token, { model: "model-a", input: [original] });
    expect(first.status).toBe(200);
    const payload: unknown = await first.json();
    const restoredReply = {
      output: [{ role: "assistant", content: [{ text: `Echo: ${password} / ${cardNumber}` }] }],
    };
    expect(payload).toMatchObject(restoredReply);
    if (!isObject(payload) || !Array.isArray(payload.output)) {
      throw new Error("missing assistant output");
    }
    const firstOutbound = String(fetchUpstream.mock.calls[0]?.[1]?.body);
    expect(firstOutbound).not.toContain(password);
    expect(firstOutbound).not.toContain(cardNumber);

    const second = await requestGateway(gateway, lease.token, {
      model: "model-a", input: [...payload.output, userMessage("Continue.")],
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject(restoredReply);
    expect(fetchUpstream).toHaveBeenCalledTimes(2);

    lease.release();
    const resumed = issueLease();
    const replay = await requestGateway(gateway, resumed.token, {
      model: "model-a", input: [...payload.output, original],
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject(restoredReply);
    expect(fetchUpstream).toHaveBeenCalledTimes(3);

    for (const [, request] of fetchUpstream.mock.calls.slice(1)) {
      const outbound = String(request?.body);
      expect(outbound.includes(password)).toBe(false);
      expect(outbound.includes(cardNumber)).toBe(false);
      expect(outbound).toMatch(/Echo: \{\{SECRET_[0-9a-f]{16}\}\} \/ \{\{BANK_CARD_[0-9a-f]{16}\}\}/u);
    }
  });

  it("remasks a constituent secret echoed after an overlapping custom rule", async () => {
    const password = "Acme-123!";
    const fetchUpstream = vi.fn<typeof fetch>(async () => Response.json({
      id: "resp-overlap-history", object: "response", status: "completed",
      output: [{
        type: "message", role: "assistant",
        content: [{ type: "output_text", text: `Saved ${password}` }],
      }],
    }));
    const gateway = await startGateway({ fetch: fetchUpstream });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "overlapping-secret-history",
      revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: {
        ...masking,
        custom_rules: [{
          id: businessRuleId, name: "Assignment", type: "regex",
          pattern: "password=[A-Za-z-]+[0-9]+!", action: "mask",
        }],
      },
    });

    const first = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: [{
        type: "message", role: "user",
        content: [{ type: "input_text", text: `password=${password}` }],
      }],
    });
    expect(first.status).toBe(200);
    const payload: unknown = await first.json();
    if (!isObject(payload) || !Array.isArray(payload.output)) {
      throw new Error("missing assistant output");
    }
    const second = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: [...payload.output, { role: "user", content: "Use it again" }],
    });
    expect(second.status).toBe(200);

    const firstOutbound = String(fetchUpstream.mock.calls[0]?.[1]?.body);
    expect(firstOutbound).not.toContain(password);
    const outbound = String(fetchUpstream.mock.calls[1]?.[1]?.body);
    expect(outbound).not.toContain(password);
    expect(outbound).toMatch(/Saved \{\{SECRET_[0-9a-f]{16}\}\}/u);
  });

  it("blocks sending assistant history when matching previously masked secrets exceeds the budget", async () => {
    const password = "FixturePassword-17!";
    const fetchUpstream = vi.fn<typeof fetch>();
    const gateway = await startGateway({ fetch: fetchUpstream });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "history-masking-budget",
      revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: masking,
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: [
        { role: "assistant", content: `${password}\n`.repeat(MAX_ADVANCED_PRIVACY_MASKING_HITS + 1) },
        { role: "user", content: `password=${password}` },
      ],
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "privacy_masking_unavailable" } });
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it("tells the model placeholders are put back before anything runs", async () => {
    const received: { body: JsonObject | null } = { body: null };
    const upstream = await startUpstream(async (request, response) => {
      received.body = await readJson(request);
      writeJson(response, 200, {
        id: "resp-noted",
        object: "response",
        status: "completed",
        output: [],
      });
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "noted-masking",
      revision: 1,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: masking,
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: `write ${secret} to the file` }],
        },
      ],
    });
    expect(response.status).toBe(200);
    await response.text();

    const input = received.body?.input as Array<JsonObject>;
    expect(input).toHaveLength(2);
    expect(input[0]?.role).toBe("user");
    expect(input[1]).toMatchObject({ type: "message", role: "developer" });
    expect(JSON.stringify(input[1])).toContain("placeholders for real values");
    expect(JSON.stringify(received.body)).not.toContain(secret);
  });

  it("tells a chat-completions model the same way", async () => {
    const received: { body: JsonObject | null } = { body: null };
    const upstream = await startUpstream(async (request, response) => {
      received.body = await readJson(request);
      writeJson(response, 200, {
        id: "completion-noted",
        choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      });
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "noted-chat",
      revision: 1,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "provider-key",
      protocolMode: "chat_completions_bridge",
      model: "model-a",
      privacyMasking: masking,
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: `write ${secret} to the file` }],
        },
      ],
      stream: false,
    });
    expect(response.status).toBe(200);
    await response.text();

    const messages = received.body?.messages as Array<JsonObject>;
    expect(messages).toHaveLength(1);
    expect(JSON.stringify(messages[0]?.content)).toContain(
      "placeholders for real values",
    );
    expect(JSON.stringify(messages[0]?.content)).not.toContain(secret);
  });

  it("reports one counts-only capture per masked request", async () => {
    const upstream = await startUpstream(async (_request, response) => {
      writeJson(response, 200, {
        id: "resp-activity",
        object: "response",
        status: "completed",
        output: [],
      });
    });
    const reports: RunnerPrivacyMaskingCapture[] = [];
    const gateway = await startGateway({
      onPrivacyMasking: async (capture) => {
        reports.push(capture);
      },
    });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "activity-masking",
      revision: 1,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: masking,
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: `my key is ${secret}`,
    });
    expect(response.status).toBe(200);
    await response.text();

    await vi.waitFor(() => expect(reports).toHaveLength(1));
    expect(reports[0]).toMatchObject({
      owner_id: leaseMetering.ownerId,
      conversation_id: "activity-masking",
      model: "model-a",
      kinds: { API_KEY: 1 },
      masked_count: 1,
      hints: [{ kind: "API_KEY", length: secret.length, location: "prompt", count: 1 }],
    });
  });

  it("reports an approved clean request without any raw content", async () => {
    const upstream = await startUpstream(async (_request, response) => {
      writeJson(response, 200, {
        id: "resp-clean",
        object: "response",
        status: "completed",
        output: [],
      });
    });
    const reports: RunnerPrivacyMaskingCapture[] = [];
    const gateway = await startGateway({
      onPrivacyMasking: async (capture) => {
        reports.push(capture);
      },
    });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "clean-masking",
      revision: 1,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: masking,
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: "a request with nothing sensitive",
    });
    expect(response.status).toBe(200);
    await response.text();
    await vi.waitFor(() => expect(reports).toHaveLength(1));
    expect(reports[0]).toMatchObject({
      masked_count: 0, hints: [], kinds: {},
      decision: { action: "forward", outcome: "accepted", source: "model", revision: 1 },
    });
    expect(JSON.stringify(reports)).not.toContain("nothing sensitive");
  });

  it("restores a previously emitted API key tag in tool arguments after rediscovering an overlap", async () => {
    const previousResponseId = "resp-before-overlap-upgrade";
    // The tag emitted for this fixture by the pre-merge overlap resolver.
    const previousTag = "{{API_KEY_bbc9924c673bdba9}}";
    const received: { request: JsonObject | null } = { request: null };
    const upstream = await startUpstream(async (request, response) => {
      received.request = await readJson(request);
      writeJson(response, 200, {
        id: "resp-after-overlap-upgrade",
        status: "completed",
        output: [{ type: "function_call", arguments: JSON.stringify({ value: previousTag }) }],
      });
    });

    const gateway = await startGateway({
      sensitiveDataRelay: async () => ({
        action: "local", runtime: {
          model: "model-a", baseUrl: upstream.baseUrl + "/v1", apiKey: "provider-key",
          reasoningEffort: "medium", protocolMode: "native_responses", revision: 1, pricing: leaseMetering.pricing,
        },
      }),
    });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "resume-after-overlap-upgrade",
      revision: 1,
      upstreamBaseUrl: upstream.baseUrl + "/v1",
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: {
        ...masking,
        words: [secret.slice(-8) + " test"],
        words_whole: false,
      },
    });
    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: "Read " + secret + " test note",
      previous_response_id: previousResponseId,
    });

    expect(received.request).toMatchObject({
      previous_response_id: previousResponseId,
      input: expect.stringMatching(/^Read \{\{API_KEY_[a-f0-9]{16}\}\} note$/u),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      output: [{ type: "function_call", arguments: JSON.stringify({ value: secret }) }],
    });
  });

  it.each([
    { transport: "whole JSON", tool: "function_call", stream: false },
    { transport: "SSE function call", tool: "function_call", stream: true },
    { transport: "SSE MCP call", tool: "mcp_call", stream: true },
  ])("restores rewritten tool arguments in $transport", async ({ tool, stream }) => {
    const value = 'fixture"with\\slashes\nand a newline';
    const unknown = "{{ term_0123456789ABCDEF }}";
    const expectedArguments = JSON.stringify({
      changedCase: value,
      addedSpaces: value,
      both: value,
      unknown,
    });
    const deltaEvent = `response.${tool}_arguments.delta`;
    const upstream = await startUpstream(async (request, response) => {
      const placeholder = placeholderIn(await readJson(request));
      if (placeholder === null) throw new Error("expected a masked value");
      const separator = placeholder.lastIndexOf("_");
      const changedCase =
        placeholder.slice(0, separator).toLowerCase() +
        placeholder.slice(separator).toUpperCase();
      const args = JSON.stringify({
        changedCase,
        addedSpaces: `{{  ${placeholder.slice(2, -2)}   }}`,
        both: `{{ ${changedCase.slice(2, -2)} }}`,
        unknown,
      });
      const payload = {
        id: "rewritten-arguments",
        status: "completed",
        output: [{ id: "item-1", type: tool, name: "run", arguments: args }],
      };

      if (!stream) {
        writeJson(response, 200, payload);
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const delta of args) {
        writeSse(response, deltaEvent, {
          type: deltaEvent,
          output_index: 0,
          item_id: "item-1",
          delta,
        });
      }
      writeSse(response, "response.completed", {
        type: "response.completed",
        response: payload,
      });
      response.end();
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "restore-rewritten-arguments",
      revision: 1,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: { ...masking, words: [value] },
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: value,
      stream,
    });

    expect(response.status).toBe(200);
    const expected = { output: [{ type: tool, arguments: expectedArguments }] };
    if (!stream) {
      expect(await response.json()).toMatchObject(expected);
      return;
    }
    const events = await readSse(response);
    const restoredArguments = events
      .filter((entry) => entry.event === deltaEvent)
      .map(({ data }) => data.delta)
      .join("");
    expect(restoredArguments).toBe(expectedArguments);
    expect(events.at(-1)).toMatchObject({
      event: "response.completed",
      data: { response: expected },
    });
  });

  it("delivers interleaved tool deltas in order when a literal prefix fills the restore queue", async () => {
    const value = "Nightjar";
    const deltaEvent = "response.function_call_arguments.delta";
    const otherArguments = JSON.stringify({ output: "fixture ".repeat(40) });
    const upstream = await startUpstream(async (request, response) => {
      const placeholder = placeholderIn(await readJson(request));
      if (placeholder === null) throw new Error("expected a masked value");

      response.writeHead(200, { "content-type": "text/event-stream" });
      let index = 0;
      const writeDelta = (item: string, delta: string) => {
        index++;
        writeSse(response, deltaEvent, {
          type: deltaEvent,
          item_id: item,
          sequence_number: index,
          delta,
        });
      };
      writeDelta("template", '{"template":"{{ ');
      for (const delta of otherArguments) writeDelta("other", delta);
      writeDelta("template", 'name }}"}');

      const start = placeholder.slice(0, 6);
      writeDelta("restored", '{"value":"' + start);
      writeDelta("restored", placeholder.slice(start.length) + '"}');
      writeSse(response, "response.completed", {
        type: "response.completed",
        response: { id: "completed", status: "completed", output: [] },
      });
      response.end();
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "interleaved-tool-template",
      revision: 1,
      upstreamBaseUrl: upstream.baseUrl + "/v1",
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: { ...masking, words: [value] },
    });
    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: value,
      stream: true,
    });

    const events = await readSse(response);
    expect(events.at(-1)?.event).toBe("response.completed");
    const deltas = events.filter(({ event }) => event === deltaEvent);
    expect(deltas.map(({ data }) => data.sequence_number)).toEqual(
      Array.from({ length: otherArguments.length + 4 }, (_, index) => index + 1),
    );
    const argumentsFor = (itemId: string) => deltas
      .filter(({ data }) => data.item_id === itemId)
      .map(({ data }) => data.delta)
      .join("");
    expect(argumentsFor("template")).toBe('{"template":"{{ name }}"}');
    expect(argumentsFor("other")).toBe(otherArguments);
    expect(argumentsFor("restored")).toBe(JSON.stringify({ value }));
  });

  it("restores a placeholder split between two native stream deltas", async () => {
    let placeholder = "";
    const upstream = await startUpstream(async (request, response) => {
      const body = await readJson(request);
      placeholder = placeholderIn(body) ?? "";
      const split = Math.max(6, Math.floor(placeholder.length / 2));
      response.writeHead(200, { "content-type": "text/event-stream" });
      writeSse(response, "response.created", {
        type: "response.created",
        response: { id: "resp-split", status: "in_progress" },
      });
      writeSse(response, "response.output_text.delta", {
        type: "response.output_text.delta",
        output_index: 0,
        content_index: 0,
        item_id: "item-1",
        delta: placeholder.slice(0, split),
      });
      writeSse(response, "response.output_text.delta", {
        type: "response.output_text.delta",
        output_index: 0,
        content_index: 0,
        item_id: "item-1",
        delta: placeholder.slice(split),
      });
      writeSse(response, "response.completed", {
        type: "response.completed",
        response: { id: "resp-split", status: "completed", output: [] },
      });
      response.end();
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "stream-masking",
      revision: 1,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: masking,
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: `my key is ${secret}`,
      stream: true,
    });
    const events = await readSse(response);
    const text = events
      .filter((event) => event.event === "response.output_text.delta")
      .map((event) => String(event.data.delta))
      .join("");
    expect(placeholder).not.toBe("");
    expect(text).toBe(secret);
  });

  it("masks the chat-completions bridge and restores its reply", async () => {
    let upstreamBody: JsonObject | null = null;
    const upstream = await startUpstream(async (request, response) => {
      upstreamBody = await readJson(request);
      const placeholder = placeholderIn(upstreamBody);
      writeJson(response, 200, {
        id: "completion-1",
        choices: [
          {
            message: { role: "assistant", content: `found ${placeholder}` },
            finish_reason: "stop",
          },
        ],
      });
    });
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "chat-masking",
      revision: 1,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "provider-key",
      protocolMode: "chat_completions_bridge",
      model: "model-a",
      privacyMasking: masking,
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: `my key is ${secret}` }],
        },
      ],
      stream: false,
    });
    expect(response.status).toBe(200);
    expect(JSON.stringify(await response.json())).toContain(secret);
    expect(JSON.stringify(upstreamBody)).not.toContain(secret);
    expect(JSON.stringify(upstreamBody)).toContain("{{API_KEY_");
  });

  it.each([true, false])(
    "keeps exact personal exceptions without exempting credentials with words_any_case=%s",
    async (wordsAnyCase) => {
      const fetchUpstream = vi.fn<typeof fetch>(async () =>
        Response.json({
          id: "resp-allowlist-masking",
          object: "response",
          status: "completed",
          output: [],
        }),
      );
      const gateway = await startGateway({ fetch: fetchUpstream });
      const lease = gateway.issueLease({
        ...leaseMetering,
        conversationId: "allowlist-masking",
        revision: 1,
        upstreamBaseUrl: "https://provider.example.test/v1",
        apiKey: "provider-key",
        protocolMode: "native_responses",
        model: "model-a",
        privacyMasking: {
          ...masking,
          allow: ["DemoValue-123!", "ProjectDemo"],
          words: ["ProjectDemo", "PROJECTDEMO"],
          words_any_case: wordsAnyCase,
        },
      });
      const input = [
        "project=ProjectDemo",
        "project=PROJECTDEMO",
        "password=DemoValue-123!",
        "password=demovalue-123!",
        "password=DEMOVALUE-123!",
        "password=DemoValue-123!Extra",
      ].join("\n");

      const response = await requestGateway(gateway, lease.token, { model: "model-a", input });
      expect(response.status).toBe(200);
      expect(fetchUpstream).toHaveBeenCalledOnce();
      const outbound = String(fetchUpstream.mock.calls[0]?.[1]?.body);
      expect(outbound).toContain("project=ProjectDemo");
      expect(outbound).not.toContain("project=PROJECTDEMO");
      expect(outbound).not.toContain("password=DemoValue-123!");
      expect(outbound).not.toContain("demovalue-123!");
      expect(outbound).not.toContain("DEMOVALUE-123!");
      expect(outbound).not.toContain("DemoValue-123!Extra");
      expect(outbound.match(/password=\{\{SECRET_[a-f0-9]{16}\}\}/gu)).toHaveLength(4);
    },
  );

  it("blocks a request with a kind set to block without calling upstream", async () => {
    const fetchUpstream = vi.fn<typeof fetch>();
    const gateway = new ModelGateway({
      logger: pino({ enabled: false }),
      fetch: fetchUpstream,
    });
    await gateway.start();
    closers.push(() => gateway.close());
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "block-masking",
      revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: { ...masking, actions: { API_KEY: "block" } },
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: `my key is ${secret}`,
    });
    expect(response.status).toBe(422);
    expect(await response.text()).not.toContain(secret);
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it("masks an email and custom ID in an actual provider request and restores both in the reply", async () => {
    const original = "Contact demo@example.test about CUS-123456 (order 991234).";
    const userInput = {
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: original }],
    };
    const fetchUpstream = vi.fn<typeof fetch>(async (_url, init) => {
      const body: unknown = JSON.parse(String(init?.body));
      const messages: unknown[] = isObject(body) && Array.isArray(body.input) ? body.input : [];
      const user = messages.find((message) => isObject(message) && message.role === "user");
      const part: unknown = isObject(user) && Array.isArray(user.content) ? user.content[0] : undefined;
      if (!isObject(part) || typeof part.text !== "string") throw new Error("Missing provider input");
      return Response.json({
        id: "resp-advanced-masking", object: "response", status: "completed",
        output: [{
          type: "message", role: "assistant", content: [{ type: "output_text", text: part.text }],
        }],
      });
    });
    const gateway = await startGateway({ fetch: fetchUpstream });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "advanced-masking",
      revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: {
        ...masking,
        personal_rules: { EMAIL: "mask" },
        custom_rules: [{
          id: businessRuleId, name: "Customer ID", type: "prefix_digits",
          prefix: "CUS-", digits: 6, action: "mask",
        }],
      },
    });
    const response = await requestGateway(gateway, lease.token, { model: "model-a", input: [userInput] });
    expect(response.status).toBe(200);
    expect(fetchUpstream).toHaveBeenCalledOnce();
    const outbound = String(fetchUpstream.mock.calls[0]?.[1]?.body);
    expect(outbound).not.toContain("demo@example.test");
    expect(outbound).not.toContain("CUS-123456");
    expect(outbound).not.toContain("Customer ID");
    expect(outbound).toContain("{{EMAIL_");
    expect(outbound).toContain("{{TERM_");
    expect(outbound).toContain("order 991234");
    expect(await response.json()).toMatchObject({
      output: [{ content: [{ text: original }] }],
    });
  });

  it.each([
    { input: "CUS-123456@example.test", status: 422, code: "privacy_masking_blocked" },
    { input: "x".repeat(MAX_ADVANCED_PRIVACY_MASKING_TEXT_LENGTH + 1), status: 503, code: "privacy_masking_unavailable" },
  ])("does not call upstream when an advanced policy stops a request ($code)", async ({ input, status, code }) => {
    const fetchUpstream = vi.fn<typeof fetch>();
    const gateway = await startGateway({ fetch: fetchUpstream });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "advanced-block-masking",
      revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: {
        ...masking,
        personal_rules: { EMAIL: "mask" },
        custom_rules: [{
          id: businessRuleId, name: "Customer ID", type: "regex",
          pattern: "CUS-[0-9]{6}", action: "block",
        }],
      },
    });
    const response = await requestGateway(gateway, lease.token, { model: "model-a", input });
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: { code } });
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it.each([
    { arguments: '{"quantity":123456}', word: "123456" },
    { arguments: '{"status":true}', word: "true" },
    { arguments: '{"Nightjar":"ordinary value"}', word: "Nightjar" },
  ])("blocks a private JSON argument that cannot be masked without changing its structure", async (fixture) => {
    const fetchUpstream = vi.fn<typeof fetch>();
    const gateway = await startGateway({ fetch: fetchUpstream });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "blocked-argument-masking",
      revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: { ...masking, words: [fixture.word] },
    });

    const response = await requestGateway(gateway, lease.token, {
      model: "model-a",
      input: [{ type: "function_call", name: "lookup", call_id: "call_1", arguments: fixture.arguments }],
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: "privacy_masking_blocked" } });
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it("restores memory extraction usage before recording it", async () => {
    let placeholder = "";
    const upstream = await startUpstream(async (request, response) => {
      placeholder = placeholderIn(await readJson(request)) ?? "";
      writeJson(response, 200, {
        id: "resp-memory-masked",
        object: "response",
        status: "completed",
        output: [],
        usage: {
          input_tokens: 21,
          output_tokens: 7,
          total_tokens: 28,
        },
      });
    });
    const captures: RunnerMemoryUsageCapture[] = [];
    const gateway = await startGateway({
      onMemoryUsage: async (capture) => {
        captures.push(capture);
      },
    });
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "memory-masking",
      revision: 1,
      upstreamBaseUrl: `${upstream.baseUrl}/v1`,
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: masking,
    });
    const response = await requestGateway(
      gateway,
      lease.token,
      {
        model: "model-a",
        input: `my key is ${secret}`,
        stream: false,
      },
      {
        "x-codex-turn-metadata": JSON.stringify({
          request_kind: "memory",
        }),
      },
    );
    expect(response.status).toBe(200);
    expect(placeholder).not.toBe("");
    await vi.waitFor(() => expect(captures).toHaveLength(1));
    expect(captures[0]).toMatchObject({
      operation: "extract",
      measurement_method: "provider",
      token_usage: { total_tokens: 28, input_tokens: 21, output_tokens: 7 },
    });
    expect(JSON.stringify(captures)).not.toContain(secret);
  });

  it("rejects a Responses WebSocket while masking is enabled", async () => {
    const gateway = await startGateway();
    const lease = gateway.issueLease({
      ...leaseMetering,
      conversationId: "ws-masking",
      revision: 1,
      upstreamBaseUrl: "https://provider.example.test/v1",
      apiKey: "provider-key",
      protocolMode: "native_responses",
      model: "model-a",
      privacyMasking: masking,
    });
    const socket = new WebSocket(
      `${gateway.baseUrl.replace(/^http/u, "ws")}/responses`,
      { headers: { authorization: `Bearer ${lease.token}` } },
    );
    const status = await new Promise<number>((resolve, reject) => {
      socket.once("unexpected-response", (_request, response) => {
        resolve(response.statusCode ?? 0);
        response.destroy();
      });
      socket.once("error", reject);
    });
    expect(status).toBe(426);
    socket.terminate();
  });
});
