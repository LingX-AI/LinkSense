import {
  internalWebSiteToolRequestSchema,
  supportedLocales,
  webSiteToolApprovalSchema,
} from "@linksense/shared";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "../src/generated/prisma/client.js";
import { AppError, errorDetails, normalizeError } from "../src/lib/errors.js";
import { webSiteToolMessages } from "../src/lib/locales/web-site-tools.js";
import { internalWebSiteToolRoutes } from "../src/modules/web-sites/internal-routes.js";
import { WebSiteToolService } from "../src/modules/web-sites/tool-service.js";
import { backendFixture, backendId } from "./web-site-backends.fixture.js";
import { fileId, now, ownerId, releaseId, siteFixture, siteId, taskId } from "./web-sites.fixture.js";

const turnId = "60000000-0000-4000-8000-000000000001";
const publicBaseUrl = "https://example.test:18173";
const scope = { conversationId: taskId, turnId };
const stableUrl = `${publicBaseUrl}/app/s/${siteId}`;
const draft = { tool: "publish_site", site: { file_id: fileId, name: "Sample", description: "Web example" } };
const replace = { tool: "update_site", site_id: siteId, changes: { file_id: fileId } };
const remove = { tool: "delete_site", site_id: siteId };

function fixture(preferredLocale: string | null = "zh-CN") {
  const site = siteFixture();
  const prisma = {
    user: { findFirst: vi.fn(async (): Promise<{ preferredLocale: string | null } | null> => ({ preferredLocale })) },
    conversation: { findFirst: vi.fn(async (): Promise<{ aiHarness: string } | null> => ({ aiHarness: "codex" })) },
    conversationTurn: { findFirst: vi.fn(async (): Promise<{ id: string } | null> => ({ id: turnId })) },
  };
  const tools = new WebSiteToolService(prisma as unknown as Pick<PrismaClient, "user" | "conversation" | "conversationTurn">, site.service, publicBaseUrl);
  const execute = (request: unknown, requiresDeleteApproval?: true) =>
    tools.execute(ownerId, internalWebSiteToolRequestSchema.parse({ ...scope, request, requiresDeleteApproval }));
  return { ...site, prisma, tools, execute };
}

