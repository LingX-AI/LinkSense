import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import Fastify from "fastify";
import { DESKTOP_HANDOFF_PATH, DESKTOP_LOCAL_MODEL_PATH } from "@linksense/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { authenticationPlugin } from "../src/plugins/authentication.js";
import { registerClientBuildGuard } from "../src/plugins/client-build.js";
import { readRuntimeBuildId } from "../src/lib/build-info.js";
import { sendAppError } from "../src/lib/http.js";
import { AppError } from "../src/lib/errors.js";
import { verifyWebBuild } from "../src/commands/verify-web-build.js";
import { registerAuthentication } from "../src/modules/auth/routes.js";
import { applicationRoutes } from "../src/modules/applications/routes.js";
import { automationRoutes } from "../src/modules/automations/routes.js";
import { capabilityRoutes } from "../src/modules/capabilities/routes.js";
import { conversationRoutes } from "../src/modules/conversations/routes.js";
import { ConversationService } from "../src/modules/conversations/service.js";
import { desktopHandoffRoutes } from "../src/modules/desktop-handoff/routes.js";
import { sseRoutes } from "../src/modules/events/routes.js";
import { fileRoutes } from "../src/modules/files/routes.js";
import { FileService } from "../src/modules/files/service.js";
import { knowledgeRoutes } from "../src/modules/knowledge/routes.js";
import { marketplaceRoutes } from "../src/modules/marketplace/routes.js";
import { sensitiveDataRoutes } from "../src/modules/sensitive-data/routes.js";
import { systemRoutes } from "../src/modules/system/routes.js";
import { meRoutes } from "../src/modules/users/routes.js";
import { webSiteRoutes } from "../src/modules/web-sites/routes.js";
import type { AppServices } from "../src/services.js";
import { testConfig } from "./test-config.js";

const current = "b".repeat(64);
const old = "a".repeat(64);
const nativeHeaders = {
  "x-linksense-desktop-protocol": "1",
  "x-linksense-client-build": "0".repeat(64),
};
const applications: ReturnType<typeof Fastify>[] = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(applications.splice(0).map((app) => app.close()));
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function createApp(buildId: string | null = current) {
  const app = Fastify();
  applications.push(app);
  registerClientBuildGuard(app, buildId);
  app.setErrorHandler((error, request, reply) => sendAppError(reply, request, error));
  return app;
}

