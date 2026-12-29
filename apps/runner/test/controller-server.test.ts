import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { imageGenerationTimeouts, runtimeAiHarnessHeader, WEB_SITE_BACKEND_PREPARE_TIMEOUT_MS, type InternalWebSiteToolConfirm, type InternalWebSiteToolRequest } from "@linksense/shared"
import Fastify from "fastify"
import { Agent } from "undici"
import { afterEach, describe, expect, it, vi } from "vitest"

import { parseRunnerConfig } from "../src/config.js"
import { buildControllerServer } from "../src/controller/server.js"
import { ownerWorkerSecret } from "../src/controller/storage-key.js"
import {
  WorkerContractVersionMismatchError,
  type WorkerManager,
} from "../src/controller/worker-manager.js"
import { HttpRunnerEventSink } from "../src/event-sink.js"
import { RuntimeCleanupError } from "../src/runtime-cleanup.js"
import { WorkspaceManager } from "../src/workspace/workspace-manager.js"

const ownerId = "01900000-0000-7000-8000-000000000002"
const otherOwnerId = "01900000-0000-7000-8000-000000000003"
const secret = "runner-555555555555555555555555555555"
const runnerInstanceId = "55555555-5555-4555-8555-555555555555"
const expectedRuntimeGeneration = "01900000-0000-7000-8000-000000000010"
const capabilityGeneration = "a".repeat(64)
const capabilityRevision = "2026-07-19T00:00:00.000Z"
const modelRuntimeInput = {
  model: "test-model",
  reasoningEffort: "medium" as const,
  modelProvider: {
    revision: 1,
    baseUrl: "https://models.example.test/v1",
    protocolMode: "native_responses" as const,
    apiKey: "test-provider-key",
  },
}
const roots: string[] = []

afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  )
})