describe("conversation site tools", () => {
  it("prepares, configures and inspects an owned backend through the scoped API without exposing provider credentials", async () => {
    const f = fixture();
    const backend = backendFixture(null);
    backend.row.runtimeMode = "sandbox";
    backend.row.status = "preparing";
    backend.row.encryptedCredential = null;
    const provision = vi.spyOn(backend.service.requiredClient(), "provision").mockResolvedValue("test-project-management-key");
    const tools = new WebSiteToolService(f.prisma as unknown as Pick<PrismaClient, "user" | "conversation" | "conversationTurn">, backend.sites, publicBaseUrl);
    const app = Fastify();
    const secret = "site-test-secret".repeat(3);
    app.setErrorHandler((error, _request, reply) => {
      const { code } = normalizeError(error);
      void reply.code(errorDetails(code, "en-US").status).send({ error_code: code });
    });
    await app.register(internalWebSiteToolRoutes, { prefix: "/internal/web-sites", service: tools, sharedSecret: secret });
    const post = (request: object, actorId = ownerId) => app.inject({
      method: "POST", url: "/internal/web-sites/execute",
      headers: { "x-linksense-owner-id": actorId, authorization: `Bearer ${secret}` },
      payload: { ...scope, request },
    });
    const expectedBackend = {
      id: backendId, status: "ready", runtime_mode: "sandbox", project_id: backend.row.projectId,
      sdk_url: new URL("/app/_sdk/v1.js", backend.config.publicBaseUrl).href,
    };
    const configure = { tool: "configure_web_site_backend", backend_id: backendId,
      change: { action: "create_table", id: "appointments", name: "Appointments" } };
    const inspect = { tool: "inspect_web_site_backend", backend_id: backendId };
    try {
      const prepared = await post({ tool: "prepare_web_site_backend", name: "Appointments" });
      expect(prepared.statusCode, prepared.body).toBe(200);
      expect(prepared.json()).toMatchObject({ tool: "prepare_web_site_backend", backend: expectedBackend });
      expect(backend.store.reserve).toHaveBeenCalledExactlyOnceWith(ownerId, taskId, "Appointments");
      expect(provision).toHaveBeenCalledExactlyOnceWith(backend.row.projectId, backend.row.name, backend.config.publicBaseUrl);

      backend.fetcher.mockResolvedValueOnce(Response.json({ $id: "appointments", secret: "fixture-provider-secret" }));
      const configured = await post(configure);
      expect(configured.statusCode, configured.body).toBe(200);
      expect(configured.json()).toEqual({ tool: configure.tool, resource: { $id: "appointments" } });
      expect(backend.fetcher).toHaveBeenCalledExactlyOnceWith(
        "https://backend.example.test/v1/tablesdb/app/tables", expect.objectContaining({ method: "POST" }),
      );

      const inspected = await post(inspect);
      expect(inspected.statusCode, inspected.body).toBe(200);
      expect(inspected.json()).toMatchObject({ tool: inspect.tool, backend: expectedBackend });
      expect(inspected.body).not.toContain("test-project-management-key");
      expect(backend.site.store.create).not.toHaveBeenCalled();

      const anotherOwner = "10000000-0000-4000-8000-000000000002";
      for (const request of [inspect, configure, { tool: "prepare_web_site_backend", name: "Appointments", backend_id: backendId }]) {
        const denied = await post(request, anotherOwner);
        expect(denied.statusCode).toBe(404);
        expect(denied.json()).toEqual({ error_code: "WEB_SITE_NOT_FOUND" });
      }
      expect(provision).toHaveBeenCalledOnce();
      expect(backend.fetcher).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });

  it("publishes a new site with its prepared backend and attaches an approved backend to an existing site", async () => {
    const f = fixture();
    const backend = backendFixture(null);
    backend.row.runtimeMode = "sandbox";
    backend.site.row.site.backendId = null;
    backend.site.store.list.mockResolvedValue([]);
    backend.site.store.create.mockImplementation(async (_owner, input, ids) => ({
      ...backend.site.row,
      site: { ...backend.site.row.site, name: input.name, description: input.description, slug: ids.slug, backendId: input.backend_id ?? null },
    }));
    backend.site.store.publish.mockImplementation(async (_owner, id, _conversation, _file, newReleaseId, _manifest, _lease, binding) => ({
      site: { ...backend.site.row.site, id, backendId: binding ?? null, currentReleaseId: newReleaseId },
      release: { ...backend.site.row.release, id: newReleaseId },
    }));
    const tools = new WebSiteToolService(f.prisma as unknown as Pick<PrismaClient, "user" | "conversation" | "conversationTurn">, backend.sites, publicBaseUrl);
    const app = Fastify();
    const secret = "site-test-secret".repeat(3);
    await app.register(internalWebSiteToolRoutes, { prefix: "/internal/web-sites", service: tools, sharedSecret: secret });
    const post = async (operation: string, body: object) => {
      const response = await app.inject({
        method: "POST", url: `/internal/web-sites/${operation}`,
        headers: { "x-linksense-owner-id": ownerId, authorization: `Bearer ${secret}` },
        payload: { ...scope, ...body },
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    };
    try {
      const first = webSiteToolApprovalSchema.parse(await post("execute", { request: {
        ...draft, site: { ...draft.site, slug: "sample", backend_id: backendId },
      } }));
      expect(backend.site.store.create).not.toHaveBeenCalled();
      expect(await post("confirm", { confirmation: first.confirmation })).toMatchObject({
        tool: "publish_site", outcome: "published",
        site: { id: siteId, backend_id: backendId, url: `${backend.config.publicBaseUrl}/app/s/${siteId}` },
      });
      const replacement = webSiteToolApprovalSchema.parse(await post("execute", { requiresBackendBinding: true, request: {
        ...replace, changes: { ...replace.changes, backend_id: backendId },
      } }));
      expect(backend.site.store.publish).not.toHaveBeenCalled();
      expect(await post("confirm", { confirmation: replacement.confirmation })).toMatchObject({
        tool: "update_site", site: { id: siteId, backend_id: backendId, url: `${backend.config.publicBaseUrl}/app/s/${siteId}` },
      });
      expect(backend.site.store.publish).toHaveBeenCalledWith(ownerId, siteId, taskId, fileId, expect.any(String), backend.site.manifest,
        expect.any(Date), backendId, { name: "Sample", slug: "sample", status: "published", release_id: releaseId });
    } finally {
      await app.close();
    }
  });

  it.each(supportedLocales)("prepares a localized approval with exact draft details in %s before any write", async locale => {
    const f = fixture(locale);
    f.store.list.mockResolvedValue([]);
    const approval = webSiteToolApprovalSchema.parse(await f.execute(draft));
    if (approval.confirmation.tool !== "publish_site") throw new Error("expected publication");
    const draftSite = approval.confirmation.site;
    expect(draftSite).toMatchObject({ ...draft.site, conversation_id: taskId });
    expect(draftSite.slug).toMatch(/^[a-f0-9-]{36}$/u);
    const message = approval.message.replaceAll("\\", "");
    for (const value of ["Sample", "Web example", "Source", "index.html", publicBaseUrl + "/web/" + draftSite.slug]) {
      expect(message).toContain(value);
    }
    expect(approval.approveLabel).toBe(webSiteToolMessages[locale]["webSiteTool.approvePublish"]);
    expect(approval.rejectLabel).toBe(webSiteToolMessages[locale]["webSiteTool.reject"]);
    expect(approval.decisionLabel).toBe(webSiteToolMessages[locale]["webSiteTool.decision"]);
    expect(approval.message).not.toMatch(/\{\{\w+\}\}/u);
    expect(f.store.create).not.toHaveBeenCalled();

    f.store.create.mockImplementation(async (_owner, input, ids) => ({
      ...f.row,
      site: { ...f.row.site, name: input.name, description: input.description, slug: ids.slug },
    }));
    const result = await f.tools.confirm(ownerId, { ...scope, confirmation: approval.confirmation });
    expect(result).toMatchObject({
      tool: "publish_site", outcome: "published",
      site: { id: siteId, name: draftSite.name, description: draftSite.description, status: "published", url: stableUrl },
    });
    expect(result).not.toHaveProperty("site.url_path");
    expect(f.store.create).toHaveBeenCalledExactlyOnceWith(ownerId, draftSite, expect.objectContaining({ slug: draftSite.slug }), "Source", expect.anything(), undefined, undefined);
  });

  it("uses the fallback language and keeps site metadata as plain text in the approval", async () => {
    const f = fixture("unknown");
    f.store.list.mockResolvedValue([]);
    const approval = webSiteToolApprovalSchema.parse(await f.execute({
      ...draft, site: { ...draft.site, name: "[Example](https://invalid.test)\n# Another title" },
    }));
    expect(approval.approveLabel).toBe("确认发布");
    expect(approval.message).toContain("\\[Example\\]\\(");
    expect(approval.message).not.toContain("\n# Another title");
  });

  it("returns the site already created from this artifact even when it is unpublished", async () => {
    const f = fixture();
    f.row.site.status = "disabled";
    const result = await f.execute(draft);
    expect(result).toMatchObject({
      tool: "publish_site", outcome: "existing", site: { id: siteId, status: "disabled", url: stableUrl, alias_url: publicBaseUrl + "/web/sample" },
    });
    expect(result).not.toHaveProperty("site.url_path");
    expect(f.store.list).toHaveBeenCalledExactlyOnceWith(ownerId, { originFileId: fileId, limit: 1 });
    expect(f.store.create).not.toHaveBeenCalled();
  });

  it("lists its owner's sites across tasks, and lists HTML artifacts scoped to the current task", async () => {
    const f = fixture();
    const cursor = now.toISOString() + "|" + siteId;
    await expect(f.execute({ tool: "list_sites", search: "sample", status: "published", limit: 10, cursor })).resolves.toMatchObject({
      tool: "list_sites", items: [{ id: siteId, url: stableUrl }], next_cursor: null,
    });
    expect(f.store.list).toHaveBeenCalledExactlyOnceWith(ownerId, { search: "sample", status: "published", limit: 10, cursor: { id: siteId, updatedAt: now } });
    await expect(f.execute({ tool: "publish_site" })).resolves.toMatchObject({
      tool: "publish_site", outcome: "sources", sources: [{ id: fileId, filename: "index.html" }],
    });
    expect(f.store.taskSources).toHaveBeenCalledExactlyOnceWith(ownerId, taskId);
  });

  it.each(supportedLocales)("confirms a replacement against the approved site and source in %s", async locale => {
    const f = fixture(locale);
    const approval = webSiteToolApprovalSchema.parse(await f.execute(replace));
    expect(approval.confirmation).toEqual({
      tool: "update_site", site_id: siteId, file_id: fileId,
      expected: { slug: "sample", name: "Sample", status: "published", release_id: releaseId },
    });
    const message = approval.message.replaceAll("\\", "");
    for (const value of ["Sample", "Source", "index.html", stableUrl]) {
      expect(message).toContain(value);
    }
    expect(approval.message).not.toMatch(/\{\{\w+\}\}/u);
    expect(approval.approveLabel).toBe(webSiteToolMessages[locale]["webSiteTool.approveUpdate"]);
    expect(f.store.publish).not.toHaveBeenCalled();
    const result = await f.tools.confirm(ownerId, { ...scope, confirmation: approval.confirmation });
    expect(result).toMatchObject({
      tool: "update_site", site: { id: siteId, url: stableUrl },
    });
    expect(result).not.toHaveProperty("site.url_path");
    expect(f.store.publish).toHaveBeenCalledExactlyOnceWith(ownerId, siteId, taskId, fileId, expect.any(String), f.manifest, undefined, undefined, {
      name: "Sample", slug: "sample", status: "published", release_id: releaseId,
    });
  });

  it("updates an unpublished version while requiring the status to remain unpublished at the write", async () => {
    const f = fixture();
    f.row.site.status = "disabled";
    const result = await f.execute(replace);
    expect(result).toMatchObject({
      tool: "update_site", site: { id: siteId, status: "disabled", url: stableUrl },
    });
    expect(result).not.toHaveProperty("site.url_path");
    expect(f.store.publish).toHaveBeenCalledExactlyOnceWith(ownerId, siteId, taskId, fileId, expect.any(String), f.manifest, undefined, undefined, {
      name: "Sample", slug: "sample", status: "disabled", release_id: releaseId,
    });
  });

  it("routes metadata changes and unpublishing to the existing owned-site operations", async () => {
    const f = fixture();
    const changes = { name: "Renamed", description: "", slug: "renamed" };
    f.store.update.mockResolvedValueOnce({
      ...f.row,
      site: { ...f.row.site, ...changes },
    });
    const result = await f.execute({ tool: "update_site", site_id: siteId, changes });
    expect(result).toMatchObject({
      tool: "update_site", site: { id: siteId, slug: changes.slug, url: stableUrl, alias_url: publicBaseUrl + "/web/renamed" },
    });
    expect(result).not.toHaveProperty("site.url_path");
    await f.execute({ tool: "unpublish_site", site_id: siteId });
    expect(f.store.update.mock.calls).toEqual([
      [ownerId, siteId, changes, undefined, undefined, undefined],
      [ownerId, siteId, { status: "disabled" }, undefined, undefined, undefined],
    ]);
    expect(f.store.publish).not.toHaveBeenCalled();
  });

  it.each(supportedLocales)("confirms restoring public access or removing a passcode in %s without disclosing credentials", async locale => {
    const f = fixture(locale);
    f.row.site.status = "disabled";
    f.row.site.passcodeHash = "fixture-passcode-hash";
    const expected = { name: "Sample", slug: "sample", status: "disabled", release_id: releaseId, updated_at: now.toISOString() };
    for (const changes of [{ status: "published" }, { passcode: null }] as const) {
      f.store.update.mockClear();
      const result = webSiteToolApprovalSchema.parse(await f.execute({ tool: "update_site", site_id: siteId, changes }));
      expect(result.confirmation).toEqual({ tool: "update_site", site_id: siteId, changes, expected });
      expect(result.message.replaceAll("\\", "")).toContain(stableUrl);
      expect(result.message).toContain("Sample");
      expect(result.message).not.toMatch(/\{\{\w+\}\}/u);
      expect(JSON.stringify(result)).not.toContain(f.row.site.passcodeHash);
      expect(result.approveLabel).toBe(webSiteToolMessages[locale]["passcode" in changes ? "webSiteTool.approveRemovePasscode" : "webSiteTool.approvePublish"]);
      expect(result.decisionLabel).toBe(webSiteToolMessages[locale]["webSiteTool.accessDecision"]);
      expect(f.store.update).not.toHaveBeenCalled();
      await f.tools.confirm(ownerId, { ...scope, confirmation: result.confirmation });
      expect(f.store.update).toHaveBeenCalledExactlyOnceWith(ownerId, siteId, changes, undefined,
        "passcode" in changes ? null : undefined, undefined, expected);
    }
  });

  it("preserves the analytics setting and fails if the configured analytics service is absent", async () => {
    const f = fixture();
    await expect(f.execute({ tool: "update_site", site_id: siteId, changes: { analytics: true } })).rejects
      .toMatchObject({ code: "WEB_SITE_ANALYTICS_NOT_CONFIGURED" });
    expect(f.store.update).not.toHaveBeenCalled();
    const result = await f.execute({ tool: "update_site", site_id: siteId, changes: { analytics: false, status: "disabled" } });
    expect(result).toMatchObject({ tool: "update_site", site: { id: siteId } });
    expect(f.store.update).toHaveBeenCalledExactlyOnceWith(ownerId, siteId, { analytics: false, status: "disabled" },
      undefined, undefined, { enabled: false });
  });

  it.each(supportedLocales)("prepares a localized deletion approval before removing the owned site in %s", async locale => {
    const f = fixture(locale);
    const approval = webSiteToolApprovalSchema.parse(await f.execute(remove, true));
    const expected = { name: "Sample", slug: "sample", status: "published", release_id: releaseId };
    expect(approval.confirmation).toEqual({ ...remove, expected });
    expect(approval.message.replaceAll("\\", "")).toContain(stableUrl);
    expect(approval.message).toContain(expected.name);
    expect(approval.message).not.toMatch(/\{\{\w+\}\}/u);
    expect(approval.decisionLabel).toBe(webSiteToolMessages[locale]["webSiteTool.deleteDecision"]);
    expect(approval.approveLabel).toBe(webSiteToolMessages[locale]["webSiteTool.approveDelete"]);
    expect(approval.rejectLabel).toBe(webSiteToolMessages[locale]["webSiteTool.reject"]);
    expect(f.store.owned).toHaveBeenCalledExactlyOnceWith(ownerId, siteId);
    expect(f.store.delete).not.toHaveBeenCalled();

    await expect(f.tools.confirm(ownerId, { ...scope, confirmation: approval.confirmation })).resolves.toEqual(remove);
    expect(f.store.delete).toHaveBeenCalledExactlyOnceWith(ownerId, siteId, expected);
  });

  it("denies deleting an unavailable or foreign site before asking for confirmation", async () => {
    const f = fixture();
    f.store.owned.mockRejectedValue(new AppError("WEB_SITE_NOT_FOUND"));
    await expect(f.execute(remove, true)).rejects.toMatchObject({ code: "WEB_SITE_NOT_FOUND" });
    expect(f.store.delete).not.toHaveBeenCalled();
  });

  it.each(["pi", "dsh", "claude", "ai-sdk", "unknown"])("denies site changes from %s before performing any mutation", async aiHarness => {
    const f = fixture();
    f.prisma.conversation.findFirst.mockResolvedValue({ aiHarness });
    await expect(f.execute({ tool: "unpublish_site", site_id: siteId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.tools.confirm(ownerId, {
      ...scope, confirmation: { tool: "publish_site", site: { ...draft.site, conversation_id: taskId, slug: "sample" } },
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.store.update).not.toHaveBeenCalled();
    expect(f.store.create).not.toHaveBeenCalled();
  });

  it.each(["user", "conversation", "conversationTurn"] as const)("rejects preparation and confirmation when the %s scope is unavailable", async denied => {
    const f = fixture();
    f.prisma[denied].findFirst.mockResolvedValue(null);
    await expect(f.execute({ tool: "list_sites" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.tools.confirm(ownerId, {
      ...scope, confirmation: { tool: "publish_site", site: { ...draft.site, conversation_id: taskId, slug: "sample" } },
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.store.list).not.toHaveBeenCalled();
    expect(f.store.create).not.toHaveBeenCalled();
  });

  it("rejects model-supplied approval, identity or publication status and unguarded deletion at the internal route", async () => {
    const f = fixture();
    const app = Fastify();
    const secret = "site-test-secret".repeat(3);
    app.setErrorHandler((error, _request, reply) => {
      const { code } = normalizeError(error);
      void reply.code(errorDetails(code, "en-US").status).send({ error_code: code });
    });
    await app.register(internalWebSiteToolRoutes, { prefix: "/internal/web-sites", service: f.tools, sharedSecret: secret });
    try {
      const payload = { ...scope, confirmation: {
        ...remove, expected: { name: "Sample", slug: "sample", status: "published", release_id: releaseId },
      } };
      const headers = { "x-linksense-owner-id": ownerId };
      expect((await app.inject({ method: "POST", url: "/internal/web-sites/confirm", headers, payload })).statusCode).toBe(401);
      for (const invalid of [
        { request: { ...draft, confirmed: true } },
        { request: { ...draft, owner_id: ownerId } },
        { request: { ...replace, changes: { status: "published", slug: "new-address" } } },
        { request: { ...replace, changes: { passcode: "test-placeholder" } } },
        { request: { ...draft, site: { ...draft.site, passcode: "test-placeholder" } } },
        { request: { ...replace, changes: { ...replace.changes, backend_id: backendId } } },
        { request: { ...replace, changes: {} } },
        { request: remove },
        { request: { ...remove, confirmed: true }, requiresDeleteApproval: true },
      ]) {
        expect((await app.inject({
          method: "POST", url: "/internal/web-sites/execute",
          headers: { ...headers, authorization: "Bearer " + secret }, payload: { ...scope, ...invalid },
        })).statusCode).toBe(400);
      }
      expect(f.store.update).not.toHaveBeenCalled();
      expect(f.store.create).not.toHaveBeenCalled();
      expect(f.store.delete).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