describe("first-party page build handshake", () => {
  it("admits the native workbench independently of the Web build and preserves route authentication", async () => {
    const app = createApp();
    await app.register(systemRoutes, {
      prefix: "/api/v1/system",
      services: { system: { bootstrap: async () => ({ initialized: true }) } } as unknown as AppServices,
    });
    app.get("/api/v1/me", { preHandler: async () => { throw new AppError("AUTH_REQUIRED"); } }, async () => ({}));
    const bootstrap = await app.inject({ url: "/api/v1/system/bootstrap", headers: nativeHeaders });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.headers["x-linksense-desktop-protocol"]).toBe("1");
    expect(bootstrap.headers["x-linksense-build"]).toBeUndefined();
    expect(bootstrap.json().data.desktop_cloud_tasks).toBe(true);
    const webBootstrap = await app.inject({ url: "/api/v1/system/bootstrap", headers: { "x-linksense-client-build": current } });
    expect(webBootstrap.json().data).toEqual({ initialized: true });
    expect(webBootstrap.headers["x-linksense-build"]).toBe(current);
    const profile = await app.inject({ url: "/api/v1/me", headers: nativeHeaders });
    expect(profile.statusCode).toBe(401);
    expect(profile.headers["x-linksense-desktop-protocol"]).toBe("1");
  });

  it.each([
    ["POST", "/api/v1/auth/desktop/authorize", nativeHeaders],
    ["POST", "/api/v1/auth/desktop/authorize", { ...nativeHeaders, cookie: "scope=web", authorization: "Bearer invalid" }],
    ["GET", "/api/v1/admin/knowledge-bases", nativeHeaders],
    ["POST", "/api/v1/capabilities", nativeHeaders],
    ["POST", "/api/v1/marketplace/submissions", nativeHeaders],
    ["GET", "/api/v1/capabilities", { ...nativeHeaders, origin: "https://example.test" }],
    ["GET", "/api/v1/knowledge-bases", { ...nativeHeaders, referer: "https://example.test/" }],
    ["POST", "/api/v1/auth/login", nativeHeaders],
    ["POST", "/api/v1/applications", nativeHeaders],
    ["PATCH", "/api/v1/me", nativeHeaders],
    ["POST", "/api/v1/auth/refresh", { ...nativeHeaders, "sec-fetch-site": "same-origin" }],
    ["GET", "/api/v1/me", { ...nativeHeaders, "x-linksense-client-build": old }],
  ] as const)("keeps the Web build check for %s %s", async (method, url, headers) => {
    const app = createApp();
    const handler = vi.fn(async () => ({}));
    app.route({ method, url, handler });
    const response = await app.inject({ method, url, headers });
    expect(response.statusCode).toBe(409);
    expect(response.json().error_code).toBe("CLIENT_UPDATE_REQUIRED");
    expect(response.headers["x-linksense-desktop-protocol"]).toBeUndefined();
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([
    ["/api/v1/auth/desktop/authorize", { ...nativeHeaders, authorization: "Bearer invalid" }],
    [`${DESKTOP_LOCAL_MODEL_PATH}/grant`, nativeHeaders],
    [`${DESKTOP_LOCAL_MODEL_PATH}/responses`, nativeHeaders],
  ] as const)("negotiates desktop credentials without skipping route authentication for %s", async (url, headers) => {
    const app = createApp();
    app.post(url, { preHandler: async () => { throw new AppError("AUTH_REQUIRED"); } }, async () => ({}));
    const response = await app.inject({ method: "POST", url, headers });
    expect(response.headers["x-linksense-desktop-protocol"]).toBe("1");
    expect(response.statusCode).toBe(401);
  });

  it.each([
    ["2", 409, "DESKTOP_UPDATE_REQUIRED"],
    ["1, 1", 400, "VALIDATION_ERROR"],
  ] as const)("rejects unsupported or malformed native exchange protocol %s before effects", async (protocol, status, code) => {
    const app = createApp();
    const handler = vi.fn(async () => ({}));
    app.post("/api/v1/auth/desktop/exchange", handler);
    const response = await app.inject({
      method: "POST", url: "/api/v1/auth/desktop/exchange",
      headers: { ...nativeHeaders, "x-linksense-desktop-protocol": protocol },
    });
    expect(response.statusCode).toBe(status);
    expect(response.json().error_code).toBe(code);
    expect(response.headers["x-linksense-desktop-protocol"]).toBe("1");
    expect(handler).not.toHaveBeenCalled();
  });

  it.each(["GET", "POST", "PUT", "PATCH", "DELETE"] as const)("rejects outdated %s before validation or business effects", async (method) => {
    const app = createApp();
    const handler = vi.fn(async () => ({ success: true }));
    app.route({ method, url: "/api/v1/applications", handler });
    const response = await app.inject({ method, url: "/api/v1/applications", headers: { "x-linksense-client-build": old } });
    expect(response.statusCode).toBe(409);
    expect(response.json().error_code).toBe("CLIENT_UPDATE_REQUIRED");
    expect(response.headers["x-linksense-build"]).toBe(current);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(handler).not.toHaveBeenCalled();
  });

  it.each(["zh-CN", "en-US", "de-DE"])("localizes outdated-page errors for %s", async (locale) => {
    const app = createApp();
    app.get("/api/v1/applications", async () => ({}));
    const response = await app.inject({ url: "/api/v1/applications", headers: { "x-linksense-client-build": old, "accept-language": locale } });
    expect(response.json().message).toBe(locale === "en-US" ? "The system has been updated. Update this page to continue." : "系统已更新，请更新页面后继续。");
  });

  it("admits matching pages and unversioned external clients without bypassing authentication", async () => {
    const app = createApp();
    app.get("/api/v1/public", async () => ({ success: true }));
    app.get("/api/v1/private", { preHandler: async () => { throw new AppError("AUTH_REQUIRED"); } }, async () => ({}));
    for (const headers of [{}, { "x-linksense-client-build": current }]) {
      expect((await app.inject({ url: "/api/v1/public", headers })).statusCode).toBe(200);
      expect((await app.inject({ url: "/api/v1/private", headers })).statusCode).toBe(401);
    }
  });

  it("rejects malformed build headers without leaking their contents", async () => {
    const app = createApp();
    app.get("/api/v1/public", async () => ({}));
    const response = await app.inject({ url: "/api/v1/public", headers: { "x-linksense-client-build": "malformed-private-input" } });
    expect(response.statusCode).toBe(400);
    expect(response.body).not.toContain("malformed-private-input");
  });

  it("leaves explicit resource caching and development requests intact", async () => {
    const app = createApp(null);
    app.get("/api/v1/logo", async (_request, reply) => reply.header("cache-control", "public, max-age=31536000, immutable").send("image"));
    const response = await app.inject({ url: "/api/v1/logo", headers: { "x-linksense-client-build": old } });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toContain("immutable");
    expect(response.headers["x-linksense-build"]).toBeUndefined();
  });

  it("includes the build identity on hijacked event streams", async () => {
    const app = createApp();
    app.get("/api/v1/events", async (_request, reply) => {
      reply.hijack();
      reply.raw.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      reply.raw.end("data: test\n\n");
    });
    expect((await app.inject("/api/v1/events")).headers["x-linksense-build"]).toBe(current);
  });
});

const ownerId = "10000000-0000-4000-8000-000000000001";
const otherId = "10000000-0000-4000-8000-000000000002";
const conversationId = "20000000-0000-4000-8000-000000000001";
const resourceId = "30000000-0000-4000-8000-000000000001";
const conversationsPath = "/api/v1/conversations";
const taskPath = `${conversationsPath}/${conversationId}`;
const downloadPath = `${taskPath}/files/${resourceId}/download`;
const accountModelPath = "/api/v1/me/model-preference";

async function desktopCloudFixture() {
  const app = createApp();
  const config = testConfig();
  const owner = {
    id: ownerId, role: "user", email: "owner@example.test", status: "active",
    name: "Owner", preferredLocale: "en-US", authValidAfter: new Date(0), avatarObjectKey: null,
  } as const;
  const other = { ...owner, id: otherId, role: "admin", email: "other@example.test" } as const;
  const conversation = { id: conversationId, ownerId };
  const fileBytes = Buffer.from([0, 8, 128, 255]);
  const file = {
    filename: "artifact.bin", mimeType: "application/octet-stream",
    sizeBytes: BigInt(fileBytes.length), minioObjectKey: "artifact-object",
  };
  const prisma = {
    user: { findUnique: async ({ where }: { where: { id: string } }) => [owner, other].find((user) => user.id === where.id) },
    conversation: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; ownerId: string } }) =>
        where.id === conversationId && where.ownerId === ownerId ? conversation : null),
    },
    conversationFile: { findFirst: vi.fn(async () => file) },
  } as unknown as PrismaClient;
  await registerAuthentication(app, { jwtSecret: config.jwtSecret });
  await app.register(authenticationPlugin, { prisma });

  const conversations = new ConversationService(prisma, {} as never, {} as never, {} as never, {} as never, "", {} as never);
  const getObjectStream = vi.fn(async () => Readable.from([fileBytes]));
  const files = new FileService(prisma, conversations, {
    getObjectSize: async () => fileBytes.length,
    getObjectStream,
  } as never, { write: vi.fn(async () => undefined) } as never, config, {} as never, {} as never);
  const subscriber = Object.assign(new EventEmitter(), {
    connect: vi.fn(async () => undefined), subscribe: vi.fn(async () => undefined),
    unsubscribe: vi.fn(async () => undefined), quit: vi.fn(async () => undefined),
  });
  const duplicate = vi.fn(() => subscriber);
  const historyPage = vi.fn(async (_owner: string, _id: string, { afterSequence }: { afterSequence: bigint }) => ({
    items: [], next_cursor: null, confirmed_sequence: afterSequence,
  }));
  const updatePreference = vi.fn(async () => ({ configured: true }));
  const listAvailable = vi.fn(async () => []);
  const listApplications = vi.fn(async () => []);
  const distributionSummaries = vi.fn(async () => []);
  const createApplicationConversation = vi.fn(async (userId: string) => {
    if (userId !== ownerId) throw new AppError("APPLICATION_NOT_FOUND");
    return { id: conversationId };
  });
  const services = {
    config, conversations, files,
    applications: { list: listApplications, distributionSummaries },
    capabilities: { listAvailable },
    events: { assertOwner: conversations.assertOwner.bind(conversations), historyPage },
    redis: { duplicate },
    modelProviderSettings: { updatePreference },
  } as unknown as AppServices;
  await app.register(conversationRoutes, { prefix: conversationsPath, services });
  await app.register(fileRoutes, { prefix: conversationsPath, services });
  await app.register(sseRoutes, { prefix: conversationsPath, services });
  await app.register(async (resources) => {
    resources.addHook("preHandler", app.authenticate);
    await resources.register(applicationRoutes, {
      prefix: "/api/v1/applications", service: services.applications,
      usageAnalytics: services.usageAnalytics, createConversation: createApplicationConversation,
    });
    await resources.register(capabilityRoutes, { prefix: "/api/v1/capabilities", service: services.capabilities });
    await resources.register(marketplaceRoutes, { prefix: "/api/v1/marketplace", service: services.marketplace });
    await resources.register(knowledgeRoutes, {
      prefix: "/api/v1/knowledge-bases", service: {} as NonNullable<AppServices["knowledge"]>,
      creationCapability: { read: vi.fn(), assertReady: vi.fn() },
      getSearchCapability: vi.fn(), publicBaseUrl: config.publicBaseUrl,
    });
  });
  await app.register(automationRoutes, { prefix: "/api/v1/automations", services });
  await app.register(webSiteRoutes, { prefix: "/api/v1/web-sites", service: services.webSites, publicBaseUrl: config.publicBaseUrl });
  await app.register(desktopHandoffRoutes, {
    prefix: DESKTOP_HANDOFF_PATH, prisma, redis: services.redis, publicBaseUrl: config.publicBaseUrl,
  });
  await app.register(sensitiveDataRoutes, { service: {} as AppServices["sensitiveData"] });
  await app.register(meRoutes, {
    prefix: "/api/v1/me", service: services.users, modelProviderSettings: services.modelProviderSettings,
    authentication: {
      authenticate: app.authenticate, requireAdmin: app.requireAdmin,
      async getActor(request) {
        if (!request.authUser) throw new AppError("AUTH_REQUIRED");
        return request.authUser;
      },
    },
  });

  const sessionHeaders = (user: typeof owner | typeof other) => ({
    ...nativeHeaders,
    authorization: `Bearer ${app.jwt.sign({
      sub: user.id, role: user.role, email: user.email, auth_valid_after: user.authValidAfter.toISOString(),
    })}`,
  });
  return {
    app, ownerHeaders: sessionHeaders(owner), otherHeaders: sessionHeaders(other),
    subscriber, duplicate, historyPage, fileBytes, getObjectStream, updatePreference, listAvailable,
    listApplications, distributionSummaries, createApplicationConversation,
  };
}

