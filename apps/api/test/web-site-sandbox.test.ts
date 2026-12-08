import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerPublicAppGateway } from "../src/modules/web-site-backends/sandbox-gateway.js";
import { registerWebSiteBackendGateway } from "../src/modules/web-site-backends/gateway.js";
import { WebSiteVisitorSessions } from "../src/modules/web-site-backends/visitor-sessions.js";
import { publicWebSiteRoutes } from "../src/modules/web-sites/routes.js";
import { registerResponseSecurityHeaders } from "../src/app.js";
import { AppError } from "../src/lib/errors.js";
import { sendAppError } from "../src/lib/http.js";
import { hashPassword } from "../src/lib/password.js";
import { sha256 } from "../src/lib/crypto.js";
import { backendFixture, backendId } from "./web-site-backends.fixture.js";
import { ownerId, taskId, siteId } from "./web-sites.fixture.js";
import { testConfig } from "./test-config.js";

function visitorRedisFixture() {
  const values = new Map<string, string>();
  const redis = {
    get: vi.fn(async (key: string) => values.get(key) ?? null),
    eval: vi.fn(async (script: string, _count: number, key: string, ...args: unknown[]) => {
      if (script.includes("INCR")) {
        const count = Number(values.get(key) ?? 0) + 1;
        values.set(key, String(count)); return script.includes("PTTL") ? [count, 60_000] : count;
      }
      if ((values.get(key) ?? "") !== args[0]) return 0;
      values.set(key, String(args[1])); return 1;
    }),
  };
  return { values, redis };
}
const apps: Array<ReturnType<typeof Fastify>> = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
function setup(trustProxy = false) {
  const fixture = backendFixture();
  fixture.row.runtimeMode = "sandbox";
  const redis = visitorRedisFixture();
  const sessions = new WebSiteVisitorSessions(redis.redis, fixture.config);
  const app = Fastify({ trustProxy });
  apps.push(app);
  const unlockLimits = {
    incrementIp: vi.fn(async () => ({ current: 1, ttl: 60_000 })),
    takeSite: vi.fn(async () => true),
  };
  registerPublicAppGateway(app, fixture.service, fixture.sites, sessions, fixture.config);
  registerWebSiteBackendGateway(app, fixture.service, fixture.sites, {
    accessSecret: fixture.config.jwtSecret, unlockLimits,
  });
  registerResponseSecurityHeaders(app);
  app.register(publicWebSiteRoutes, {
    prefix: "/web", service: fixture.sites, publicBaseUrl: fixture.config.publicBaseUrl,
    accessSecret: fixture.config.jwtSecret, unlockLimits,
  });
  app.setErrorHandler((error, request, reply) => sendAppError(reply, request, error));
  const host = new URL(fixture.config.publicBaseUrl).host;
  const url = `/app/${fixture.row.hostLabel}`;
  const open = async (cookie?: string) => {
    const response = await app.inject({ url, headers: { host, ...(cookie ? { cookie } : {}) } });
    expect(response.statusCode).toBe(200);
    const match = /<script type="application\/json" id="app-config">(.*?)<\/script>/u.exec(response.body);
    const packet = JSON.parse(match![1]!) as { capability: string; path: string };
    return { response, packet, cookie: cookie ?? String(response.headers["set-cookie"]).split(";")[0]! };
  };
  const rpc = async (access: Awaited<ReturnType<typeof open>>, input: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: "POST", url: `${url}/_rpc`, payload: JSON.stringify(input),
      headers: { host, cookie: access.cookie, origin: new URL(fixture.config.publicBaseUrl).origin,
        "x-linksense-app-capability": access.packet.capability, "content-type": "application/json", ...headers } });
  return { ...fixture, ...redis, sessions, app, host, url, open, rpc, unlockLimits };
}

