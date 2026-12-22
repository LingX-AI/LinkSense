import Fastify from "fastify";
import { runtimeServiceSessionHeader } from "@linksense/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { sendAppError } from "../src/lib/http.js";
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
      harnessSessionBindings: { reserve, attach, advance, claim, release },
    } as unknown as AppServices,
  });
  return { app, reserve, attach, advance, claim, release };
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