describe("Desktop cloud access through the registered API", () => {
  it("lists, checks installation and starts applications with the authenticated desktop identity", async () => {
    const { app, ownerHeaders, otherHeaders, listApplications, distributionSummaries, createApplicationConversation } = await desktopCloudFixture();
    const url = "/api/v1/applications";
    const list = await app.inject({ url: `${url}?scope=all&limit=200`, headers: ownerHeaders });
    expect(list.statusCode).toBe(200);
    expect(listApplications).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: ownerId }), { scope: "all", limit: 200 });
    expect((await app.inject({ url: `${url}/distribution`, headers: ownerHeaders })).statusCode).toBe(200);
    expect(distributionSummaries).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: ownerId }));
    const launch = { method: "POST", url: `${url}/${resourceId}/conversations`, payload: { channel: "direct" } } as const;
    const response = await app.inject({ ...launch, headers: ownerHeaders });
    expect(response.statusCode).toBe(201);
    expect(response.json().data).toEqual({ conversation_id: conversationId });
    expect(createApplicationConversation).toHaveBeenCalledExactlyOnceWith(ownerId, { id: resourceId, channel: "direct" });
    const denied = await app.inject({ ...launch, headers: otherHeaders });
    expect(denied.statusCode).toBe(404);
    expect(denied.json().error_code).toBe("APPLICATION_NOT_FOUND");
  });

  it("fetches available skills for the authenticated desktop account independently of the Web revision", async () => {
    const { app, ownerHeaders, listAvailable } = await desktopCloudFixture();
    const response = await app.inject({ url: "/api/v1/capabilities?view=available&type=skill", headers: ownerHeaders });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.items).toEqual([]);
    expect(listAvailable).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: ownerId }));
  });

  it("negotiates only the selected methods and still authenticates every admitted route", async () => {
    const { app } = await desktopCloudFixture();
    const pending = `${taskPath}/pending-requests`;
    const device = `${DESKTOP_HANDOFF_PATH}/devices/${resourceId}`;
    for (const [method, url] of [
      ["GET", conversationsPath], ["POST", conversationsPath], ["GET", taskPath], ["PATCH", taskPath],
      ["GET", `${taskPath}/events`], ["GET", `${taskPath}/sources`], ["GET", `${taskPath}/sensitive-data`],
      ["GET", `${taskPath}/model-preference`], ["PUT", `${taskPath}/model-preference`],
      ["POST", `${taskPath}/turns`], ["POST", `${taskPath}/turns/${resourceId}/interrupt`],
      ["POST", `${taskPath}/turns/${resourceId}/steer`], ["GET", pending], ["POST", pending],
      ["PUT", `${pending}/order`], ["DELETE", `${pending}/${resourceId}`],
      ["POST", `${pending}/${resourceId}/start`], ["POST", `${pending}/${resourceId}/steer`],
      ["POST", `${pending}/${resourceId}/restore-input`],
      ["POST", `${taskPath}/user-input-requests/${resourceId}/respond`],
      ["POST", `${taskPath}/plan-reviews/${resourceId}/actions`],
      ["GET", downloadPath], ["PUT", accountModelPath],
      ["POST", `${taskPath}/attachments`], ["DELETE", `${taskPath}/attachments/${resourceId}`],
      ["GET", `${taskPath}/files/${resourceId}/content`], ["GET", `${taskPath}/attachments/${resourceId}/content`],
      ["GET", "/api/v1/capabilities"], ["PATCH", `/api/v1/capabilities/${resourceId}/preference`],
      ["GET", "/api/v1/applications"], ["GET", "/api/v1/applications/distribution"],
      ["POST", `/api/v1/applications/${resourceId}/conversations`],
      ["DELETE", `/api/v1/capabilities/${resourceId}`], ["GET", "/api/v1/marketplace"],
      ["POST", `/api/v1/marketplace/${resourceId}/install`], ["POST", `/api/v1/marketplace/${resourceId}/update`],
      ["GET", "/api/v1/knowledge-bases"], ["GET", "/api/v1/knowledge-bases/search-capability"],
      ["GET", `/api/v1/knowledge-bases/${resourceId}`], ["DELETE", `/api/v1/knowledge-bases/${resourceId}`],
      ["POST", `/api/v1/knowledge-bases/${resourceId}/archive`], ["POST", `/api/v1/knowledge-bases/${resourceId}/restore`],
      ["GET", "/api/v1/automations"], ["PATCH", `/api/v1/automations/${resourceId}`],
      ["DELETE", `/api/v1/automations/${resourceId}`], ["POST", `/api/v1/automations/${resourceId}/run`],
      ["GET", "/api/v1/web-sites"], ["PATCH", `/api/v1/web-sites/${resourceId}`],
      ["DELETE", `/api/v1/web-sites/${resourceId}`], ["POST", `${DESKTOP_HANDOFF_PATH}/devices`],
      ["DELETE", device], ["PUT", `${device}/tasks/${conversationId}`],
      ["DELETE", `${device}/tasks/${conversationId}`], ["GET", `${device}/commands`],
      ["POST", `${device}/commands/${conversationId}/receipt`],
    ] as const) {
      const result = await app.inject({ method, url, headers: nativeHeaders });
      expect(result.statusCode, `${method} ${url}`).toBe(401);
      expect(result.json().error_code).toBe("AUTH_REQUIRED");
      expect(result.headers["x-linksense-desktop-protocol"]).toBe("1");
    }
    for (const [method, url, headers] of [
      ["POST", downloadPath, nativeHeaders],
      ["GET", `${DESKTOP_HANDOFF_PATH}/tasks`, nativeHeaders],
      ["POST", `${DESKTOP_HANDOFF_PATH}/tasks/${resourceId}/messages`, nativeHeaders],
      ["POST", "/api/v1/automations", nativeHeaders],
      ["GET", "/api/v1/applications/catalog", nativeHeaders],
      ["POST", `/api/v1/applications/${resourceId}/interactive-runtime-token`, nativeHeaders],
      ["PATCH", `/api/v1/applications/${resourceId}`, nativeHeaders],
      ["GET", "/api/v1/applications", { ...nativeHeaders, origin: "https://example.test" }],
      ["POST", `/api/v1/applications/${resourceId}/conversations`, { ...nativeHeaders, "sec-fetch-site": "same-origin" }],
      ["POST", "/api/v1/web-sites", nativeHeaders],
      ["PATCH", `/api/v1/knowledge-bases/${resourceId}`, nativeHeaders],
      ["GET", `/api/v1/knowledge-bases/${resourceId}/documents`, nativeHeaders],
      ["POST", `${taskPath}/share`, nativeHeaders],
      ["PUT", `${taskPath}/sensitive-data`, nativeHeaders],
      ["HEAD", `${taskPath}/events`, nativeHeaders],
      ["GET", taskPath, { ...nativeHeaders, origin: "https://example.test" }],
    ] as const) {
      const result = await app.inject({ method, url, headers });
      expect(result.statusCode, `${method} ${url}`).toBe(409);
      expect(result.headers["x-linksense-desktop-protocol"]).toBeUndefined();
      expect(result.headers["x-linksense-build"]).toBe(current);
    }
  });

  it("keeps history, streaming, interrupt and artifact bytes inaccessible to another authenticated account", async () => {
    const { app, otherHeaders, ownerHeaders, duplicate, getObjectStream, fileBytes, updatePreference } = await desktopCloudFixture();
    for (const [method, url] of [
      ["GET", taskPath], ["GET", `${taskPath}/events`], ["GET", downloadPath],
      ["POST", `${taskPath}/turns/${resourceId}/interrupt`],
    ] as const) {
      const response = await app.inject({ method, url, headers: otherHeaders });
      expect(response.statusCode, `${method} ${url}`).toBe(404);
      expect(response.json().error_code).toBe("CONVERSATION_NOT_FOUND");
      expect(response.headers["x-linksense-desktop-protocol"]).toBe("1");
    }
    expect(duplicate).not.toHaveBeenCalled();
    expect(getObjectStream).not.toHaveBeenCalled();

    const artifact = await app.inject({ url: downloadPath, headers: ownerHeaders });
    expect(artifact.statusCode).toBe(200);
    expect(artifact.headers["x-linksense-desktop-protocol"]).toBe("1");
    expect(artifact.headers["content-disposition"]).toMatch(/^attachment;/u);
    expect(artifact.rawPayload).toEqual(fileBytes);

    const payload = { selected_model: "test-model", selected_reasoning_effort: "medium" };
    const preference = await app.inject({ method: "PUT", url: accountModelPath, headers: ownerHeaders, payload });
    expect(preference.statusCode).toBe(200);
    expect(updatePreference).toHaveBeenCalledExactlyOnceWith(ownerId, payload, expect.any(Object));
  });

  it("negotiates a real hijacked SSE response and replays from the owner's reconnect cursor", async () => {
    const { app, ownerHeaders, historyPage, subscriber } = await desktopCloudFixture();
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const controller = new AbortController();
    try {
      const response = await fetch(`${origin}${taskPath}/events?last_event_id=${conversationId}:31`, {
        headers: { ...ownerHeaders, "last-event-id": `${conversationId}:42` },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2_000)]),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      expect(response.headers.get("x-linksense-desktop-protocol")).toBe("1");
      expect(response.headers.has("x-linksense-build")).toBe(false);
      await vi.waitFor(() => expect(historyPage).toHaveBeenCalledExactlyOnceWith(ownerId, conversationId, {
        afterSequence: 42n, limit: 250,
      }));
    } finally {
      controller.abort();
    }
    await vi.waitFor(() => expect(subscriber.quit).toHaveBeenCalledOnce());
  });
});

