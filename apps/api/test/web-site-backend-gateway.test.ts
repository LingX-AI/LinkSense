import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerWebSiteBackendGateway } from "../src/modules/web-site-backends/gateway.js";
import { sendAppError } from "../src/lib/http.js";
import { hashPassword } from "../src/lib/password.js";
import type { SiteUnlockLimits } from "../src/modules/web-sites/admission.js";
import { sha256 } from "../src/modules/web-sites/resources.js";
import { appHostLabel } from "../src/modules/web-site-backends/service.js";
import { backendFixture, backendId } from "./web-site-backends.fixture.js";
import { siteId } from "./web-sites.fixture.js";

const open: ReturnType<typeof Fastify>[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map(app => app.close())); });
function setup(appsBaseUrl?: string) {
  const fixture = backendFixture(appsBaseUrl);
  const app = Fastify();
  open.push(app);
  const unlockLimits = {
    incrementIp: vi.fn<SiteUnlockLimits["incrementIp"]>().mockResolvedValue({ current: 1, ttl: 60_000 }),
    takeSite: vi.fn<SiteUnlockLimits["takeSite"]>().mockResolvedValue(true),
  };
  registerWebSiteBackendGateway(app, fixture.service, fixture.sites, {
    accessSecret: fixture.config.jwtSecret, unlockLimits,
  });
  app.setErrorHandler((error, request, reply) => sendAppError(reply, request, error));
  app.get("/api/v1/platform", () => ({ private_platform: true }));
  const host = new URL(fixture.service.origin(fixture.row)).host;
  return { ...fixture, app, host, unlockLimits };
}

