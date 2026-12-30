import Fastify from "fastify";
import { runtimeServiceSessionHeader } from "@linksense/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { sendAppError } from "../src/lib/http.js";
import { AppError, RecoveryCatalogChangedError } from "../src/lib/errors.js";
import { internalRunnerRoutes } from "../src/modules/events/routes.js";
import type { AppServices } from "../src/services.js";

const sharedSecret = "harness-session-route-secret";
const ownerId = "10000000-0000-4000-8000-000000000021";
const conversationId = "20000000-0000-4000-8000-000000000021";
const runtimeGeneration = "30000000-0000-4000-8000-000000000021";
const projectionTurnId = "40000000-0000-4000-8000-000000000021";
const serviceSessionId = "50000000-0000-4000-8000-000000000021";
const apps: Array<ReturnType<typeof Fastify>> = [];
const binding = {
  ownerId,
  conversationId,
  runtimeGeneration,
  harness: "ai-sdk" as const,
  agentId: "linksense-ai-sdk-v1",
  sessionId: "60000000-0000-4000-8000-000000000021",
  sandboxId: "60000000-0000-4000-8000-000000000021",
  runId: null,
  deploymentId: "linksense-deploy-v1",
  projectionTurnId,
  submissionId: null,
  operationFingerprint: "fingerprint",
  phase: "reserved" as const,
  revision: 1,
  providerRevision: null,
  capabilityGeneration: null,
  mcpGeneration: null,
  createdAt: "2026-12-21T00:00:00.000Z",
  updatedAt: "2026-12-21T00:00:00.000Z",
};

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function setup() {
  const route = vi.fn().mockResolvedValue({ backend: "legacy" });
  const pendingRun = vi.fn().mockResolvedValue({ pending: true });
  const runtime = {
    model: "model-original", reasoningEffort: "medium",
    modelProvider: {
      revision: 1, baseUrl: "https://models.example.test/v1",
      protocolMode: "native_responses", apiKey: "test-model-key",
    },
    appServerProcessLimit: 3,
  };
  const recover = vi.fn().mockResolvedValue(runtime);
  const reserve = vi.fn().mockResolvedValue({ binding, created: true });
  const attach = vi.fn().mockResolvedValue({
    disposition: "executable",
    reasonCode: null,
    binding,
  });
  const advance = vi.fn().mockResolvedValue({ binding, applied: true });
  const claim = vi.fn().mockResolvedValue({ binding, acquired: true });
  const release = vi.fn().mockResolvedValue({ binding });
  const app = Fastify();
  apps.push(app);
  app.setErrorHandler((error, request, reply) =>
    sendAppError(reply, request, error),
  );
  await app.register(internalRunnerRoutes, {
    prefix: "/internal",
    services: {
      config: { runnerSharedSecret: sharedSecret },
      harnessSessionBindings: { route, pendingRun, recover, reserve, attach, advance, claim, release },
    } as unknown as AppServices,
  });
  return { app, route, pendingRun, recover, runtime, reserve, attach, advance, claim, release };
}

function headers(
  overrides: Record<string, string | undefined> = {},
): Record<string, string> {
  const merged: Record<string, string | undefined> = {
    authorization: `Bearer ${sharedSecret}`,
    "x-linksense-owner-id": ownerId,
    ...overrides,
  };
  return Object.fromEntries(
    Object.entries(merged).filter((entry): entry is [string, string] =>
      entry[1] !== undefined,
    ),
  );
}

const reservePayload = {
  ownerId,
  conversationId,
  runtimeGeneration,
  harness: "ai-sdk",
  projectionTurnId,
  operationFingerprint: "fingerprint",
  deploymentId: "linksense-deploy-v1",
};

