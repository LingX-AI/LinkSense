import { describe, expect, it } from "vitest";

import {
  HarnessBindingClientError,
  HarnessBindingHttpClient,
} from "../src/harness/binding-client.js";
import {
  harnessSessionBindingSchema,
  runtimeServiceSessionHeader,
} from "@linksense/shared";

const ownerId = "11111111-1111-4111-8111-111111111111";
const conversationId = "22222222-2222-4222-8222-222222222222";
const runtimeGeneration = "33333333-3333-4333-8333-333333333333";
const projectionTurnId = "44444444-4444-4444-8444-444444444444";
const sessionId = "55555555-5555-4555-8555-555555555555";
const serviceSessionId = "66666666-6666-4666-8666-666666666666";

const binding = harnessSessionBindingSchema.parse({
  ownerId,
  conversationId,
  runtimeGeneration,
  harness: "ai-sdk",
  agentId: "linksense-ai-sdk-v1",
  sessionId,
  sandboxId: sessionId,
  runId: "run-1",
  deploymentId: "linksense-harness-v1",
  projectionTurnId,
  submissionId: null,
  operationFingerprint: "fingerprint-1",
  phase: "reserved",
  revision: 1,
  providerRevision: null,
  capabilityGeneration: null,
  mcpGeneration: null,
  createdAt: "2026-12-21T00:00:00.000Z",
  updatedAt: "2026-12-21T00:00:00.000Z",
});

describe("HarnessBindingHttpClient", () => {
  it("checks an unbound World run without owner credentials and rejects ambiguous replies", async () => {
    const payload = { runId: "wrun_existing", deploymentId: binding.deploymentId };
    let pending: unknown = true;
    const client = new HarnessBindingHttpClient({
      apiBaseUrl: "http://127.0.0.1:3001",
      sharedSecret: "secret",
      fetch: async (url, init) => {
        expect(new URL(String(url)).pathname).toBe("/internal/runner/harness-sessions/pending-run");
        expect(new Headers(init?.headers).get("x-linksense-owner-id")).toBeNull();
        expect(JSON.parse(String(init?.body))).toEqual(payload);
        return Response.json({ success: true, data: { pending } });
      },
    });
    await expect(client.pendingRun(payload)).resolves.toEqual({ pending: true });
    pending = null;
    await expect(client.pendingRun(payload)).rejects.toBeInstanceOf(HarnessBindingClientError);
  });

  it("probes the API with the refresh=false query and runner secret", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const client = new HarnessBindingHttpClient({
      apiBaseUrl: "http://127.0.0.1:3001",
      sharedSecret: "secret",
      fetch: async (input, init) => {
        calls.push({ url: String(input), init });
        return new Response(JSON.stringify({ success: true, data: { version: "1" } }), {
          status: 200,
        });
      },
    });
    await client.probe();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("http://127.0.0.1:3001/internal/runner/agent-runtime?refresh=false");
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer secret");
    expect(calls[0]?.init?.redirect).toBe("error");
  });

  it("forwards reserve identity, owner and service headers and unwraps the envelope", async () => {
    const calls: Array<{ init: RequestInit }> = [];
    const client = new HarnessBindingHttpClient({
      apiBaseUrl: "http://127.0.0.1:3001/",
      sharedSecret: "secret",
      fetch: async (_input, init) => {
        calls.push({ init: init ?? {} });
        return new Response(
          JSON.stringify({ success: true, data: { binding, created: true } }),
          { status: 200 },
        );
      },
    });
    const result = await client.reserve({
      ownerId,
      conversationId,
      runtimeGeneration,
      harness: "ai-sdk",
      serviceSessionId,
      projectionTurnId,
      operationFingerprint: "fingerprint-1",
      deploymentId: "linksense-harness-v1",
    });
    expect(result.created).toBe(true);
    expect(result.binding.sessionId).toBe(sessionId);
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["x-linksense-owner-id"]).toBe(ownerId);
    expect(headers["x-linksense-service-session"]).toBe(serviceSessionId);
    expect(headers["content-type"]).toBe("application/json");
    expect(JSON.parse(String(calls[0]?.init.body)).harness).toBe("ai-sdk");
  });

  it("routes without a generation and sends a scoped recovery with the exact lease", async () => {
    const calls: Array<{ pathname: string; headers: Headers; body: unknown }> = [];
    const runtime = {
      model: "example-model",
      reasoningEffort: "medium",
      modelProvider: {
        revision: 1, baseUrl: "https://models.example.test/v1",
        protocolMode: "native_responses", apiKey: "test-model-key",
      },
      appServerProcessLimit: 1,
    };
    const client = new HarnessBindingHttpClient({
      apiBaseUrl: "http://127.0.0.1:3001",
      sharedSecret: "secret",
      fetch: async (url, init) => {
        const pathname = new URL(String(url)).pathname;
        calls.push({
          pathname, headers: new Headers(init?.headers),
          body: JSON.parse(String(init?.body)),
        });
        const data = pathname.endsWith("/route") ? { backend: "world" } : runtime;
        return Response.json({ success: true, data });
      },
    });
    const identity = { ownerId, conversationId, harness: "ai-sdk" as const, serviceSessionId };
    await expect(client.route(identity)).resolves.toEqual({ backend: "world" });
    const recovery = {
      ...identity, runtimeGeneration, projectionTurnId, ownerInstanceId: "controller",
      ownerLeaseEpoch: 7, model: "example-model", reasoningEffort: "medium" as const,
    };
    await expect(client.recover(recovery)).resolves.toEqual(runtime);
    expect(calls.map(({ pathname, body }) => [pathname, body])).toEqual([
      ["/internal/runner/harness-sessions/route", identity],
      ["/internal/runner/harness-sessions/recover", recovery],
    ]);
    for (const { headers } of calls) {
      expect(headers.get("x-linksense-owner-id")).toBe(ownerId);
      expect(headers.get(runtimeServiceSessionHeader)).toBe(serviceSessionId);
    }
  });

  it("rejects error envelopes and malformed payloads", async () => {
    const rejectClient = new HarnessBindingHttpClient({
      apiBaseUrl: "http://127.0.0.1:3001",
      sharedSecret: "secret",
      fetch: async () =>
        new Response(JSON.stringify({ success: false, error_code: "CONFLICT" }), {
          status: 409,
        }),
    });
    await expect(
      rejectClient.attach({
        ownerId,
        conversationId,
        runtimeGeneration,
        harness: "ai-sdk",
        deploymentId: "linksense-harness-v1",
      }),
    ).rejects.toMatchObject({
      name: "HarnessBindingClientError",
      statusCode: 409,
      message: expect.stringContaining("CONFLICT"),
    });

    const malformed = new HarnessBindingHttpClient({
      apiBaseUrl: "http://127.0.0.1:3001",
      sharedSecret: "secret",
      fetch: async () =>
        new Response(JSON.stringify({ success: true, data: { disposition: "unknown" } }), {
          status: 200,
        }),
    });
    await expect(
      malformed.attach({
        ownerId,
        conversationId,
        runtimeGeneration,
        harness: "ai-sdk",
        deploymentId: "linksense-harness-v1",
      }),
    ).rejects.toBeInstanceOf(HarnessBindingClientError);
  });
});