describe("public application gateway", () => {
  it("serves generated applications on an isolated origin while protecting platform routes", async () => {
    const { app, host } = setup();
    const page = await app.inject({ url: "/", headers: { host } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("<title>Sample</title>");
    expect(page.headers["content-security-policy"]).toContain("connect-src 'self'");
    expect(page.headers["content-security-policy"]).not.toContain("sandbox");
    expect(page.headers["x-frame-options"]).toBe("DENY");
    expect((await app.inject({ url: "/api/v1/platform", headers: { host } })).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/v1/platform", headers: { host: "linksense.example.test" } })).json()).toEqual({ private_platform: true });
    expect((await app.inject({ url: "/api/v1/platform", headers: { host: "invalid.apps.example.net" } })).statusCode).toBe(404);
  });

  it("addresses each application by a short host label rather than the backend UUID", async () => {
    const { app, host, row, service } = setup();
    expect(host).toBe(`${appHostLabel(backendId)}.apps.example.net`);
    expect(new URL(service.origin(row)).origin).not.toContain(backendId);
    expect((await app.inject({ url: "/", headers: { host } })).statusCode).toBe(200);
    expect((await app.inject({ url: "/", headers: { host: `${"0".repeat(12)}.apps.example.net` } })).statusCode).toBe(404);
  });

  it("serves a backend on its chosen address instead of the generated one", async () => {
    const fixture = setup();
    fixture.row.hostLabel = "appointments";
    expect((await fixture.app.inject({ url: "/", headers: { host: "appointments.apps.example.net" } })).statusCode).toBe(200);
    expect((await fixture.app.inject({ url: "/", headers: { host: `${appHostLabel(backendId)}.apps.example.net` } })).statusCode).toBe(404);
  });

  it("keeps a historical UUID host and its Appwrite origin usable after upgrading", async () => {
    const fixture = setup();
    fixture.row.hostLabel = null;
    fixture.row.hostResolved = false;
    const host = `${backendId}.apps.example.net`;
    const origin = `https://${host}`;
    fixture.fetcher.mockResolvedValueOnce(Response.json({ hostname: host }));
    expect((await fixture.app.inject({ url: "/", headers: { host } })).statusCode).toBe(200);
    expect((await fixture.app.inject({ url: "/appwrite/v1/account", headers: { host, origin } })).statusCode).toBe(200);
    expect(new Headers(fixture.fetcher.mock.calls[1]?.[1]?.headers).get("origin")).toBe(origin);
    expect((await fixture.app.inject({ url: "/", headers: { host: `${appHostLabel(backendId)}.apps.example.net` } })).statusCode).toBe(404);
  });

  it("requires a host-local unlock for legacy pages and Appwrite requests", async () => {
    const fixture = setup();
    fixture.site.row.site.passcodeHash = await hashPassword("sunrise");
    const { app, host, fetcher } = fixture;
    const page = await app.inject({ url: "/?view=today", headers: { host, "accept-language": "en-US" } });
    expect(page.statusCode).toBe(401);
    expect(page.body).toContain("This site is protected");
    const endpoint = /action="([^"]+)"/u.exec(page.body)?.[1];
    expect(endpoint).toBeDefined();
    const backend = "/appwrite/v1/account";
    expect((await app.inject({ url: backend, headers: { host } })).statusCode).toBe(401);
    expect(fetcher).not.toHaveBeenCalled();
    if (!endpoint) throw new Error("Missing unlock form");
    const unlocked = await app.inject({
      method: "POST", url: endpoint,
      headers: { host, origin: "null", "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ passcode: "sunrise", next: "/?view=today" }).toString(),
    });
    expect(unlocked.statusCode).toBe(303);
    expect(unlocked.headers.location).toBe("/?view=today");
    const setCookie = String(unlocked.headers["set-cookie"]);
    expect(setCookie).toMatch(/^__Host-/u);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).not.toContain("Domain=");
    const cookie = setCookie.split(";")[0]!;
    expect((await app.inject({ url: "/", headers: { host, cookie } })).statusCode).toBe(200);
    expect((await app.inject({ url: backend, headers: { host, cookie } })).statusCode).toBe(200);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).has("cookie")).toBe(false);
    fixture.site.row.site.passcodeHash = await hashPassword("sunset");
    expect((await app.inject({ url: backend, headers: { host, cookie } })).statusCode).toBe(401);
  });

  it("rejects legacy unlocks before password verification when admission fails", async () => {
    const { app, host, site, unlockLimits, fetcher } = setup();
    site.row.site.passcodeHash = "not-a-verifiable-hash";
    const request = {
      method: "POST", url: "/_linksense/unlock", payload: "passcode=sunrise",
      headers: { host, "content-type": "application/x-www-form-urlencoded" },
    } as const;
    unlockLimits.takeSite.mockResolvedValueOnce(false);
    const limited = await app.inject(request);
    expect(limited.statusCode).toBe(429);
    expect(limited.headers["set-cookie"]).toBeUndefined();
    expect(unlockLimits.incrementIp).toHaveBeenCalledExactlyOnceWith("127.0.0.1");
    expect(unlockLimits.takeSite).toHaveBeenCalledExactlyOnceWith(siteId);
    unlockLimits.takeSite.mockRejectedValueOnce(new Error("redis unavailable"));
    const unavailable = await app.inject(request);
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.headers["set-cookie"]).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(["/_linksense/unlock", "/api/v1/public-app-gateway/_linksense/unlock"])("rejects a limited IP at %s before parsing the form or loading the backend", async url => {
    const { app, host, store, unlockLimits, fetcher } = setup();
    unlockLimits.incrementIp.mockResolvedValueOnce({ current: 6, ttl: 30_000 });
    const response = await app.inject({
      method: "POST", url, payload: "passcode=sunrise",
      headers: { host, "content-type": "application/octet-stream", "accept-language": "en-US" },
    });
    expect(response.statusCode).toBe(429);
    expect(response.json()).toMatchObject({ error_code: "APPLICATION_EXTERNAL_RATE_LIMITED" });
    expect(store.byHostLabel).not.toHaveBeenCalled();
    expect(store.publicBinding).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(["/_linksense/unlock", "/api/v1/public-app-gateway/_linksense/unlock"])("keeps %s restricted to the configured application host", async url => {
    const { app, host, site, unlockLimits, store } = setup();
    site.row.site.passcodeHash = await hashPassword("sunrise");
    const request = (requestedHost: string) => app.inject({
      method: "POST", url, payload: "passcode=sunrise",
      headers: { host: requestedHost, "content-type": "application/x-www-form-urlencoded" },
    });
    expect((await request("linksense.example.test")).statusCode).toBe(404);
    expect(store.byHostLabel).not.toHaveBeenCalled();
    expect(unlockLimits.incrementIp).not.toHaveBeenCalled();
    expect(unlockLimits.takeSite).not.toHaveBeenCalled();
    expect((await request("unpublished.apps.example.net")).statusCode).toBe(404);
    expect(unlockLimits.takeSite).not.toHaveBeenCalled();
    const unlocked = await request(host);
    expect(unlocked.statusCode).toBe(303);
    expect(unlocked.headers.location).toBe("/");
    expect(String(unlocked.headers["set-cookie"])).toContain("SameSite=Lax");
    expect(unlockLimits.takeSite).toHaveBeenCalledExactlyOnceWith(siteId);
  });

  it("keeps an early short host usable when its backend still has a null label", async () => {
    const fixture = setup();
    fixture.row.hostLabel = null;
    fixture.row.hostResolved = false;
    fixture.fetcher.mockResolvedValueOnce(Response.json({ hostname: fixture.host }));
    expect((await fixture.app.inject({ url: "/", headers: { host: fixture.host } })).statusCode).toBe(200);
    expect(fixture.row.hostLabel).toBe(appHostLabel(backendId));
    expect((await fixture.app.inject({ url: "/", headers: { host: `${backendId}.apps.example.net` } })).statusCode).toBe(404);
  });

  it("recovers an interrupted rename when a visitor opens the previously reserved host", async () => {
    const fixture = setup();
    fixture.row.hostLabel = "appointments";
    fixture.row.hostResolved = false;
    fixture.fetcher.mockResolvedValueOnce(Response.json({ hostname: fixture.host }));
    expect((await fixture.app.inject({ url: "/", headers: { host: fixture.host } })).statusCode).toBe(200);
    expect(fixture.row.hostLabel).toBe(appHostLabel(backendId));
    expect(fixture.row.hostResolved).toBe(true);
    expect((await fixture.app.inject({ url: "/", headers: { host: "appointments.apps.example.net" } })).statusCode).toBe(404);
  });

  it("pins projects and strips platform authentication before forwarding native API requests", async () => {
    const { app, host, fetcher } = setup();
    const response = await app.inject({
      url: "/appwrite/v1/account", headers: {
        host, authorization: "Bearer linksense-session",
        cookie: "__Host-a_session_ls-test-project=visitor-session; linksense=platform-session",
      },
    });
    expect(response.statusCode).toBe(200);
    const headers = new Headers(fetcher.mock.calls[0]?.[1]?.headers);
    expect(headers.get("x-appwrite-project")).toBe("ls-test-project");
    expect(headers.get("cookie")).toBe("a_session_ls-test-project=visitor-session");
    expect(headers.has("authorization")).toBe(false);
    expect(headers.has("x-appwrite-key")).toBe(false);
  });

  it("ignores parent-domain session cookies and translates only host-prefixed HTTPS cookies", async () => {
    const { app, host, fetcher } = setup();
    await app.inject({ url: "/appwrite/v1/account", headers: {
      host, cookie: "a_session_ls-test-project=parent-attacker; __Host-a_session_ls-test-project=visitor-session",
    } });
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("cookie")).toBe("a_session_ls-test-project=visitor-session");
    fetcher.mockClear();
    await app.inject({ url: "/appwrite/v1/account", headers: { host, cookie: "a_session_ls-test-project=parent-attacker" } });
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).has("cookie")).toBe(false);
  });

  it("issues and expires HTTPS sessions with a host-prefixed cookie name", async () => {
    const { app, host, fetcher } = setup();
    fetcher.mockResolvedValueOnce(Response.json({}, {
      headers: { "set-cookie": "a_session_ls-test-project=; Domain=backend.example.test; Max-Age=0; Path=/" },
    }));
    const response = await app.inject({ method: "DELETE", url: "/appwrite/v1/account/sessions/current", headers: { host } });
    expect(response.headers["set-cookie"]).toEqual([
      "__Host-a_session_ls-test-project=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax; Secure",
    ]);
  });

  it("keeps native session cookie names usable for local HTTP development", async () => {
    const { app, host, fetcher } = setup("http://apps.localhost");
    fetcher.mockResolvedValueOnce(Response.json({}, { headers: { "set-cookie": "a_session_ls-test-project=visitor; Path=/" } }));
    const response = await app.inject({ url: "/appwrite/v1/account", headers: { host, cookie: "a_session_ls-test-project=visitor" } });
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("cookie")).toBe("a_session_ls-test-project=visitor");
    expect(response.headers["set-cookie"]).toEqual(["a_session_ls-test-project=visitor; Path=/; HttpOnly; SameSite=Lax"]);
  });

  it("keeps fallback session headers behind the HttpOnly cookie boundary", async () => {
    const { app, host, fetcher } = setup();
    fetcher.mockResolvedValueOnce(Response.json({}, {
      headers: {
        "set-cookie": "a_session_ls-test-project=visitor; Path=/",
        "x-fallback-cookies": JSON.stringify({ "a_session_ls-test-project": "visitor" }),
      },
    }));

    const response = await app.inject({
      url: "/appwrite/v1/account",
      headers: {
        host,
        "x-fallback-cookies": JSON.stringify({
          "a_session_ls-test-project": "browser-session",
        }),
      },
    });

    expect(response.statusCode).toBe(200);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).has("x-fallback-cookies")).toBe(false);
    expect(response.headers["x-fallback-cookies"]).toBeUndefined();
    expect(String(response.headers["set-cookie"])).toContain("HttpOnly");
  });

  it("preserves the entry directory and serves directory indexes with working relative assets", async () => {
    const { app, host, site } = setup();
    site.manifest.entry_path = "pages/index.html";
    site.manifest.files = ([
      ["pages/index.html", '<!doctype html><title>Nested</title><script src="./app.js"></script>'],
      ["pages/app.js", 'document.title = "Working";'],
      ["pages/settings/index.html", "<!doctype html><title>Settings</title>"],
    ] as const).map(([path, contents]) => {
      const data = Buffer.from(contents);
      const key = `nested/${path}`;
      site.objects.set(key, data);
      return { path, object_key: key, mime_type: path.endsWith(".js") ? "application/javascript" : "text/html", size_bytes: data.length, checksum_sha256: sha256(data) };
    });
    const root = await app.inject({ url: "/?invite=preserved", headers: { host } });
    expect(root.statusCode).toBe(302);
    expect(root.headers.location).toBe("/pages/index.html?invite=preserved");
    const page = await app.inject({ url: root.headers.location!, headers: { host } });
    expect(page.statusCode).toBe(200);
    const script = new URL("./app.js", `https://${host}${root.headers.location}`);
    expect((await app.inject({ url: script.pathname, headers: { host } })).body).toContain('document.title = "Working"');
    expect((await app.inject({ url: "/pages/settings/", headers: { host } })).body).toContain("<title>Settings</title>");
  });

  it.each([
    { url: "/appwrite/v1/account", extra: { "x-appwrite-project": "console" } },
    { url: "/appwrite/v1/account", extra: { "x-appwrite-key": "private-key" } },
    { url: "/appwrite/v1/account?project=another-app", extra: {} },
    { url: "/appwrite/v1/account?key=private-key", extra: {} },
    { url: "/appwrite/v1/project/keys", extra: {} },
    { url: "/appwrite/v1/graphql", extra: {} },
    { url: "/appwrite/v1/account", extra: { origin: "https://other.example.test" } },
  ])("rejects project, privilege and origin bypasses: $url $extra", async ({ url, extra }) => {
    const { app, host, fetcher } = setup();
    expect((await app.inject({ url, headers: { host, ...extra } })).statusCode).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("keeps visitor cookies host-only and forwards request bodies without LS parsing", async () => {
    const { app, host, fetcher } = setup();
    fetcher.mockResolvedValueOnce(Response.json({ userId: "visitor" }, {
      headers: { "set-cookie": "a_session_ls-test-project=visitor; Domain=backend.example.test; Path=/; SameSite=None" },
    }));
    const response = await app.inject({
      method: "POST", url: "/appwrite/v1/account/sessions/email",
      headers: { host, "content-type": "application/json" }, payload: { email: "visitor@example.test", password: "visitor-password" },
    });
    expect(response.statusCode).toBe(200);
    expect(String(response.headers["set-cookie"])).not.toContain("Domain=");
    expect(String(response.headers["set-cookie"])).toContain("SameSite=Lax");
    expect(String(response.headers["set-cookie"])).toContain("HttpOnly");
    expect(String(response.headers["set-cookie"])).toContain("__Host-a_session_ls-test-project=visitor;");
    expect(Buffer.from(fetcher.mock.calls[0]?.[1]?.body as Uint8Array).toString()).toContain("visitor@example.test");
  });

  it("revokes pages and old-session API requests immediately after disabling the site", async () => {
    const { app, host, disable, fetcher } = setup();
    disable();
    for (const url of ["/", "/appwrite/v1/account", "/appwrite/v1/tablesdb/app/tables/appointments/rows"]) {
      expect((await app.inject({ url, headers: { host, cookie: "a_session_ls-test-project=old-session" } })).statusCode).toBe(404);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("discards an in-flight backend response if the application is disabled before it completes", async () => {
    const { app, host, disable, fetcher } = setup();
    fetcher.mockImplementationOnce(async () => {
      disable();
      return Response.json({ private_data: "must-not-escape" }, {
        headers: { "set-cookie": "a_session_ls-test-project=new-session; Path=/" },
      });
    });
    const response = await app.inject({ url: "/appwrite/v1/account", headers: { host } });
    expect(response.statusCode).toBe(404);
    expect(response.body).not.toContain("must-not-escape");
    expect(response.headers["set-cookie"]).toBeUndefined();
  });

  it("routes the deployment gateway prefix without exposing LS platform routes", async () => {
    const { app, host } = setup();
    expect((await app.inject({ url: "/api/v1/public-app-gateway/", headers: { host } })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/v1/public-app-gateway/api/v1/platform", headers: { host } })).statusCode).toBe(404);
  });

  it("renders uploaded active content in an opaque sandbox", async () => {
    const { app, host, fetcher } = setup();
    fetcher.mockResolvedValueOnce(new Response("<svg><script>unsafe()</script></svg>", { headers: { "content-type": "image/svg+xml" } }));
    const response = await app.inject({ url: "/appwrite/v1/storage/buckets/images/files/logo/view", headers: { host } });
    expect(response.headers["content-security-policy"]).toBe("sandbox; default-src 'none'; frame-ancestors 'none'");
  });

  it("does not permit asynchronous execution or caller-injected Appwrite identity headers", async () => {
    const { app, host, fetcher } = setup();
    const rejected = await app.inject({ method: "POST", url: "/appwrite/v1/functions/approval/executions", headers: { host }, payload: { async: true } });
    expect(rejected.statusCode).not.toBe(200);
    expect(fetcher).not.toHaveBeenCalled();
    for (const query of ["async=true", "scheduledAt=2099-01-01T00%3A00%3A00Z"]) {
      const response = await app.inject({ method: "POST", url: `/appwrite/v1/functions/approval/executions?${query}`, headers: { host }, payload: { body: "{}" } });
      expect(response.statusCode).not.toBe(200);
      expect(fetcher).not.toHaveBeenCalled();
    }
    await app.inject({ method: "POST", url: "/appwrite/v1/functions/approval/executions", headers: { host }, payload: {
      body: "{}", headers: { "x-appwrite-user-id": "forged", "content-type": "application/json" },
    } });
    expect(JSON.parse(Buffer.from(fetcher.mock.calls[0]?.[1]?.body as Uint8Array).toString())).toMatchObject({
      async: false, headers: { "content-type": "application/json" },
    });
    fetcher.mockClear();
    const invalid = await app.inject({ method: "POST", url: "/appwrite/v1/functions/approval/executions", headers: { host }, payload: {
      body: "{}", headers: { "x-custom": "invalid\r\nheader" },
    } });
    expect(invalid.json().error_code).toBe("VALIDATION_ERROR");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