describe("Agent Runtime management", () => {
  it("accepts a pinned Agent preparation from the controller caller only", async () => {
    const { server, prepareAgentPackage } = await createServer()
    try {
      const request = {
        url: "/agent-packages/prepare", method: "POST" as const,
        payload: { harness: "dsh", start: true },
      }
      const headers = { authorization: "Bearer " + secret }
      expect((await server.inject(request)).statusCode).toBe(401)
      expect((await server.inject({ ...request, headers: {
        authorization: "Bearer " + ownerWorkerSecret(ownerId, secret),
      } })).statusCode).toBe(401)
      expect((await server.inject({ ...request, headers, payload: { ...request.payload, url: "untrusted" } })).statusCode).toBe(400)
      expect(prepareAgentPackage).not.toHaveBeenCalled()
      const response = await server.inject({ ...request, headers })
      expect(response.json()).toEqual({ status: "preparing" })
      expect(response.headers["cache-control"]).toBe("no-store")
      expect(prepareAgentPackage).toHaveBeenCalledExactlyOnceWith("dsh", true)
    } finally {
      await server.close()
    }
  })

  it("authenticates the controller independently of user workers and makes Host read only", async () => {
    const { server } = await createServer()
    try {
      const url = "/agent-runtime"
      const headers = { authorization: `Bearer ${secret}` }
      const worker = { authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}` }
      for (const method of ["GET", "POST"] as const) {
        expect((await server.inject({ method, url })).statusCode).toBe(401)
        expect((await server.inject({ method, url, headers: worker })).statusCode).toBe(401)
      }
      const response = await server.inject({ url, headers })
      expect(response.statusCode).toBe(200)
      expect(response.json()).toMatchObject({ supported: false, phase: "idle" })
      expect((await server.inject({ url, method: "POST", headers, payload: {
        action: "install", version: "1.1.0", image: "untrusted",
      } })).statusCode).toBe(400)
      expect((await server.inject({ url, method: "POST", headers, payload: { action: "check" } })).statusCode).toBe(409)
    } finally {
      await server.close()
    }
  })
})

describe("published service routing", () => {
  it("keeps public Knowledge on Codex regardless of the conversation Agent", async () => {
    const { server, requestPublicKnowledge } = await createServer()
    try {
      const response = await server.inject({
        url: `/public-knowledge/conversations/${otherOwnerId}/operations/${ownerId}`,
        headers: { authorization: `Bearer ${secret}`, "x-linksense-owner-id": ownerId },
      })
      expect(response.statusCode).toBe(200)
      expect(requestPublicKnowledge).toHaveBeenCalledOnce()
    } finally {
      await server.close()
    }
  })

  it.each(["browser-use", "local-browser"])("keeps %s private from external service sessions", async (channel) => {
    const { server } = await createServer();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true, browser: "local", data: { tabs: [] } }));
    vi.stubGlobal("fetch", fetchMock);
    const url = `/internal/${channel}/execute`;
    const payload = { conversationId: ownerId, turnId: otherOwnerId, input: { action: "tabs" } };
    const session = "01900000-0000-7000-8000-000000000011";
    try {
      const denied = await server.inject({ method: "POST", url, payload, headers: {
        authorization: `Bearer ${ownerWorkerSecret(ownerId, secret, session)}`,
        "x-linksense-owner-id": ownerId, "x-linksense-service-session": session,
      } });
      expect(denied.statusCode).toBe(403);
      expect(fetchMock).not.toHaveBeenCalled();
      const accepted = await server.inject({ method: "POST", url, payload, headers: {
        authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}`, "x-linksense-owner-id": ownerId,
      } });
      expect(accepted.statusCode).toBe(200);
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`http://api:4000/internal/${channel}/execute`);
      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual(payload);
    } finally { await server.close(); }
  });
  it("routes public questions to the dedicated application worker after authenticating the controller request", async () => {
    const { server, request, requestPublicKnowledge } = await createServer();
    const url = `/public-knowledge/conversations/${otherOwnerId}/operations/${ownerId}`;
    try {
      expect((await server.inject({ url })).statusCode).toBe(401);
      expect((await server.inject({ url, headers: { authorization: `Bearer ${secret}` } })).statusCode).toBe(403);
      expect((await server.inject({ url, headers: { authorization: `Bearer ${secret}`, "x-linksense-owner-id": ownerId } })).statusCode).toBe(200);
      expect(requestPublicKnowledge).toHaveBeenCalledExactlyOnceWith(ownerId, url, "GET", undefined, 210_000, { requestId: expect.any(String) });
      expect(request).not.toHaveBeenCalled();
    } finally { await server.close(); }
  });
  it("relays a file upload larger than the controller's default body limit", async () => {
    const { server } = await createServer();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ kind: "deleted", item_id: "item-1" }));
    vi.stubGlobal("fetch", fetchMock);
    const payload = { conversationId: ownerId, turnId: otherOwnerId, input: { operation: "create_file", provider: "onedrive", drive_id: "drive-1", name: "report.txt", content_base64: Buffer.alloc(13 * 1024 * 1024, 65).toString("base64") } };
    try {
      const response = await server.inject({ method: "POST", url: "/internal/connections/execute", payload, headers: { authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}`, "x-linksense-owner-id": ownerId } });
      expect(response.statusCode).toBe(200);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual(payload);
    } finally { await server.close(); }
  });
  it("relays cloud local-tool calls to the API with the owner identity", async () => {
    const { server } = await createServer();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const payload = { conversationId: ownerId, turnId: otherOwnerId, operation: "file.read", input: { path: "hello.txt" } };
    const url = "/internal/local-tools/execute";
    try {
      expect((await server.inject({ method: "POST", url, payload })).statusCode).toBe(401);
      const accepted = await server.inject({ method: "POST", url, payload, headers: {
        authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}`, "x-linksense-owner-id": ownerId,
      } });
      expect(accepted.statusCode).toBe(200);
      expect(accepted.json()).toEqual({ ok: true });
      const [destination, init] = fetchMock.mock.calls[0]!;
      expect(String(destination)).toBe("http://api:4000/internal/local-tools/execute");
      expect(new Headers(init?.headers).get("x-linksense-owner-id")).toBe(ownerId);
      expect(JSON.parse(String(init?.body))).toEqual(payload);
    } finally { await server.close(); }
  });
  it("relays personal Microsoft connections with the owner identity and blocks external service credentials", async () => {
    const { server } = await createServer();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ kind: "connections", items: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const payload = { conversationId: ownerId, turnId: otherOwnerId, input: { operation: "list_connections" } };
    const url = "/internal/connections/execute";
    try {
      expect((await server.inject({ method: "POST", url, payload })).statusCode).toBe(401);
      const accepted = await server.inject({ method: "POST", url, payload, headers: {
        authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}`, "x-linksense-owner-id": ownerId,
      } });
      expect(accepted.statusCode).toBe(200);
      expect(accepted.json()).toEqual({ kind: "connections", items: [] });
      const [destination, init] = fetchMock.mock.calls[0]!;
      expect(String(destination)).toBe("http://api:4000/internal/connections/execute");
      expect(new Headers(init?.headers).get("x-linksense-owner-id")).toBe(ownerId);
      expect(JSON.parse(String(init?.body))).toEqual(payload);
      const session = "01900000-0000-7000-8000-000000000011";
      const denied = await server.inject({ method: "POST", url, payload, headers: {
        authorization: `Bearer ${ownerWorkerSecret(ownerId, secret, session)}`, "x-linksense-owner-id": ownerId, "x-linksense-service-session": session,
      } });
      expect(denied.statusCode).toBe(403);
      expect(denied.json()).toEqual({ error_code: "CONNECTION_ACCESS_DENIED" });
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally { await server.close(); }
  });
  it("authenticates runtime close and uses the existing-worker path without starting an environment", async () => {
    const { server, request, closeConversationRuntime } = await createServer();
    const session = "01900000-0000-7000-8000-000000000011";
    const url = `/conversations/${session}/runtime/close`;
    const headers = { authorization: `Bearer ${secret}`, "x-linksense-owner-id": ownerId, "x-linksense-service-session": session };
    try {
      expect((await server.inject({ method: "POST", url })).statusCode).toBe(401);
      expect((await server.inject({ method: "POST", url, headers: { authorization: `Bearer ${secret}` } })).statusCode).toBe(403);
      expect((await server.inject({ method: "POST", url, headers: { ...headers, "x-linksense-service-session": "invalid" } })).statusCode).toBe(400);
      const result = await server.inject({ method: "POST", url, headers, payload: {} });
      expect(result.statusCode).toBe(200); expect(result.json()).toEqual({ success: true });
      expect(closeConversationRuntime).toHaveBeenCalledWith(ownerId, session, session);
      expect(request).not.toHaveBeenCalled();
      closeConversationRuntime.mockRejectedValueOnce(new RuntimeCleanupError("reconcile", "CLEANUP_RUNTIME_STATE_UNCERTAIN"));
      expect((await server.inject({ method: "POST", url, headers, payload: {} })).statusCode).toBe(503);
      closeConversationRuntime.mockResolvedValueOnce({ statusCode: 409, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ error_code: "CLEANUP_RUNTIME_ACTIVE" })) });
      expect((await server.inject({ method: "POST", url, headers, payload: {} })).statusCode).toBe(409);
    } finally { await server.close(); }
  });
  it("routes tasks and their branches to the explicitly authorized service environment", async () => {
    const { server, request } = await createServer()
    const session = "01900000-0000-7000-8000-000000000011"
    const headers = { authorization: `Bearer ${secret}`, "x-linksense-owner-id": ownerId, "x-linksense-service-session": session, "x-linksense-workspace": "workspace" }
    expect((await server.inject({ method: "PUT", url: `/conversations/${session}/runtime`, headers, payload: {} })).statusCode).toBe(200)
    expect(request).toHaveBeenCalledWith(ownerId, `/conversations/${session}/runtime`, "PUT", expect.any(Buffer), undefined, "workspace", session, { requestId: expect.any(String) })
    expect((await server.inject({ method: "PUT", url: `/conversations/${otherOwnerId}/runtime`, headers, payload: {} })).statusCode).toBe(200)
    expect(request).toHaveBeenLastCalledWith(ownerId, `/conversations/${otherOwnerId}/runtime`, "PUT", expect.any(Buffer), undefined, "workspace", session, { requestId: expect.any(String) })
    expect(request).toHaveBeenCalledTimes(2)
    await server.close()
  })

  it("binds callback credentials to the service session and refuses personal installation callbacks", async () => {
    const { server } = await createServer()
    const session = "01900000-0000-7000-8000-000000000011"
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ success: true })))
    vi.stubGlobal("fetch", fetchMock)
    const headers = { authorization: `Bearer ${ownerWorkerSecret(ownerId, secret, session)}`, "x-linksense-owner-id": ownerId, "x-linksense-service-session": session }
    expect((await server.inject({ method: "POST", url: "/internal/skill-creator/confirm", headers, payload: { conversationId: session } })).statusCode).toBe(403)
    expect((await server.inject({ method: "POST", url: "/internal/skills/execute", headers, payload: { conversationId: session } })).statusCode).toBe(403)
    expect((await server.inject({ method: "POST", url: "/internal/application-builder", headers, payload: { conversationId: session } })).statusCode).toBe(403)
    expect((await server.inject({ method: "POST", url: "/internal/automations/execute", headers, payload: { conversationId: session } })).statusCode).toBe(403)
    for (const url of ["/internal/web-sites/execute", "/internal/web-sites/confirm"]) {
      expect((await server.inject({ method: "POST", url, headers, payload: { conversationId: session } })).statusCode).toBe(403)
    }
    expect((await server.inject({ method: "POST", url: "/internal/runner/events", headers: { ...headers, "x-linksense-service-session": otherOwnerId }, payload: { conversationId: otherOwnerId } })).statusCode).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
    expect((await server.inject({ method: "POST", url: "/internal/runner/events", headers, payload: { conversationId: session, events: [] } })).statusCode).toBe(200)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("x-linksense-service-session")).toBe(session)
    await server.close()
  })

  it.each(["/internal/web-sites", "/internal/web-sites?trace=1"])(
    "keeps the site management callback private from published service sessions (%s)",
    async (url) => {
      const { server } = await createServer()
      const session = "01900000-0000-7000-8000-000000000011"
      const receipt = { items: [], next_cursor: null }
      const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(receipt))
      vi.stubGlobal("fetch", fetchMock)
      const payload = { conversationId: ownerId, turnId: otherOwnerId, request: { operation: "list" } }
      try {
        const denied = await server.inject({
          method: "POST",
          url,
          payload,
          headers: {
            authorization: `Bearer ${ownerWorkerSecret(ownerId, secret, session)}`,
            "x-linksense-owner-id": ownerId,
            "x-linksense-service-session": session,
          },
        })
        expect(denied.statusCode).toBe(403)
        expect(denied.json()).toEqual({ error_code: "RUNNER_SERVICE_SCOPE_MISMATCH" })
        expect(fetchMock).not.toHaveBeenCalled()
        const allowed = await server.inject({
          method: "POST",
          url,
          payload,
          headers: {
            authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}`,
            "x-linksense-owner-id": ownerId,
          },
        })
        expect(allowed.statusCode).toBe(200)
        expect(allowed.json()).toEqual(receipt)
        expect(fetchMock).toHaveBeenCalledTimes(1)
      } finally {
        await server.close()
      }
    },
  )
})