describe("internal harness session binding routes", () => {
  it("limits the World queue probe to the trusted controller and exposes only pending state", async () => {
    const { app, pendingRun } = await setup();
    const url = "/internal/runner/harness-sessions/pending-run";
    const payload = { runId: "wrun_existing", deploymentId: binding.deploymentId };
    const auth = { authorization: `Bearer ${sharedSecret}` };
    expect((await app.inject({ method: "POST", url, payload })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url, payload, headers: headers() })).statusCode).toBe(403);
    expect((await app.inject({
      method: "POST", url, payload, headers: { ...auth, [runtimeServiceSessionHeader]: serviceSessionId },
    })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url, headers: auth, payload: { ...payload, runId: "" } })).statusCode).toBe(400);
    expect(pendingRun).not.toHaveBeenCalled();
    const result = await app.inject({ method: "POST", url, headers: auth, payload });
    expect(result.statusCode).toBe(200);
    expect(result.json().data).toEqual({ pending: true });
    expect(result.headers["cache-control"]).toBe("no-store");
    expect(pendingRun).toHaveBeenCalledExactlyOnceWith(payload);
  });

  it("routes a scoped request without requiring a runtime generation", async () => {
    const fixture = await setup();
    const payload = { ownerId, conversationId, harness: "ai-sdk" };
    const response = await fixture.app.inject({
      method: "POST", url: "/internal/runner/harness-sessions/route",
      headers: headers({ [runtimeServiceSessionHeader]: serviceSessionId }), payload,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ data: { backend: "legacy" } });
    expect(fixture.route).toHaveBeenCalledWith({ ...payload, serviceSessionId });
  });

  it("authenticates recovery and returns only the scoped runtime with no-store", async () => {
    const fixture = await setup();
    const url = "/internal/runner/harness-sessions/recover";
    const payload = {
      ownerId, conversationId, harness: "ai-sdk", projectionTurnId, runtimeGeneration,
      ownerInstanceId: "controller", ownerLeaseEpoch: 2,
      model: "model-original", reasoningEffort: "medium",
    };
    const unauthorized = await fixture.app.inject({
      method: "POST", url, headers: headers({ authorization: undefined }), payload,
    });
    expect(unauthorized.statusCode).toBe(401);
    const invalid = await fixture.app.inject({
      method: "POST", url, headers: headers(),
      payload: { ...payload, ownerLeaseEpoch: 0 },
    });
    expect(invalid.statusCode).toBe(400);
    expect(fixture.recover).not.toHaveBeenCalled();

    const response = await fixture.app.inject({
      method: "POST", url, headers: headers({ [runtimeServiceSessionHeader]: serviceSessionId }), payload,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json().data).toEqual(fixture.runtime);
    expect(fixture.recover).toHaveBeenCalledExactlyOnceWith({ ...payload, serviceSessionId });
  });

  it("forbids a changed recovery catalog but keeps ordinary lease conflicts retryable", async () => {
    const { app, recover } = await setup();
    const request = () => app.inject({
      method: "POST", url: "/internal/runner/harness-sessions/recover", headers: headers(),
      payload: {
        ownerId, conversationId, harness: "ai-sdk", projectionTurnId, runtimeGeneration,
        ownerInstanceId: "controller", ownerLeaseEpoch: 2, model: "model-original", reasoningEffort: "medium",
      },
    });
    recover.mockRejectedValueOnce(new RecoveryCatalogChangedError()).mockRejectedValueOnce(new AppError("CONFLICT"));
    const denied = await request();
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toMatchObject({ error_code: "FORBIDDEN" });
    expect(denied.headers["cache-control"]).toBe("no-store");
    const lease = await request();
    expect(lease.statusCode).toBe(409);
    expect(lease.json()).toMatchObject({ error_code: "CONFLICT" });
  });

  it("requires the runner shared secret", async () => {
    const fixture = await setup();
    const response = await fixture.app.inject({
      method: "POST",
      url: "/internal/runner/harness-sessions/reserve",
      headers: headers({ authorization: "Bearer wrong" }),
      payload: reservePayload,
    });
    expect(response.statusCode).toBe(401);
    expect(fixture.reserve).not.toHaveBeenCalled();
  });

  it("rejects owner header mismatch and conflicting service-session scopes", async () => {
    const fixture = await setup();
    const wrongOwner = await fixture.app.inject({
      method: "POST",
      url: "/internal/runner/harness-sessions/reserve",
      headers: headers({
        "x-linksense-owner-id": "10000000-0000-4000-8000-000000000022",
      }),
      payload: reservePayload,
    });
    expect(wrongOwner.statusCode).toBe(403);
    expect(wrongOwner.json()).toMatchObject({ error_code: "FORBIDDEN" });

    const conflictingScope = await fixture.app.inject({
      method: "POST",
      url: "/internal/runner/harness-sessions/attach",
      headers: headers({ [runtimeServiceSessionHeader]: serviceSessionId }),
      payload: {
        ownerId,
        conversationId,
        runtimeGeneration,
        harness: "ai-sdk",
        deploymentId: "linksense-deploy-v1",
        serviceSessionId: "50000000-0000-4000-8000-000000000022",
      },
    });
    expect(conflictingScope.statusCode).toBe(403);
    expect(fixture.attach).not.toHaveBeenCalled();
  });

  it("forwards validated reserve, attach, and advance requests with the authenticated owner and service scope", async () => {
    const fixture = await setup();
    const reserveResponse = await fixture.app.inject({
      method: "POST",
      url: "/internal/runner/harness-sessions/reserve",
      headers: headers({ [runtimeServiceSessionHeader]: serviceSessionId }),
      payload: reservePayload,
    });
    expect(reserveResponse.statusCode).toBe(200);
    expect(reserveResponse.json()).toMatchObject({
      success: true,
      data: { created: true },
    });
    expect(fixture.reserve).toHaveBeenCalledWith({
      ...reservePayload,
      serviceSessionId,
    });

    const attachResponse = await fixture.app.inject({
      method: "POST",
      url: "/internal/runner/harness-sessions/attach",
      headers: headers(),
      payload: {
        ownerId,
        conversationId,
        runtimeGeneration,
        harness: "ai-sdk",
        deploymentId: "linksense-deploy-v1",
      },
    });
    expect(attachResponse.statusCode).toBe(200);
    expect(attachResponse.json()).toMatchObject({
      success: true,
      data: { disposition: "executable" },
    });

    const advanceResponse = await fixture.app.inject({
      method: "POST",
      url: "/internal/runner/harness-sessions/advance",
      headers: headers(),
      payload: {
        ownerId,
        conversationId,
        runtimeGeneration,
        harness: "ai-sdk",
        expectedRevision: 1,
        projectionTurnId,
        runId: "wrun_one",
      },
    });
    expect(advanceResponse.statusCode).toBe(200);
    expect(advanceResponse.json()).toMatchObject({
      success: true,
      data: { applied: true },
    });
    expect(fixture.advance).toHaveBeenCalledWith({
      ownerId,
      conversationId,
      runtimeGeneration,
      harness: "ai-sdk",
      expectedRevision: 1,
      projectionTurnId,
      runId: "wrun_one",
    });

    const claimResponse = await fixture.app.inject({
      method: "POST",
      url: "/internal/runner/harness-sessions/claim",
      headers: headers(),
      payload: {
        ownerId,
        conversationId,
        runtimeGeneration,
        harness: "ai-sdk",
        deploymentId: "linksense-deploy-v1",
        ownerInstanceId: "owner-1",
        leaseTtlMs: 30_000,
      },
    });
    expect(claimResponse.statusCode).toBe(200);
    expect(claimResponse.json()).toMatchObject({
      success: true,
      data: { acquired: true },
    });
    expect(fixture.claim).toHaveBeenCalledWith({
      ownerId,
      conversationId,
      runtimeGeneration,
      harness: "ai-sdk",
      deploymentId: "linksense-deploy-v1",
      ownerInstanceId: "owner-1",
      leaseTtlMs: 30_000,
    });

    const releaseResponse = await fixture.app.inject({
      method: "POST",
      url: "/internal/runner/harness-sessions/release",
      headers: headers(),
      payload: {
        ownerId,
        conversationId,
        runtimeGeneration,
        harness: "ai-sdk",
        deploymentId: "linksense-deploy-v1",
        ownerInstanceId: "owner-1",
        ownerLeaseEpoch: 1,
      },
    });
    expect(releaseResponse.statusCode).toBe(200);
    expect(releaseResponse.json()).toMatchObject({ success: true });
    expect(fixture.release).toHaveBeenCalledWith({
      ownerId,
      conversationId,
      runtimeGeneration,
      harness: "ai-sdk",
      deploymentId: "linksense-deploy-v1",
      ownerInstanceId: "owner-1",
      ownerLeaseEpoch: 1,
    });

    const invalid = await fixture.app.inject({
      method: "POST",
      url: "/internal/runner/harness-sessions/attach",
      headers: headers(),
      payload: {
        ownerId,
        conversationId,
        runtimeGeneration,
        harness: "ai-sdk",
        deploymentId: "linksense-deploy-v1",
        unexpected: true,
      },
    });
    expect(invalid.statusCode).toBe(400);
  });
});