describe("immutable application build metadata", () => {
  it("requires valid baked metadata in production and no metadata for hot reload", async () => {
    const directory = await mkdtemp(join(tmpdir(), "linksense-build-test-"));
    directories.push(directory);
    const url = pathToFileURL(join(directory, "build-info.json"));
    expect(readRuntimeBuildId("development", url)).toBeNull();
    expect(() => readRuntimeBuildId("production", url)).toThrow();
    await writeFile(url, JSON.stringify({ build_id: current }));
    expect(readRuntimeBuildId("production", url)).toBe(current);
    await writeFile(url, JSON.stringify({ build_id: "latest" }));
    expect(() => readRuntimeBuildId("production", url)).toThrow();
  });

  it("verifies the served web build and rejects incomplete or mixed deployments", async () => {
    const fetchManifest = vi.fn<typeof fetch>();
    fetchManifest.mockResolvedValueOnce(Response.json({ build_id: current }));
    await expect(verifyWebBuild(current, "https://web.example.test/build-info.json", fetchManifest)).resolves.toBeUndefined();
    expect(fetchManifest).toHaveBeenCalledWith(expect.any(String), { cache: "no-store", signal: expect.any(AbortSignal) });
    for (const response of [Response.json({ build_id: old }), Response.json({}), new Response("maintenance", { status: 503 })]) {
      fetchManifest.mockResolvedValueOnce(response);
      await expect(verifyWebBuild(current, "https://web.example.test/build-info.json", fetchManifest)).rejects.toThrow();
    }
  });
});