describe("authenticated conversation harness routing", () => {
  it("rejects unauthenticated, invalid, and conflicting harnesses before dispatch", async () => {
    const { server, request } = await createServer()
    const url = `/conversations/${otherOwnerId}/turns/start`
    const headers = { authorization: `Bearer ${secret}`, "x-linksense-owner-id": ownerId }
    const payload = {
      ownerId, projectionTurnId: ownerId, appServerProcessLimit: 2, expectedRuntimeGeneration, capabilityGeneration,
      ...modelRuntimeInput, capabilities: [],
      context: { userInput: "hello", attachments: [], priorityPlugins: [], prioritySkills: [] },
      harness: "pi",
    }
    try {
      expect((await server.inject({ method: "POST", url, payload, headers: { [runtimeAiHarnessHeader]: "pi" } })).statusCode).toBe(401)
      for (const invalid of ["unsupported", ["pi", "dsh"]]) {
        expect((await server.inject({ method: "POST", url, payload, headers: { ...headers, [runtimeAiHarnessHeader]: invalid } })).statusCode).toBe(400)
      }
      expect((await server.inject({ method: "POST", url, payload, headers: { ...headers, [runtimeAiHarnessHeader]: "dsh" } })).json())
        .toEqual({ error_code: "RUNNER_HARNESS_MISMATCH" })
      expect(request).not.toHaveBeenCalled()
      expect((await server.inject({ method: "POST", url, payload, headers: { ...headers, [runtimeAiHarnessHeader]: "pi" } })).statusCode).toBe(200)
      expect(request).toHaveBeenCalledWith(ownerId, url, "POST", expect.any(Buffer), undefined, undefined, undefined, { requestId: expect.any(String) }, "pi")
      const sealUrl = `${url}/${ownerId}/seal`
      expect((await server.inject({
        method: "POST", url: sealUrl, payload: { ownerId, expectedRuntimeGeneration },
        headers: { ...headers, [runtimeAiHarnessHeader]: "codex" },
      })).statusCode).toBe(200)
      expect(request).toHaveBeenLastCalledWith(ownerId, sealUrl, "POST", expect.any(Buffer), undefined, undefined, undefined, { requestId: expect.any(String) }, "codex")
    } finally {
      await server.close()
    }
  })
})
describe("controller authentication and routing", () => {
  it.each(["GET", "PUT"] as const)("does not expose the removed environment settings endpoint (%s)", async (method) => {
    const { server } = await createServer()
    try {
      const response = await server.inject({
        method,
        url: "/environment",
        headers: { authorization: `Bearer ${secret}`, "x-linksense-owner-id": ownerId },
        ...(method === "PUT" ? { payload: { keep_running: true } } : {}),
      })
      expect(response.statusCode).toBe(404)
    } finally {
      await server.close()
    }
  })

  it("suppresses info request logs for readiness probes", async () => {
    const { server } = await createServer()
    const routes = server.printRoutes({
      commonPrefix: false,
      includeMeta: true,
    })
    const readinessRoute = routes.slice(routes.indexOf("/health/ready"))

    expect(readinessRoute).toContain('(logLevel) "warn"')
    await server.close()
  })

  it("exposes worker cleanup only behind the authenticated development boundary", async () => {
    const disabled = await createServer()
    const unavailable = await disabled.server.inject({
      method: "POST",
      url: "/development/workers/stop-all",
      headers: { authorization: `Bearer ${secret}` },
    })
    expect(unavailable.statusCode).toBe(404)
    expect(disabled.stopAllWorkers).not.toHaveBeenCalled()
    await disabled.server.close()

    const enabled = await createServer({ developmentEndpoints: true })
    const unauthorized = await enabled.server.inject({
      method: "POST",
      url: "/development/workers/stop-all",
    })
    expect(unauthorized.statusCode).toBe(401)
    expect(enabled.stopAllWorkers).not.toHaveBeenCalled()

    const stopped = await enabled.server.inject({
      method: "POST",
      url: "/development/workers/stop-all",
      headers: { authorization: `Bearer ${secret}` },
    })
    expect(stopped.statusCode).toBe(204)
    expect(enabled.stopAllWorkers).toHaveBeenCalledOnce()
    await enabled.server.close()
  })

  it("echoes the current controller instance in authenticated readiness", async () => {
    const { server, health } = await createServer()

    const response = await server.inject({
      method: "GET",
      url: "/health/ready",
      headers: { authorization: `Bearer ${secret}` },
    })

    expect(response.statusCode).toBe(200)
    expect(health).toHaveBeenCalledWith({ includeResourceUsage: false })
    expect(response.json()).toMatchObject({
      status: "available",
      runner_instance_id: runnerInstanceId,
    })
    await server.close()
  })

  it("collects resource diagnostics only when explicitly requested and authenticated", async () => {
    const { server, health } = await createServer()
    const url = "/health/ready?include_resource_usage=true"
    expect((await server.inject({ url })).statusCode).toBe(401)
    expect(health).not.toHaveBeenCalled()
    expect((await server.inject({ url, headers: { authorization: `Bearer ${secret}` } })).statusCode).toBe(200)
    expect(health).toHaveBeenCalledWith({ includeResourceUsage: true })
    expect((await server.inject({ url: "/health/ready?include_resource_usage=invalid", headers: { authorization: `Bearer ${secret}` } })).statusCode).toBe(400)
    expect(health).toHaveBeenCalledTimes(1)
    await server.close()
  })

  it("reports durable harness readiness without exposing secrets or per-user labels", async () => {
    const { server } = await createServer({
      durableHarness: {
        status: "ready",
        deploymentId: "linksense-harness-v1",
        agentIds: ["linksense-ai-sdk-v1", "linksense-codex-v1"],
      },
    })
    const response = await server.inject({
      method: "GET",
      url: "/health/ready",
      headers: { authorization: `Bearer ${secret}` },
    })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      durable_harness: {
        status: "ready",
        deploymentId: "linksense-harness-v1",
        agentIds: ["linksense-ai-sdk-v1", "linksense-codex-v1"],
      },
    })
    expect(response.body).not.toContain(secret)
    await server.close()
  })

  it("re-evaluates durable harness readiness on each health check", async () => {
    let durableHarness:
      | { status: "unavailable" }
      | { status: "ready"; deploymentId: string; agentIds: readonly string[] } = {
      status: "unavailable",
    }
    const { server } = await createServer({ durableHarness: () => durableHarness })
    const first = await server.inject({
      method: "GET",
      url: "/health/ready",
      headers: { authorization: `Bearer ${secret}` },
    })
    expect(first.json()).toMatchObject({ durable_harness: { status: "unavailable" } })
    durableHarness = {
      status: "ready",
      deploymentId: "linksense-harness-v1",
      agentIds: ["linksense-ai-sdk-v1"],
    }
    const second = await server.inject({
      method: "GET",
      url: "/health/ready",
      headers: { authorization: `Bearer ${secret}` },
    })
    expect(second.json()).toMatchObject({
      durable_harness: {
        status: "ready",
        deploymentId: "linksense-harness-v1",
        agentIds: ["linksense-ai-sdk-v1"],
      },
    })
    await server.close()
  })

  it("does not expose Workflow control or flow endpoints to public or worker callers", async () => {
    const { server } = await createServer()
    const flow = "/.well-known/harness-agent/v1/flow"
    expect((await server.inject({ url: flow })).statusCode).toBe(401)
    expect(
      (await server.inject({
        url: flow,
        headers: { authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}` },
      })).statusCode,
    ).toBe(401)
    expect(
      (await server.inject({
        url: flow,
        headers: { authorization: `Bearer ${secret}` },
      })).statusCode,
    ).toBe(404)
    expect(
      (await server.inject({
        url: "/workflows/run",
        headers: { authorization: `Bearer ${secret}` },
      })).statusCode,
    ).toBe(404)
    await server.close()
  })

  it("validates a single Agent check separately from full discovery", async () => {
    const { server, health } = await createServer()
    const url = "/health/ready?ai_harness=pi"
    const headers = { authorization: `Bearer ${secret}` }
    expect((await server.inject({ url })).statusCode).toBe(401)
    expect((await server.inject({ url: url + "&include_ai_harnesses=true", headers })).statusCode).toBe(400)
    expect((await server.inject({ url: url + "x", headers })).statusCode).toBe(400)
    expect((await server.inject({ url, headers })).statusCode).toBe(200)
    expect(health).toHaveBeenCalledExactlyOnceWith({ includeResourceUsage: false, aiHarness: "pi" })
    await server.close()
  })

  it("requests harness availability only with an authenticated explicit query", async () => {
    const { server, health } = await createServer()
    const url = "/health/ready?include_ai_harnesses=true"
    const headers = { authorization: `Bearer ${secret}` }
    expect((await server.inject({ url })).statusCode).toBe(401)
    expect(health).not.toHaveBeenCalled()
    expect((await server.inject({ url, headers })).statusCode).toBe(200)
    expect(health).toHaveBeenCalledWith({ includeResourceUsage: false, includeAiHarnesses: true })
    expect((await server.inject({ url: "/health/ready?include_ai_harnesses=invalid", headers })).statusCode).toBe(400)
    expect(health).toHaveBeenCalledOnce()
    await server.close()
  })

  it("serves the model catalog captured by the startup app-server probe", async () => {
    const catalog = {
      models: [
        {
          id: "gpt-test",
          supported_reasoning_efforts: ["low", "high"],
          default_reasoning_effort: "high",
        },
      ],
    } satisfies NonNullable<ReturnType<WorkerManager["getModelCatalog"]>>
    const { server } = await createServer({ modelCatalog: catalog })

    const response = await server.inject({
      method: "GET",
      url: "/model-catalog",
      headers: { authorization: `Bearer ${secret}` },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual(catalog)
    await server.close()
  })

  it("prewarms an owner worker only across the authenticated owner boundary", async () => {
    const { server, prewarm } = await createServer()

    const unauthorized = await server.inject({
      method: "POST",
      url: "/workers/prewarm",
      headers: { "x-linksense-owner-id": ownerId },
    })
    expect(unauthorized.statusCode).toBe(401)

    const missingOwner = await server.inject({
      method: "POST",
      url: "/workers/prewarm",
      headers: { authorization: `Bearer ${secret}` },
    })
    expect(missingOwner.statusCode).toBe(403)
    expect(missingOwner.json()).toEqual({
      error_code: "RUNNER_OWNER_REQUIRED",
    })

    const accepted = await server.inject({
      method: "POST",
      url: "/workers/prewarm",
      headers: {
        authorization: `Bearer ${secret}`,
        "x-linksense-owner-id": ownerId,
        "x-linksense-request-id": "req-api-test",
      },
    })
    expect(accepted.statusCode).toBe(204)
    expect(prewarm).toHaveBeenCalledWith(ownerId, { requestId: expect.any(String), apiRequestId: "req-api-test" })
    await server.close()
  })

  it("proxies every personalization operation to the authenticated owner worker", async () => {
    const { server, request } = await createServer()
    const headers = {
      authorization: `Bearer ${secret}`,
      "x-linksense-owner-id": ownerId,
    }

    expect(
      (
        await server.inject({
          method: "GET",
          url: "/personalization",
          headers,
        })
      ).statusCode,
    ).toBe(200)
    expect(
      (
        await server.inject({
          method: "PATCH",
          url: "/personalization",
          headers,
          payload: { memories_enabled: false },
        })
      ).statusCode,
    ).toBe(200)
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/personalization/memories/reset",
          headers,
          payload: {},
        })
      ).statusCode,
    ).toBe(200)

    expect(
      request.mock.calls.map(
        ([forwardedOwnerId, requestPath, method, body, timeoutMs]) => ({
          forwardedOwnerId,
          requestPath,
          method,
          body: body ? JSON.parse(body.toString("utf8")) : undefined,
          timeoutMs,
        }),
      ),
    ).toEqual([
      {
        forwardedOwnerId: ownerId,
        requestPath: "/personalization",
        method: "GET",
        body: undefined,
        timeoutMs: undefined,
      },
      {
        forwardedOwnerId: ownerId,
        requestPath: "/personalization",
        method: "PATCH",
        body: { memories_enabled: false },
        timeoutMs: undefined,
      },
      {
        forwardedOwnerId: ownerId,
        requestPath: "/personalization/memories/reset",
        method: "POST",
        body: {},
        timeoutMs: 30_000,
      },
    ])
    await server.close()
  })

  it("routes an authenticated STDIO MCP probe only to the claimed owner worker", async () => {
    const { server, request } = await createServer()
    const payload = {
      ownerId,
      command: "npx",
      args: ["-y", "mcp-server-weread"],
      environment: { CC_ID: "reader-id" },
      timeoutMs: 5_000,
    }

    const mismatched = await server.inject({
      method: "POST",
      url: "/mcp/stdio/probe",
      headers: {
        authorization: `Bearer ${secret}`,
        "x-linksense-owner-id": otherOwnerId,
      },
      payload,
    })
    expect(mismatched.statusCode).toBe(400)
    expect(request).not.toHaveBeenCalled()

    const accepted = await server.inject({
      method: "POST",
      url: "/mcp/stdio/probe",
      headers: {
        authorization: `Bearer ${secret}`,
        "x-linksense-owner-id": ownerId,
      },
      payload,
    })
    expect(accepted.statusCode).toBe(200)
    expect(request).toHaveBeenCalledWith(
      ownerId,
      "/mcp/stdio/probe",
      "POST",
      Buffer.from(JSON.stringify(payload)),
      15_000,
      undefined,
      undefined,
      { requestId: expect.any(String) },
    )
    await server.close()
  })

  it("routes runtime cleanup through the controller cleanup coordinator", async () => {
    const { server, cleanupConversation, request } = await createServer()
    const conversationId = "01900000-0000-7000-8000-000000000001"

    const response = await server.inject({
      method: "DELETE",
      url: `/conversations/${conversationId}/runtime`,
      headers: {
        authorization: `Bearer ${secret}`,
        "x-linksense-owner-id": ownerId,
      },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ success: true })
    expect(cleanupConversation).toHaveBeenCalledWith(ownerId, conversationId, undefined, false)
    expect(request).not.toHaveBeenCalled()
    await server.close()
  })

  it("forwards explicit service environment cleanup authorization", async () => {
    const { server, cleanupConversation } = await createServer()
    const conversationId = "01900000-0000-7000-8000-000000000001"
    const response = await server.inject({
      method: "DELETE",
      url: `/conversations/${conversationId}/runtime`,
      headers: {
        authorization: `Bearer ${secret}`,
        "x-linksense-owner-id": ownerId,
        "x-linksense-service-session": conversationId,
        "x-linksense-cleanup-environment": "true",
      },
    })
    expect(response.statusCode).toBe(200)
    expect(cleanupConversation).toHaveBeenCalledWith(ownerId, conversationId, conversationId, true)
    await server.close()
  })

  it.each([
    "/internal/runner/events",
    "/internal/runner/heartbeat",
    "/internal/runner/start-settled",
    "/internal/image-previews",
    "/internal/runner/interactive-form",
    "/internal/file-service/view-image",
  ])("authenticates and relays the scoped callback %s", async (route) => {
    const { server } = await createServer()
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    vi.stubGlobal("fetch", fetchMock)

    const forged = await server.inject({
      method: "POST",
      url: route,
      headers: {
        authorization: `Bearer ${ownerWorkerSecret(otherOwnerId, secret)}`,
        "x-linksense-owner-id": ownerId,
      },
      payload: { conversationId: "01900000-0000-7000-8000-000000000001" },
    })
    expect(forged.statusCode).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()

    const accepted = await server.inject({
      method: "POST",
      url: route,
      headers: {
        authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}`,
        "x-linksense-owner-id": ownerId,
      },
      payload: { conversationId: "01900000-0000-7000-8000-000000000001" },
    })
    expect(accepted.statusCode).toBe(200)
    const init = fetchMock.mock.calls[0]?.[1]
    expect(new Headers(init?.headers).get("authorization")).toBe(
      `Bearer ${secret}`,
    )
    expect(new Headers(init?.headers).get("x-linksense-owner-id")).toBe(ownerId)
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`http://api:4000${route}`)
    await server.close()
  })

  it("preserves the service scope, durable operation identity and projection receipt across the start-settled relay", async () => {
    const { server } = await createServer()
    const session = "01900000-0000-7000-8000-000000000011"
    const body = {
      conversationId: "01900000-0000-7000-8000-000000000001",
      projectionTurnId: "01900000-0000-7000-8000-000000000012",
      runtimeGeneration: expectedRuntimeGeneration,
    }
    const receipt = { success: true, data: { settled: true } }
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(receipt), {
      headers: { "content-type": "application/json" },
    }))
    vi.stubGlobal("fetch", fetchMock)
    try {
      const response = await server.inject({
        method: "POST",
        url: "/internal/runner/start-settled",
        headers: {
          authorization: `Bearer ${ownerWorkerSecret(ownerId, secret, session)}`,
          "x-linksense-owner-id": ownerId,
          "x-linksense-service-session": session,
        },
        payload: body,
      })
      expect(response.statusCode).toBe(200)
      expect(response.json()).toEqual(receipt)
      expect(fetchMock).toHaveBeenCalledOnce()
      const forwarded = fetchMock.mock.calls[0]?.[1]
      expect(JSON.parse(String(forwarded?.body))).toEqual(body)
      expect(new Headers(forwarded?.headers).get("x-linksense-service-session")).toBe(session)
      expect(new Headers(forwarded?.headers).get("authorization")).toBe(`Bearer ${secret}`)
    } finally {
      await server.close()
    }
  })

  it("relays interactive application events across the owner-scoped callback boundary", async () => {
    const { server } = await createServer()
    const apiResponse = {
      success: true,
      data: {
        accepted: true,
        event_id: "01900000-0000-7000-8000-000000000005",
        sequence: 42,
      },
    }
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(apiResponse), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    )
    vi.stubGlobal("fetch", fetchMock)
    const payload = {
      conversationId: "01900000-0000-7000-8000-000000000001",
      codexTurnId: "turn-native-1",
      name: "brief.insight_ready",
      payload: {
        title: "Insight",
        finding: "Finding",
        evidence: "Evidence",
      },
    }

    const forged = await server.inject({
      method: "POST",
      url: "/internal/application-events/emit",
      headers: {
        authorization: `Bearer ${ownerWorkerSecret(otherOwnerId, secret)}`,
        "x-linksense-owner-id": ownerId,
      },
      payload,
    })
    expect(forged.statusCode).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()

    const accepted = await server.inject({
      method: "POST",
      url: "/internal/application-events/emit",
      headers: {
        authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}`,
        "x-linksense-owner-id": ownerId,
      },
      payload,
    })
    expect(accepted.statusCode).toBe(200)
    expect(accepted.json()).toEqual(apiResponse)
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "http://api:4000/internal/application-events/emit"
    )
    const init = fetchMock.mock.calls[0]?.[1]
    expect(new Headers(init?.headers).get("authorization")).toBe(
      `Bearer ${secret}`
    )
    expect(new Headers(init?.headers).get("x-linksense-owner-id")).toBe(ownerId)
    expect(JSON.parse(String(init?.body))).toEqual(payload)
    await server.close()
  })

  it("relays application development only for an authenticated owner worker and preserves the API response", async () => {
    const { server } = await createServer()
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout")
    const receipt = { success: true, data: { project: null } }
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(receipt), { headers: { "content-type": "application/json" } }))
    vi.stubGlobal("fetch", fetchMock)
    const payload = { conversationId: ownerId, turnId: otherOwnerId, action: "inspect" }
    try {
      for (const authorization of [undefined, `Bearer ${ownerWorkerSecret(otherOwnerId, secret)}`]) {
        const denied = await server.inject({ method: "POST", url: "/internal/application-builder", headers: { ...(authorization ? { authorization } : {}), "x-linksense-owner-id": ownerId }, payload })
        expect(denied.statusCode).toBe(401)
      }
      expect(fetchMock).not.toHaveBeenCalled()
      const response = await server.inject({ method: "POST", url: "/internal/application-builder", headers: { authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}`, "x-linksense-owner-id": ownerId }, payload })
      expect(response.statusCode).toBe(200)
      expect(response.json()).toEqual(receipt)
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe("http://api:4000/internal/application-builder")
      const forwarded = fetchMock.mock.calls[0]?.[1]
      expect(new Headers(forwarded?.headers).get("authorization")).toBe(`Bearer ${secret}`)
      expect(new Headers(forwarded?.headers).get("x-linksense-owner-id")).toBe(ownerId)
      expect(JSON.parse(String(forwarded?.body))).toEqual(payload)
      expect(timeoutSpy).toHaveBeenCalledWith(60_000)
    } finally {
      timeoutSpy.mockRestore()
      await server.close()
    }
  })

  it("relays knowledge search only across the scoped internal callback boundary", async () => {
    const { server } = await createServer({ knowledgeSearchTimeoutMs: 181_234 })
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout")
    const apiResponse = {
      success: true,
      results: [
        {
          source_ref: "source-ref-000000000000000000000001",
          citation_marker:
            "[[kb-source:source-ref-000000000000000000000001]]",
          document_ref: "document-ref-00000000000000000000001",
          knowledge_base_name: "Operations",
          document_name: "Runbook.md",
          location: "parsed content",
          content: "Recovery procedure",
        },
      ],
      unavailable_knowledge_base_count: 0,
    }
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(apiResponse), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    vi.stubGlobal("fetch", fetchMock)
    const payload = {
      conversationId: "01900000-0000-7000-8000-000000000001",
      turnId: "01900000-0000-7000-8000-000000000004",
      query: "recovery procedure",
      finalTopK: 5,
      candidateMultiplier: 3,
      numCandidates: 40,
      minScore: 0.2,
    }

    const forged = await server.inject({
      method: "POST",
      url: "/internal/knowledge/search",
      headers: {
        authorization: `Bearer ${ownerWorkerSecret(otherOwnerId, secret)}`,
        "x-linksense-owner-id": ownerId,
      },
      payload,
    })
    expect(forged.statusCode).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()

    const accepted = await server.inject({
      method: "POST",
      url: "/internal/knowledge/search",
      headers: {
        authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}`,
        "x-linksense-owner-id": ownerId,
      },
      payload,
    })

    expect(accepted.statusCode).toBe(200)
    expect(accepted.json()).toEqual(apiResponse)
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]!
    expect(String(url)).toBe("http://api:4000/internal/knowledge/search")
    expect(init?.method).toBe("POST")
    expect(new Headers(init?.headers).get("authorization")).toBe(
      `Bearer ${secret}`,
    )
    expect(new Headers(init?.headers).get("x-linksense-owner-id")).toBe(ownerId)
    expect(JSON.parse(String(init?.body))).toEqual(payload)
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(timeoutSpy).toHaveBeenCalledWith(181_234)
    await server.close()
  })

  it("authenticates and relays automation operations with the owner identity and full timeout", async () => {
    const { server } = await createServer()
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout")
    const receipt = { operation: "delete", automation_id: ownerId }
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(receipt), { headers: { "content-type": "application/json" } }))
    vi.stubGlobal("fetch", fetchMock)
    const payload = { conversationId: ownerId, turnId: otherOwnerId, request: { operation: "delete", automation_id: ownerId } }
    try {
      for (const authorization of [undefined, `Bearer ${ownerWorkerSecret(otherOwnerId, secret)}`]) {
        expect((await server.inject({ method: "POST", url: "/internal/automations/execute", headers: { ...(authorization ? { authorization } : {}), "x-linksense-owner-id": ownerId }, payload })).statusCode).toBe(401)
      }
      expect(fetchMock).not.toHaveBeenCalled()
      const response = await server.inject({ method: "POST", url: "/internal/automations/execute", headers: { authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}`, "x-linksense-owner-id": ownerId }, payload })
      expect(response.statusCode).toBe(200)
      expect(response.json()).toEqual(receipt)
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe("http://api:4000/internal/automations/execute")
      const forwarded = fetchMock.mock.calls[0]?.[1]
      expect(new Headers(forwarded?.headers).get("authorization")).toBe(`Bearer ${secret}`)
      expect(new Headers(forwarded?.headers).get("x-linksense-owner-id")).toBe(ownerId)
      expect(JSON.parse(String(forwarded?.body))).toEqual(payload)
      expect(timeoutSpy).toHaveBeenCalledWith(60_000)
    } finally {
      timeoutSpy.mockRestore()
      await server.close()
    }
  })

  it("relays site management and approval only for an authenticated owner worker", async () => {
    const { server } = await createServer()
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ ok: true }))
    vi.stubGlobal("fetch", fetchMock)
    try {
      for (const operation of ["execute", "confirm"] as const) {
        const url = "/internal/web-sites/" + operation
        const payload = { conversationId: ownerId, turnId: otherOwnerId }
        const inject = (authorization: string) => server.inject({
          method: "POST", url, headers: { authorization, "x-linksense-owner-id": ownerId }, payload,
        })
        expect((await inject("Bearer " + ownerWorkerSecret(otherOwnerId, secret))).statusCode).toBe(401)
        expect((await inject("Bearer " + ownerWorkerSecret(ownerId, secret))).statusCode).toBe(200)
        const forwarded = fetchMock.mock.lastCall
        expect(String(forwarded?.[0])).toBe("http://api:4000" + url)
        expect(new Headers(forwarded?.[1]?.headers).get("authorization")).toBe("Bearer " + secret)
        expect(new Headers(forwarded?.[1]?.headers).get("x-linksense-owner-id")).toBe(ownerId)
      }
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      await server.close()
    }
  })

  it("keeps backend preparation and binding intact across the worker and controller relays", async () => {
    const { server } = await createServer()
    const root = await mkdtemp(path.join(tmpdir(), "linksense-web-site-relay-"))
    roots.push(root)
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout")
    const receipt = { tool: "prepare_web_site_backend", backend: { id: ownerId } }
    const apiFetch = vi.fn<typeof fetch>(async () => Response.json(receipt))
    vi.stubGlobal("fetch", apiFetch)
    const workerSecret = ownerWorkerSecret(ownerId, secret)
    const controllerFetch = vi.fn<typeof fetch>(async (url, init) => {
      const input = new Request(url, init)
      const reply = await server.inject({
        method: "POST", url: new URL(input.url).pathname, headers: Object.fromEntries(input.headers), payload: await input.text(),
      })
      return new Response(reply.body, { status: reply.statusCode, headers: { "content-type": "application/json" } })
    })
    const sink = new HttpRunnerEventSink("http://controller.test", workerSecret,
      new WorkspaceManager(root, undefined, { fixedOwnerId: ownerId }), { fetch: controllerFetch })
    const scope = { conversationId: ownerId, turnId: otherOwnerId }
    const signal = new AbortController().signal
    const prepare: InternalWebSiteToolRequest = {
      ...scope, request: { tool: "prepare_web_site_backend", name: "Test application" },
    }
    const confirm: InternalWebSiteToolConfirm = {
      ...scope, confirmation: { tool: "update_site", site_id: ownerId, file_id: otherOwnerId, backend_id: ownerId,
        expected: { name: "Test application", slug: "test-app", status: "published", release_id: otherOwnerId } },
    }
    try {
      await expect(sink.manageWebSite({ ...prepare, signal })).resolves.toEqual(receipt)
      expect(timeoutSpy).toHaveBeenCalledWith(WEB_SITE_BACKEND_PREPARE_TIMEOUT_MS + 5_000)
      expect(timeoutSpy).toHaveBeenCalledWith(WEB_SITE_BACKEND_PREPARE_TIMEOUT_MS)
      apiFetch.mockResolvedValueOnce(Response.json({ error_code: "WEB_SITE_CHANGED", message: "Internal details" }, { status: 409 }))
      await expect(sink.manageWebSite({ ...confirm, signal })).rejects.toMatchObject({ code: "WEB_SITE_CHANGED", message: "WEB_SITE_CHANGED", statusCode: 409 })
      expect(controllerFetch).toHaveBeenCalledTimes(2)
      expect(new Headers(controllerFetch.mock.calls[0]?.[1]?.headers).get("authorization")).toBe(`Bearer ${workerSecret}`)
      expect(apiFetch.mock.calls.map(([url, init]) => ({
        path: new URL(String(url)).pathname, headers: init?.headers, body: JSON.parse(String(init?.body)),
      }))).toEqual([
        { path: "/internal/web-sites/execute", headers: expect.objectContaining({ authorization: `Bearer ${secret}`, "x-linksense-owner-id": ownerId }), body: prepare },
        { path: "/internal/web-sites/confirm", headers: expect.objectContaining({ authorization: `Bearer ${secret}`, "x-linksense-owner-id": ownerId }), body: confirm },
      ])
    } finally {
      timeoutSpy.mockRestore()
      await sink.close()
      await server.close()
    }
  })

  it("relays Skill management through the authenticated owner callback boundary", async () => {
    const { server } = await createServer()
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout")
    const result = { success: true, operation: "list", items: [] }
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(result), { status: 200, headers: { "content-type": "application/json" } }))
    vi.stubGlobal("fetch", fetchMock)
    const payload = { conversationId: "01900000-0000-7000-8000-000000000001", turnId: "01900000-0000-7000-8000-000000000004", request: { operation: "list" } }
    const response = await server.inject({ method: "POST", url: "/internal/skills/execute", headers: { authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}`, "x-linksense-owner-id": ownerId }, payload })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual(result)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(String(url)).toBe("http://api:4000/internal/skills/execute")
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${secret}`)
    expect(new Headers(init?.headers).get("x-linksense-owner-id")).toBe(ownerId)
    expect(JSON.parse(String(init?.body))).toEqual(payload)
    expect(timeoutSpy).toHaveBeenCalledWith(60_000)
    await server.close()
  })

  it("relays web search through the authenticated owner callback and preserves failures", async () => {
    const { server } = await createServer()
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error_code: "WEB_SEARCH_DISABLED" }, { status: 503 }))
    vi.stubGlobal("fetch", fetchMock)
    const payload = { conversationId: "01900000-0000-7000-8000-000000000001", turnId: "01900000-0000-7000-8000-000000000004", request: { query: "test" } }
    expect((await server.inject({ method: "POST", url: "/internal/web-search/search", payload })).statusCode).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
    const response = await server.inject({ method: "POST", url: "/internal/web-search/search", headers: {
      authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}`, "x-linksense-owner-id": ownerId,
    }, payload })
    expect(response.statusCode).toBe(503)
    expect(response.json()).toEqual({ error_code: "WEB_SEARCH_DISABLED" })
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/internal/web-search/search")
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual(payload)
    await server.close()
  })

  it("relays current user info through the scoped internal callback boundary", async () => {
    const { server } = await createServer()
    const apiResponse = {
      success: true,
      user: {
        name: "Ada",
        email: "ada@example.com",
        user_groups: [
          {
            id: "01900000-0000-7000-8000-000000000010",
            name: "Research",
          },
        ],
      },
      credit_quota: { weekly: null },
    }
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(apiResponse), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    vi.stubGlobal("fetch", fetchMock)
    const payload = {
      conversationId: "01900000-0000-7000-8000-000000000001",
      turnId: "01900000-0000-7000-8000-000000000004",
    }

    const accepted = await server.inject({
      method: "POST",
      url: "/internal/current-user/info",
      headers: {
        authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}`,
        "x-linksense-owner-id": ownerId,
      },
      payload,
    })

    expect(accepted.statusCode).toBe(200)
    expect(accepted.json()).toEqual(apiResponse)
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]!
    expect(String(url)).toBe("http://api:4000/internal/current-user/info")
    expect(init?.method).toBe("POST")
    expect(new Headers(init?.headers).get("authorization")).toBe(
      `Bearer ${secret}`,
    )
    expect(new Headers(init?.headers).get("x-linksense-owner-id")).toBe(ownerId)
    expect(JSON.parse(String(init?.body))).toEqual(payload)
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    await server.close()
  })

  it("relays image generation over HTTP through the worker and controller with the full inference timeout", async () => {
    const api = Fastify()
    const apiResponse = {
      success: true,
      provider: "alibaba_bailian",
      model: "qwen-image-3.0",
      image_count: 1,
      unit_price: "0.12",
      total_cost: "0.12",
      currency: "USD",
      images: [],
    }
    const receive = vi.fn()
    api.post("/internal/image-generation/generate", async (req) => {
      receive(req.headers, req.body)
      return apiResponse
    })
    const apiUrl = await api.listen({ host: "127.0.0.1", port: 0 })
    const { server } = await createServer({ apiUrl })
    const controllerUrl = await server.listen({ host: "127.0.0.1", port: 0 })
    const root = await mkdtemp(path.join(tmpdir(), "linksense-image-relay-"))
    roots.push(root)
    const sink = new HttpRunnerEventSink(controllerUrl, ownerWorkerSecret(ownerId, secret),
      new WorkspaceManager(root, undefined, { fixedOwnerId: ownerId }))
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout")
    const dispatch = vi.spyOn(Agent.prototype, "dispatch")
    const nativeFetch = vi.spyOn(globalThis, "fetch")
    const payload = {
      conversationId: "01900000-0000-7000-8000-000000000001",
      turnId: "01900000-0000-7000-8000-000000000004",
      request: {
        prompt: "A white dog watching television",
        image_name: "White dog",
        background: "opaque" as const,
        transparency_mode: "auto" as const,
        count: 1,
        size: "1024x1536",
      },
    }

    try {
      await expect(sink.generateImage(payload)).resolves.toEqual(apiResponse)
      expect(receive).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        authorization: `Bearer ${secret}`, "x-linksense-owner-id": ownerId,
      }), payload)
      expect(timeoutSpy).toHaveBeenCalledWith(imageGenerationTimeouts.workerRelayMs)
      expect(timeoutSpy).toHaveBeenCalledWith(imageGenerationTimeouts.apiProxyMs)
      expect(dispatch.mock.calls.map(([options]) => String(options.origin))).toEqual([controllerUrl, apiUrl])
      expect(nativeFetch).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ dispatcher: expect.anything() }))
    } finally {
      nativeFetch.mockRestore()
      dispatch.mockRestore()
      timeoutSpy.mockRestore()
      await sink.close()
      await server.close()
      await api.close()
    }
  })

  it("maps an unavailable API relay to a stable 503 without exposing the transport error", async () => {
    const { server } = await createServer()
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout")
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockRejectedValue(new Error("dial api with secret")),
    )

    const response = await server.inject({
      method: "POST",
      url: "/internal/runner/process-exit",
      headers: {
        authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}`,
        "x-linksense-owner-id": ownerId,
      },
      payload: {
        conversationId: "01900000-0000-7000-8000-000000000001",
        projectionTurnId: "01900000-0000-7000-8000-000000000004",
        capabilityGeneration,
      },
    })

    expect(response.statusCode).toBe(503)
    expect(response.json()).toEqual({ error_code: "RUNNER_UNAVAILABLE" })
    expect(response.body).not.toContain("dial api")
    expect(response.body).not.toContain("secret")
    expect(timeoutSpy).toHaveBeenCalledWith(130_000)
    await server.close()
  })

  it("requires a global token for API routes and validates owner/body equality", async () => {
    const { server, request } = await createServer()
    const url = "/conversations/01900000-0000-7000-8000-000000000001/turns/start"
    const startBody = {
      ownerId,
      projectionTurnId: "01900000-0000-7000-8000-000000000004",
      appServerProcessLimit: 20,
      expectedRuntimeGeneration,
      capabilityGeneration,
      ...modelRuntimeInput,
      context: {
        userInput: "test",
        attachments: [],
        priorityPlugins: [],
        prioritySkills: [],
      },
      capabilities: [],
      environment: {},
    }

    const scopedOnApiRoute = await server.inject({
      method: "POST",
      url,
      headers: {
        authorization: `Bearer ${ownerWorkerSecret(ownerId, secret)}`,
        "x-linksense-owner-id": ownerId,
      },
      payload: startBody,
    })
    expect(scopedOnApiRoute.statusCode).toBe(401)

    const crossOwner = await server.inject({
      method: "POST",
      url,
      headers: {
        authorization: `Bearer ${secret}`,
        "x-linksense-owner-id": otherOwnerId,
      },
      payload: startBody,
    })
    expect(crossOwner.statusCode).toBe(403)
    expect(request).not.toHaveBeenCalled()
    await server.close()
  })

  it("returns a stable 400 without forwarding an invalid turn-start body", async () => {
    const { server, request } = await createServer()

    const response = await server.inject({
      method: "POST",
      url: "/conversations/01900000-0000-7000-8000-000000000001/turns/start",
      headers: {
        authorization: `Bearer ${secret}`,
        "x-linksense-owner-id": ownerId,
      },
      payload: {
        ownerId,
        projectionTurnId: "01900000-0000-7000-8000-000000000004",
        appServerProcessLimit: 20,
        expectedRuntimeGeneration,
        capabilityGeneration,
        ...modelRuntimeInput,
        context: {
          userInput: "use this skill",
          attachments: [],
          priorityPlugins: [],
          prioritySkills: [],
        },
        capabilities: [
          {
            id: "01900000-0000-7000-8000-000000000005",
            name: "Presentations",
            type: "skill",
            sourcePath: "/public-capabilities/presentations",
            revision: capabilityRevision,
          },
        ],
        environment: {},
      },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual({
      error_code: "RUNNER_TURN_START_INVALID",
    })
    expect(request).not.toHaveBeenCalled()
    await server.close()
  })

  it("rejects a legacy priority capability without its protocol id", async () => {
    const { server, request } = await createServer()

    const response = await server.inject({
      method: "POST",
      url: "/conversations/01900000-0000-7000-8000-000000000001/turns/start",
      headers: {
        authorization: `Bearer ${secret}`,
        "x-linksense-owner-id": ownerId,
      },
      payload: {
        ownerId,
        projectionTurnId: "01900000-0000-7000-8000-000000000004",
        appServerProcessLimit: 20,
        expectedRuntimeGeneration,
        capabilityGeneration,
        ...modelRuntimeInput,
        context: {
          userInput: "use pdf",
          attachments: [],
          priorityPlugins: [{ name: "pdf" }],
          prioritySkills: [],
        },
        capabilities: [],
      },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual({
      error_code: "RUNNER_TURN_START_INVALID",
    })
    expect(request).not.toHaveBeenCalled()
    await server.close()
  })

  it("rejects unknown nested turn-start fields instead of stripping them", async () => {
    const { server, request } = await createServer()

    const response = await server.inject({
      method: "POST",
      url: "/conversations/01900000-0000-7000-8000-000000000001/turns/start",
      headers: {
        authorization: `Bearer ${secret}`,
        "x-linksense-owner-id": ownerId,
      },
      payload: {
        ownerId,
        projectionTurnId: "01900000-0000-7000-8000-000000000004",
        expectedRuntimeGeneration,
        capabilityGeneration,
        context: {
          userInput: "test",
          attachments: [],
          priorityPlugins: [],
          prioritySkills: [],
          legacyPriorityCapabilities: [],
        },
        capabilities: [],
      },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual({
      error_code: "RUNNER_TURN_START_INVALID",
    })
    expect(request).not.toHaveBeenCalled()
    await server.close()
  })

  it("forwards capability metadata without controller-side staging", async () => {
    const { server, request } = await createServer()
    const url =
      "/conversations/01900000-0000-7000-8000-000000000001/turns/start"

    const response = await server.inject({
      method: "POST",
      url,
      headers: {
        authorization: `Bearer ${secret}`,
        "x-linksense-owner-id": ownerId,
      },
      payload: {
        ownerId,
        projectionTurnId: "01900000-0000-7000-8000-000000000004",
        appServerProcessLimit: 20,
        expectedRuntimeGeneration,
        capabilityGeneration,
        ...modelRuntimeInput,
        context: {
          userInput: "use pdf",
          attachments: [],
          priorityPlugins: [
            {
              id: "01900000-0000-7000-8000-000000000005",
              name: "pdf",
            },
          ],
          prioritySkills: [],
        },
        capabilities: [
          {
            id: "01900000-0000-7000-8000-000000000005",
            name: "pdf",
            type: "plugin",
            revision: capabilityRevision,
          },
        ],
        environment: {},
      },
    })

    expect(response.statusCode).toBe(200)
    expect(request).toHaveBeenCalledOnce()
    const forwarded = JSON.parse(
      (request.mock.calls[0]?.[3] as Buffer).toString("utf8"),
    ) as Record<string, unknown>
    expect(forwarded).toMatchObject({
      ownerId,
      capabilityGeneration,
      capabilities: [
        {
          id: "01900000-0000-7000-8000-000000000005",
          name: "pdf",
          type: "plugin",
          revision: capabilityRevision,
        },
      ],
    })
    expect(JSON.stringify(forwarded)).not.toContain("sourcePath")
    await server.close()
  })

  it("gives worker reconciliation a request-specific 110 second budget", async () => {
    const { server, request } = await createServer()
    const response = await server.inject({
      method: "POST",
      url: "/conversations/01900000-0000-7000-8000-000000000001/reconcile",
      headers: {
        authorization: `Bearer ${secret}`,
        "x-linksense-owner-id": ownerId,
      },
      payload: {
        ownerId,
        projectionTurnId: "01900000-0000-7000-8000-000000000004",
        expectedRuntimeGeneration,
        capabilityGeneration,
        ...modelRuntimeInput,
        codexThreadId: "thread-native-1",
        codexTurnId: "turn-native-1",
        taskKind: "turn",
        collaborationMode: "default",
        capabilities: [],
        environment: {},
      },
    })

    expect(response.statusCode).toBe(200)
    expect(request.mock.calls[0]?.[4]).toBe(110_000)
    expect(
      JSON.parse((request.mock.calls[0]?.[3] as Buffer).toString("utf8")),
    ).toMatchObject({ taskKind: "turn", collaborationMode: "default" })
    await server.close()
  })

  it("maps a worker turn-start contract mismatch to its dedicated 503 error", async () => {
    const { server, request } = await createServer({
      requestError: new WorkerContractVersionMismatchError(),
    })

    const response = await server.inject({
      method: "POST",
      url: "/conversations/01900000-0000-7000-8000-000000000001/turns/start",
      headers: {
        authorization: `Bearer ${secret}`,
        "x-linksense-owner-id": ownerId,
      },
      payload: {
        ownerId,
        projectionTurnId: "01900000-0000-7000-8000-000000000004",
        appServerProcessLimit: 20,
        expectedRuntimeGeneration,
        capabilityGeneration,
        ...modelRuntimeInput,
        context: {
          userInput: "use pdf",
          attachments: [],
          priorityPlugins: [],
          prioritySkills: [],
        },
        capabilities: [],
      },
    })

    expect(response.statusCode).toBe(503)
    expect(response.json()).toEqual({
      error_code: "RUNNER_CONTRACT_MISMATCH",
    })
    expect(request).toHaveBeenCalledOnce()
    await server.close()
  })
})

async function createServer(
  options: {
    apiUrl?: string
    developmentEndpoints?: boolean
    requestError?: Error
    knowledgeSearchTimeoutMs?: number
    modelCatalog?: ReturnType<WorkerManager["getModelCatalog"]>
    durableHarness?: import("../src/controller/server.js").DurableHarnessHealthSource
  } = {},
) {
  const root = await mkdtemp(path.join(tmpdir(), "linksense-controller-server-"))
  roots.push(root)
  const config = parseRunnerConfig({
    LINKSENSE_RUNNER_MODE: "controller",
    LINKSENSE_USER_DATA_ROOT: path.join(root, "users"),
    LINKSENSE_RUNNER_SHARED_SECRET: secret,
    LINKSENSE_RUNNER_INSTANCE_ID: runnerInstanceId,
    LINKSENSE_API_INTERNAL_URL: options.apiUrl ?? "http://api:4000",
    ...(options.knowledgeSearchTimeoutMs === undefined
      ? {}
      : {
          LINKSENSE_KNOWLEDGE_SEARCH_TIMEOUT_MS: String(
            options.knowledgeSearchTimeoutMs,
          ),
        }),
    LINKSENSE_ENABLE_DEVELOPMENT_ENDPOINTS: options.developmentEndpoints
      ? "true"
      : "false",
  })
  const request = vi.fn<WorkerManager["request"]>(
    async () => {
      if (options.requestError) throw options.requestError
      return {
        statusCode: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify({ status: "available" })),
      }
    },
  )
  const cleanupConversation = vi.fn<WorkerManager["cleanupConversation"]>(
    async () => ({
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: Buffer.from(JSON.stringify({ success: true })),
    }),
  )
  const workers = {
    prepareAgentPackage: vi.fn<WorkerManager["prepareAgentPackage"]>(() => ({ status: "preparing" })),
    requestPublicKnowledge: vi.fn<WorkerManager["requestPublicKnowledge"]>(async () => ({ statusCode: 200, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ result: null })) })),
    health: vi.fn(async () => ({ statusCode: 200, body: { status: "available" } })),
    stopAllWorkers: vi.fn(async () => undefined),
    prewarm: vi.fn(async () => undefined),
    getModelCatalog: vi.fn(() => options.modelCatalog),
    request,
    cleanupConversation,
    closeConversationRuntime: vi.fn<WorkerManager["closeConversationRuntime"]>(async () => ({ statusCode: 200, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ success: true })) })),
  } as unknown as WorkerManager
  return {
    server: buildControllerServer(config, workers, undefined, options.durableHarness),
    health: workers.health,
    prepareAgentPackage: workers.prepareAgentPackage,
    request,
    prewarm: workers.prewarm,
    requestPublicKnowledge: vi.mocked(workers.requestPublicKnowledge),
    stopAllWorkers: workers.stopAllWorkers,
    cleanupConversation,
    closeConversationRuntime: vi.mocked(workers.closeConversationRuntime),
  }
}