describe("same-host public dynamic applications", () => {
  it("serves a static application's stable address without preparing a backend or visitor session", async () => {
    const f = setup();
    delete f.site.row.site.backendId;
    const response = await f.app.inject({ url: `/app/s/${siteId}`, headers: { host: f.host } });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain(`src="/web/sample/_releases/${f.site.row.release.id}/index.html"`);
    expect(response.body).not.toContain("allow-same-origin");
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect(response.body).toContain('sandbox="allow-scripts allow-modals allow-downloads allow-forms"');
    expect(f.store.publicBinding).not.toHaveBeenCalled();
    expect(f.store.reserve).not.toHaveBeenCalled();
    expect(f.fetcher).not.toHaveBeenCalled();
    expect((await f.app.inject({ url: `/app/id/${siteId}`, headers: { host: f.host } })).statusCode).toBe(404);
    expect((await f.app.inject({ url: `/app/s/${siteId}/_rpc`, method: "POST", headers: { host: f.host } })).statusCode).toBe(404);
  });

  it("allows both static addresses in third-party iframes while keeping released code sandboxed", async () => {
    const f = setup();
    delete f.site.row.site.backendId;
    const headers = { host: f.host, "sec-fetch-dest": "iframe", "sec-fetch-site": "cross-site" };
    const stable = await f.app.inject({ url: `/app/s/${siteId}`, headers });
    const slug = await f.app.inject({ url: "/app/s/sample", headers });
    for (const response of [stable, slug]) {
      expect(response.statusCode).toBe(200);
      expect(response.headers["x-frame-options"]).toBeUndefined();
      expect(response.headers["content-security-policy"]).not.toContain("frame-ancestors");
      expect(response.body).toContain('sandbox="allow-scripts allow-modals allow-downloads allow-forms"');
      expect(response.body).not.toContain("allow-same-origin");
    }
    expect(slug.body).toBe(stable.body);
    expect(f.site.store.publicSite).toHaveBeenCalledWith("sample");
    expect(f.site.store.publicSiteById).toHaveBeenCalledWith(siteId);
  });

  it("unlocks a static application from a third-party frame and loads its release without iframe cookies", async () => {
    const f = setup();
    delete f.site.row.site.backendId;
    f.site.row.site.passcodeHash = await hashPassword("sunrise");
    const url = `/app/s/${siteId}?view=today`;
    const headers = { host: f.host, "sec-fetch-dest": "iframe", "sec-fetch-site": "cross-site" };
    const gate = await f.app.inject({ url, headers });
    expect(gate.statusCode).toBe(401);
    expect(gate.headers["x-frame-options"]).toBeUndefined();
    expect(gate.headers["content-security-policy"]).not.toContain("frame-ancestors");
    expect(gate.body).toContain(`action="/web/_unlock/${siteId}"`);

    const unlock = (passcode: string) => f.app.inject({
      method: "POST", url: `/web/_unlock/${siteId}`, payload: new URLSearchParams({ passcode, next: url }).toString(),
      headers: { ...headers, origin: "null", "content-type": "application/x-www-form-urlencoded" },
    });
    const incorrect = await unlock("incorrect");
    expect(incorrect.statusCode).toBe(401);
    expect(incorrect.headers["x-frame-options"]).toBeUndefined();
    expect(incorrect.headers["content-security-policy"]).not.toContain("frame-ancestors");
    expect(incorrect.headers["set-cookie"]).toBeUndefined();
    expect(incorrect.body).toContain('role="alert"');
    expect(incorrect.body).toContain(`name="next" value="${url}"`);

    const unlocked = await unlock("sunrise");
    expect(unlocked.statusCode).toBe(303);
    expect(unlocked.headers.location).toBe(url);
    const setCookie = String(unlocked.headers["set-cookie"]);
    expect(setCookie).toMatch(/^__Host-linksense_site_access_/u);
    expect(setCookie).toContain("SameSite=None; Secure; Partitioned");
    const shell = await f.app.inject({ url, headers: { ...headers, cookie: setCookie.split(";")[0] } });
    expect(shell.statusCode).toBe(200);
    expect(shell.headers["x-frame-options"]).toBeUndefined();
    const release = /src="([^"]+)"/u.exec(shell.body)?.[1];
    if (!release) throw new Error("Missing release iframe");
    const document = await f.app.inject({ url: release, headers });
    expect(document.statusCode).toBe(200);
    expect(document.headers["content-security-policy"]).toContain("sandbox");
    expect(document.headers["x-frame-options"]).toBeUndefined();
  });

  it("rejects unknown and malformed slug addresses", async () => {
    const f = setup();
    delete f.site.row.site.backendId;
    f.site.store.publicSite.mockRejectedValueOnce(new AppError("WEB_SITE_NOT_FOUND"));
    expect((await f.app.inject({ url: "/app/s/unknown-slug", headers: { host: f.host } })).statusCode).toBe(404);
    expect((await f.app.inject({ url: "/app/s/Bad_Slug", headers: { host: f.host } })).statusCode).toBe(404);
    expect(f.site.store.publicSiteById).not.toHaveBeenCalled();
  });

  it("returns the branded LinkSense 404 page for a missing site address opened as a document", async () => {
    const f = setup();
    delete f.site.row.site.backendId;
    f.site.store.publicSite.mockRejectedValueOnce(new AppError("WEB_SITE_NOT_FOUND"));
    const response = await f.app.inject({
      url: "/app/s/water-reminde",
      headers: { host: f.host, accept: "text/html,application/xhtml+xml", "sec-fetch-dest": "document" },
    });
    expect(response.statusCode).toBe(404);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.headers["content-security-policy"]).toContain("sandbox");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain("LinkSense");
    expect(response.body).toContain("404");
    // RPC and non-document requests keep the JSON error.
    const rpc = await f.app.inject({
      url: "/app/s/missing/_rpc", method: "POST", payload: {},
      headers: { host: f.host, accept: "text/html", "content-type": "application/json" },
    });
    expect(rpc.headers["content-type"]).toContain("application/json");
    expect(rpc.body).not.toContain("LinkSense");
  });

  it("keeps a dynamic application's stable address and sessions after renaming its backend alias", async () => {
    const f = setup();
    const stable = `/app/s/${siteId}`;
    const first = await f.app.inject({ url: stable, headers: { host: f.host } });
    expect(first.statusCode).toBe(200);
    const packet = JSON.parse(/id="app-config">(.*?)<\/script>/u.exec(first.body)![1]!) as { capability: string; endpoint: string };
    expect(packet.endpoint).toBe(`${stable}/_rpc`);
    await f.service.prepare(ownerId, taskId, f.row.name, backendId, "renamed-water");
    const alias = await f.app.inject({ url: `${f.url}?view=today`, headers: { host: f.host } });
    expect(alias.statusCode).toBe(302);
    expect(alias.headers.location).toBe(`${stable}?view=today`);
    const response = await f.app.inject({ method: "POST", url: `${stable}/_rpc`, payload: { path: "/account", method: "GET" },
      headers: { host: f.host, cookie: String(first.headers["set-cookie"]).split(";")[0]!,
        origin: f.config.publicBaseUrl, "x-linksense-app-capability": packet.capability } });
    expect(response.statusCode).toBe(200);
    f.disable();
    expect((await f.app.inject({ url: stable, headers: { host: f.host } })).statusCode).toBe(404);
    expect((await f.app.inject({ url: f.url, headers: { host: f.host } })).statusCode).toBe(404);
  });

  it("rejects stable-address requests with a mismatched backend binding, host or embedded destination", async () => {
    const f = setup(), url = `/app/s/${siteId}`;
    expect((await f.app.inject({ url, headers: { host: "evil.example.test" } })).statusCode).toBe(404);
    expect((await f.app.inject({ url, headers: { host: f.host, "sec-fetch-dest": "iframe" } })).statusCode).toBe(403);
    vi.spyOn(f.store, "publicBinding").mockResolvedValueOnce({ backend: f.row, siteId: "40000000-0000-4000-8000-000000000002", passcodeHash: null });
    expect((await f.app.inject({ url, headers: { host: f.host } })).statusCode).toBe(404);
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("requires only Appwrite credentials, while keeping an absent backend disabled", () => {
    expect(testConfig().appwrite).toBeNull();
    const config = testConfig({ LINKSENSE_APPWRITE_ENDPOINT: "http://backend.internal/v1",
      LINKSENSE_APPWRITE_ADMIN_EMAIL: "operator@example.test", LINKSENSE_APPWRITE_ADMIN_PASSWORD: "test-password" });
    expect(config.appwrite?.appsBaseUrl).toBeNull();
  });
  it("prepares sandbox addresses with no public application domain while retaining legacy mode", async () => {
    const f = backendFixture(null);
    f.row.runtimeMode = "sandbox";
    expect((await f.service.inspect(ownerId, backendId)).url).toBe(`${f.config.publicBaseUrl}/app/${f.row.hostLabel}`);
    expect(f.service.matchHost("alpha.example.test")).toBeUndefined();
    expect(f.service.isAppHost("alpha.example.test")).toBe(false);
    f.row.runtimeMode = null;
    await expect(f.service.inspect(ownerId, backendId)).rejects.toMatchObject({ code: "WEB_SITE_BACKEND_NOT_CONFIGURED" });
  });
  it("serves a trusted unembeddable shell, with only opaque untrusted code in its iframe", async () => {
    const f = setup(), access = await f.open();
    expect(access.response.body).toContain('sandbox="allow-scripts allow-downloads allow-forms"');
    expect(access.response.body).not.toContain("allow-same-origin");
    expect(access.response.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(access.response.headers["content-security-policy"]).toContain("script-src 'sha256-");
    expect(access.packet.path).toContain("/web/");
    expect(access.response.headers["content-security-policy"]).toContain(
      `frame-src ${f.config.publicBaseUrl}${access.packet.path.slice(0, access.packet.path.lastIndexOf("/") + 1)}`,
    );
    expect(access.response.headers["set-cookie"]).toContain("HttpOnly; SameSite=Lax");
    expect((await f.app.inject({ url: f.url, headers: { host: f.host, "sec-fetch-dest": "iframe" } })).statusCode).toBe(403);
    expect((await f.app.inject({ url: f.url, headers: { host: "evil.example.test" } })).statusCode).toBe(404);
    expect(await f.service.inspect(ownerId, backendId)).toMatchObject({
      runtime_mode: "sandbox", url: `${f.config.publicBaseUrl}${f.url}`, sdk_url: `${f.config.publicBaseUrl}/app/_sdk/v1.js`,
    });
  });
  it("keeps visitor sessions encrypted on the server, restores them after reload and strips platform credentials", async () => {
    const f = setup(), access = await f.open();
    f.fetcher.mockResolvedValueOnce(Response.json({ $id: "visitor", secret: "private-session", providerAccessToken: "private-oauth" },
      { status: 201, headers: { "set-cookie": "a_session_ls-test-project=private-session; Path=/" } }));
    const login = await f.rpc(access, { path: "/account/sessions/email", method: "POST",
      body: { email: "visitor@example.test", password: "test-password" } }, { authorization: "Bearer platform-token", "x-appwrite-key": "injected" });
    expect(login.statusCode).toBe(201);
    expect(login.json()).toEqual({ $id: "visitor" });
    expect(login.headers["set-cookie"]).toBeUndefined();
    expect([...f.values.values()].join(" ")).not.toContain("private-session");
    const reloaded = await f.open(access.cookie);
    await f.rpc(reloaded, { path: "/account", method: "GET" });
    const headers = new Headers(f.fetcher.mock.calls.at(-1)?.[1]?.headers);
    expect(headers.get("cookie")).toBe("a_session_ls-test-project=private-session");
    expect(headers.get("x-appwrite-project")).toBe(f.row.projectId);
    expect(headers.has("authorization")).toBe(false);
    expect(headers.has("x-appwrite-key")).toBe(false);
    expect(headers.has("x-appwrite-session")).toBe(false);
    f.fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect((await f.rpc(reloaded, { path: "/account/sessions/current", method: "DELETE" })).statusCode).toBe(204);
    await f.rpc(reloaded, { path: "/account", method: "GET" });
    expect(new Headers(f.fetcher.mock.calls.at(-1)?.[1]?.headers).has("cookie")).toBe(false);
  });
  it.each(["null", "https://evil.example.test", ""])("rejects CSRF origin %s before contacting Appwrite", async origin => {
    const f = setup(), access = await f.open();
    expect((await f.rpc(access, { path: "/account", method: "GET" }, { origin })).statusCode).toBe(403);
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("rejects missing, forged, other-visitor, other-app and old-site capabilities without charging the backend quota", async () => {
    const f = setup(), access = await f.open(), other = await f.open();
    for (const capability of ["", "forged", other.packet.capability,
      f.sessions.capability("70000000-0000-4000-8000-000000000001", siteId, access.cookie.split("=")[1]!),
      f.sessions.capability(backendId, "70000000-0000-4000-8000-000000000002", access.cookie.split("=")[1]!)]) {
      expect((await f.rpc(access, { path: "/account", method: "GET" },
        { "x-linksense-app-capability": capability })).statusCode).toBe(403);
    }
    expect([...f.values.values()]).toEqual(["5"]);
    expect([...f.values.keys()].every(key => key.startsWith("linksense:public-app:ingress-rate:"))).toBe(true);
    expect(f.redis.get).not.toHaveBeenCalled();
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("requires a newly configured passcode even with a previously valid RPC capability", async () => {
    const f = setup(), access = await f.open();
    f.site.row.site.passcodeHash = "configured-passcode-hash";

    const response = await f.rpc(access, { path: "/account", method: "GET" });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error_code: "AUTH_REQUIRED" });
    expect([...f.values.keys()]).toEqual([expect.stringMatching(/^linksense:public-app:ingress-rate:/u)]);
    expect(f.redis.get).not.toHaveBeenCalled();
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("rejects authorized RPCs over the IP ingress quota before resolving an alias, loading sessions or forwarding", async () => {
    const f = setup(), access = await f.open();
    vi.mocked(f.store.byHostLabel).mockClear();
    vi.mocked(f.store.publicBinding).mockClear();
    f.redis.eval.mockResolvedValueOnce([1801, 30_000]);
    const response = await f.rpc(access, { path: "/account", method: "GET" });
    expect(response.statusCode).toBe(429);
    expect(response.json()).toMatchObject({ error_code: "APPLICATION_EXTERNAL_RATE_LIMITED" });
    expect(f.redis.eval).toHaveBeenCalledTimes(1);
    expect(f.store.byHostLabel).not.toHaveBeenCalled();
    expect(f.store.publicBinding).not.toHaveBeenCalled();
    expect(f.redis.get).not.toHaveBeenCalled();
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("rejects authorized RPCs over the backend quota before loading sessions or forwarding", async () => {
    const f = setup(), access = await f.open();
    f.redis.eval.mockResolvedValueOnce([1, 60_000]).mockResolvedValueOnce(181);

    const response = await f.rpc(access, { path: "/account", method: "GET" });

    expect(response.statusCode).toBe(429);
    expect(response.json()).toMatchObject({ error_code: "APPLICATION_EXTERNAL_RATE_LIMITED" });
    expect(f.redis.eval.mock.calls.map(([, , key]) => key)).toEqual([
      expect.stringMatching(/^linksense:public-app:ingress-rate:/u),
      expect.stringMatching(/^linksense:public-app:rate:/u),
    ]);
    expect(f.redis.get).not.toHaveBeenCalled();
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it.each([
    { address: `/app/s/${siteId}`, method: "POST", suffix: "/_rpc" },
    { address: "/app/s/sample", method: "GET", suffix: "/_rpc?view=today" },
    { address: undefined, method: "OPTIONS", suffix: "/_rpc/upload/images/unique()" },
  ] as const)("limits an anonymous $method $suffix request before resolving the site or backend", async ({ address, method, suffix }) => {
    const f = setup();
    if (!address) {
      await f.service.prepare(ownerId, taskId, f.row.name, backendId, "renamed-water");
      vi.mocked(f.store.findByHostLabel).mockClear();
    }
    f.redis.eval.mockResolvedValueOnce([1801, 30_000]);

    const response = await f.app.inject({ method, url: `${address ?? f.url}${suffix}`, headers: { host: f.host } });

    expect(response.statusCode).toBe(429);
    expect(response.json()).toMatchObject({ error_code: "APPLICATION_EXTERNAL_RATE_LIMITED" });
    expect(f.site.store.publicSite).not.toHaveBeenCalled();
    expect(f.store.byHostLabel).not.toHaveBeenCalled();
    expect(f.store.findByHostLabel).not.toHaveBeenCalled();
    expect(f.store.publicBindingForSite).not.toHaveBeenCalled();
    expect(f.store.publicBinding).not.toHaveBeenCalled();
    expect(f.redis.get).not.toHaveBeenCalled();
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("shares one IP ingress budget across the stable address, slug and retired backend alias", async () => {
    const f = setup();
    await f.service.prepare(ownerId, taskId, f.row.name, backendId, "renamed-water");
    const request = (address: string, remoteAddress: string) => f.app.inject({
      method: "POST", url: `${address}/_rpc`, remoteAddress, headers: { host: f.host },
    });

    expect((await request(`/app/s/${siteId}`, "192.0.2.1")).statusCode).toBe(403);
    const [ingressKey] = f.values.keys();
    expect(ingressKey).toMatch(/^linksense:public-app:ingress-rate:/u);
    f.values.set(ingressKey!, "1799");

    expect((await request("/app/s/sample", "::ffff:192.0.2.1")).statusCode).toBe(403);
    expect((await request(f.url, "192.0.2.1")).statusCode).toBe(429);
    expect((await request(f.url, "192.0.2.2")).statusCode).toBe(403);
    expect(f.values.get(ingressKey!)).toBe("1801");
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("uses the address recorded by the gateway for the ingress quota", async () => {
    const f = setup(true);
    const request = (forwardedFor: string) => f.app.inject({
      method: "POST", url: `/app/s/${siteId}/_rpc`, remoteAddress: "192.0.2.100",
      headers: { host: f.host, "x-forwarded-for": forwardedFor },
    });

    expect((await request("192.0.2.1")).statusCode).toBe(403);
    const [ingressKey] = f.values.keys();
    f.values.set(ingressKey!, "1800");

    expect((await request("192.0.2.1")).statusCode).toBe(429);
    expect((await request("192.0.2.2")).statusCode).toBe(403);
    expect(f.values.get(ingressKey!)).toBe("1801");
  });
  it("falls back to the socket address when the forwarded value is not an IP address", async () => {
    const f = setup(true);
    const response = await f.app.inject({
      method: "POST", url: `/app/s/${siteId}/_rpc`, remoteAddress: "192.0.2.100",
      headers: { host: f.host, "x-forwarded-for": "unknown" },
    });
    expect(response.statusCode).toBe(403);
    expect([...f.values.keys()]).toEqual([`linksense:public-app:ingress-rate:${sha256("192.0.2.100")}`]);
  });
  it.each(["ingress", "backend"] as const)("returns a localized 503 when the %s quota is unavailable", async quota => {
    const f = setup(), access = await f.open();
    if (quota === "backend") f.redis.eval.mockResolvedValueOnce([1, 60_000]);
    f.redis.eval.mockRejectedValueOnce(new Error("private Redis detail"));

    const response = await f.app.inject({
      method: "POST", url: `/app/s/${siteId}/_rpc`,
      headers: { host: f.host, cookie: access.cookie, origin: f.config.publicBaseUrl, "accept-language": "en-US",
        "x-linksense-app-capability": access.packet.capability },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      error_code: "SERVICE_TEMPORARILY_UNAVAILABLE",
      message: "The system is temporarily unavailable. Please try again shortly.",
    });
    expect(response.body).not.toContain("private Redis detail");
    expect(f.store.publicBindingForSite).toHaveBeenCalledTimes(quota === "backend" ? 1 : 0);
    expect(f.redis.get).not.toHaveBeenCalled();
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("skips the ingress quota on requests outside the same-host RPC routes", async () => {
    const f = setup();
    f.app.get("/health/live", () => ({ available: true }));
    f.app.get("/api/v1/web-sites", () => ({ sites: [] }));

    await f.open();
    expect((await f.app.inject({ url: "/health/live", headers: { host: f.host } })).statusCode).toBe(200);
    expect((await f.app.inject({ url: "/api/v1/web-sites", headers: { host: f.host } })).statusCode).toBe(200);
    expect((await f.app.inject({ url: "/app/_sdk/v1.js", headers: { host: f.host } })).statusCode).toBe(200);
    expect((await f.app.inject({
      method: "POST", url: `/app/s/${siteId}/_rpc`, headers: { host: "other.example.test" },
    })).statusCode).toBe(404);
    expect((await f.app.inject({
      method: "POST", url: `/app/s/${siteId}/_rpc/upload/missing`, headers: { host: f.host },
    })).statusCode).toBe(404);

    expect(f.redis.eval).not.toHaveBeenCalled();
    expect(f.unlockLimits.incrementIp).not.toHaveBeenCalled();
    expect(f.unlockLimits.takeSite).not.toHaveBeenCalled();
  });
  it("does not serialize an application name as executable shell markup", async () => {
    const f = setup();
    f.site.row.site.name = '</title><script>alert("injected")</script>';
    const access = await f.open();
    expect(access.response.body).not.toContain('</title><script>alert("injected")');
    expect(access.response.body).toContain("&lt;/title&gt;");
  });
  it.each([
    "/project/keys", "/account/jwts", "/account/tokens/email", "/account/sessions",
    "/account?project=another-app", "/account?jwt=secret", "/../account", "/%2e%2e/account",
    "//evil.example.test/account", "/tablesdb/another/tables/data/rows?project=another",
  ])("rejects privileged paths and alternate routing: %s", async path => {
    const f = setup(), access = await f.open();
    expect((await f.rpc(access, { path, method: "POST" })).statusCode).not.toBe(200);
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it.each([{ project: "another-app" }, { mode: "admin" }])(
    "rejects Appwrite routing overrides in a JSON body: %j", async fields => {
      const f = setup(), access = await f.open();
      expect((await f.rpc(access, { path: "/tablesdb/app/tables/notes/rows", method: "POST",
        body: { rowId: "unique()", data: { text: "a note" }, ...fields } })).statusCode).toBe(403);
      expect(f.fetcher).not.toHaveBeenCalled();
    },
  );
  it("allows reserved field names inside app data and encoded characters in native queries", async () => {
    const f = setup(), access = await f.open();
    const data = { project: "business project", mode: "business mode" };
    expect((await f.rpc(access, { path: "/tablesdb/app/tables/notes/rows", method: "POST",
      body: { rowId: "unique()", data } })).statusCode).toBe(200);
    const query = new URLSearchParams({ "queries[]": JSON.stringify({ method: "search", attribute: "text", values: ["a/b"] }) });
    expect((await f.rpc(access, { path: `/tablesdb/app/tables/notes/rows?${query}`, method: "GET" })).statusCode).toBe(200);
    expect(JSON.parse(String(f.fetcher.mock.calls[0]?.[1]?.body)).data).toEqual(data);
  });
  it("cannot execute the sandbox app as unsandboxed content on its former possible subdomain", async () => {
    const f = setup();
    expect((await f.app.inject({ url: "/", headers: { host: `${f.row.hostLabel}.apps.example.net` } })).statusCode).toBe(404);
  });
  it("uploads a real multipart file with only the pinned visitor identity", async () => {
    const f = setup(), access = await f.open();
    const result = await f.app.inject({ method: "POST", url: `${f.url}/_rpc/upload/images/unique()`,
      headers: { host: f.host, cookie: access.cookie, origin: f.config.publicBaseUrl,
        "x-linksense-app-capability": access.packet.capability, "x-linksense-file-name": "photo.png",
        "x-linksense-file-type": "image/png", "content-type": "application/octet-stream" },
      payload: Buffer.from("image-content") });
    expect(result.statusCode).toBe(200);
    const body = f.fetcher.mock.calls[0]?.[1]?.body;
    expect(body).toBeInstanceOf(FormData);
    const form = body as FormData;
    expect(form.get("fileId")).toBe("unique()");
    expect(await (form.get("file") as Blob).text()).toBe("image-content");
  });
  it("splits uploads exceeding Appwrite's five-MiB chunk limit and pins the returned file ID", async () => {
    const f = setup(), access = await f.open();
    f.fetcher.mockResolvedValueOnce(Response.json({ $id: "native-file-id" }));
    const response = await f.app.inject({ method: "POST", url: `${f.url}/_rpc/upload/images/unique()`,
      headers: { host: f.host, cookie: access.cookie, origin: f.config.publicBaseUrl,
        "x-linksense-app-capability": access.packet.capability, "x-linksense-file-name": "large.png",
        "x-linksense-file-type": "image/png", "content-type": "application/octet-stream" },
      payload: Buffer.alloc(6 * 1024 * 1024) });
    expect(response.statusCode).toBe(200);
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    const first = f.fetcher.mock.calls[0]?.[1], second = f.fetcher.mock.calls[1]?.[1];
    expect((first?.body as FormData).get("fileId")).toBe("unique()");
    expect(((first?.body as FormData).get("file") as Blob).size).toBe(5 * 1024 * 1024);
    expect((second?.body as FormData).get("fileId")).toBe("native-file-id");
    expect(new Headers(second?.headers).get("x-appwrite-id")).toBe("native-file-id");
    expect(new Headers(second?.headers).get("content-range")).toBe("bytes 5242880-6291455/6291456");
  });
  it("preserves file bytes even when the file advertises a JSON content type", async () => {
    const f = setup(), access = await f.open();
    f.fetcher.mockResolvedValueOnce(new Response("not-valid-json", { headers: { "content-type": "application/json" } }));
    const result = await f.rpc(access, { path: "/storage/buckets/uploads/files/file/download", method: "GET" });
    expect(result.statusCode).toBe(200);
    expect(result.body).toBe("not-valid-json");
    expect(result.headers["content-security-policy"]).toContain("sandbox");
  });
  it("sanitizes function headers, rejects async replay, and keeps upstream failures private", async () => {
    const f = setup(), access = await f.open();
    expect((await f.rpc(access, { path: "/functions/approval/executions", method: "POST", body: { async: true } })).statusCode).toBe(400);
    await f.rpc(access, { path: "/functions/approval/executions", method: "POST",
      body: { headers: { authorization: "Bearer stolen", "x-appwrite-key": "stolen", "x-business": "kept" } } });
    expect(JSON.parse(String(f.fetcher.mock.calls[0]?.[1]?.body))).toEqual({ async: false, headers: { "x-business": "kept" } });
    f.fetcher.mockResolvedValueOnce(Response.json({ message: "private upstream details" }, { status: 500 }));
    const failed = await f.rpc(access, { path: "/account", method: "GET" });
    expect(failed.body).not.toContain("private upstream details");
  });
  it("revokes the shell, existing capabilities and in-flight data after disabling an application", async () => {
    const f = setup(), access = await f.open();
    f.fetcher.mockImplementationOnce(async () => { f.disable(); return Response.json({ private_data: "hidden" }); });
    const pending = await f.rpc(access, { path: "/account", method: "GET" });
    expect(pending.statusCode).toBe(404);
    expect(pending.body).not.toContain("hidden");
    expect((await f.app.inject({ url: f.url, headers: { host: f.host } })).statusCode).toBe(404);
    expect((await f.rpc(access, { path: "/account", method: "GET" })).statusCode).toBe(404);
  });
  it("keeps the sandbox address stable through inspection and renames without native hostname changes", async () => {
    const f = setup();
    await f.service.prepare(ownerId, taskId, "Appointments", backendId, "appointments");
    expect((await f.service.inspect(ownerId, backendId)).url).toBe(`${f.config.publicBaseUrl}/app/appointments`);
    expect(f.fetcher).not.toHaveBeenCalled();
  });
});

describe("public-app session isolation", () => {
  it("expires capabilities and rejects altered ciphertext", () => {
    const f = setup();
    const now = vi.spyOn(Date, "now");
    try {
      now.mockReturnValue(1_000);
      const token = f.sessions.capability(backendId, siteId, "visitor");
      expect(() => f.sessions.authorize(token, backendId, siteId, "visitor")).not.toThrow();
      expect(() => f.sessions.authorize(`${token}changed`, backendId, siteId, "visitor")).toThrow("FORBIDDEN");
      now.mockReturnValue(31 * 24 * 60 * 60 * 1000);
      expect(() => f.sessions.authorize(token, backendId, siteId, "visitor")).toThrow("FORBIDDEN");
    } finally { now.mockRestore(); }
  });
  it("separates app and visitor sessions and rejects stale writes across API workers", async () => {
    const f = setup(), visitor = "test-visitor", otherBackend = "70000000-0000-4000-8000-000000000001";
    const old = await f.sessions.read(backendId, visitor);
    await f.sessions.save(backendId, visitor, old, "a_session=test");
    await expect(f.sessions.save(backendId, visitor, old, "stale-login")).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await f.sessions.read(backendId, visitor)).cookie).toBe("a_session=test");
    expect((await f.sessions.read(otherBackend, visitor)).cookie).toBe("");
    expect((await f.sessions.read(backendId, "another-visitor")).cookie).toBe("");
    const secondWorker = new WebSiteVisitorSessions(f.redis, f.config);
    expect((await secondWorker.read(backendId, visitor)).cookie).toBe("a_session=test");
    await expect(new WebSiteVisitorSessions(f.redis, { ...f.config, credentialMasterKey: "wrong" }).read(backendId, visitor))
      .rejects.toMatchObject({ code: "WEB_SITE_BACKEND_UNAVAILABLE" });
  });
});
