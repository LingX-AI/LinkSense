import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import jwt from "@fastify/jwt";
import Fastify from "fastify";
import { z } from "zod";

import { registerLocalObjectStorageRoutes } from "../../src/adapters/local-object-storage-routes.js";
import { LocalFilesystemObjectStorage } from "../../src/adapters/object-storage.js";
import { LinkSenseRedis } from "../../src/adapters/redis.js";
import { RunnerClient } from "../../src/adapters/runner.js";
import { createPrismaClient } from "../../src/db.js";
import { sendAppError } from "../../src/lib/http.js";
import { AuditService } from "../../src/modules/audit/service.js";
import { conversationRoutes } from "../../src/modules/conversations/routes.js";
import { ConversationService, type ConversationPreflight } from "../../src/modules/conversations/service.js";
import { sseRoutes } from "../../src/modules/events/routes.js";
import { ConversationEventService } from "../../src/modules/events/service.js";
import { fileRoutes } from "../../src/modules/files/routes.js";
import { FileService } from "../../src/modules/files/service.js";
import { htmlPreviewResourceRoutes, htmlPreviewRoutes } from "../../src/modules/html-preview/routes.js";
import { HtmlPreviewService, RedisHtmlPreviewSessionStore } from "../../src/modules/html-preview/service.js";
import { WebArtifactResources } from "../../src/modules/web-sites/artifact-resources.js";
import { WebSiteRepository } from "../../src/modules/web-sites/repository.js";
import { authenticationPlugin } from "../../src/plugins/authentication.js";
import type { AppServices } from "../../src/services.js";
import { createRedisFixture } from "../fixtures/redis.js";
import { testConfig } from "../test-config.js";

const exec = promisify(execFile);
const repository = fileURLToPath(new URL("../../../../", import.meta.url));
const port = await new Promise<number>((resolve, reject) => {
  const listener = createServer();
  listener.once("error", reject);
  listener.listen(0, "127.0.0.1", () => {
    const address = listener.address();
    listener.close(error => {
      if (error) reject(error);
      else if (!address || typeof address === "string") reject(new Error("Missing fixture port"));
      else resolve(address.port);
    });
  });
});
const database = new URL(`postgresql://127.0.0.1:${port}/postgres`);
database.username = userInfo().username;
const scratch = await mkdtemp(join(tmpdir(), "ls-cloud-scope-pg-"));
const data = join(scratch, "data");
const config = testConfig({ DATABASE_URL: database.toString() });
const prisma = createPrismaClient(database.toString(), { log: [] });
const runner = new RunnerClient(config);
const app = Fastify();
let cacheFixture: Awaited<ReturnType<typeof createRedisFixture>> | undefined;
let started = false;

try {
  await exec("initdb", ["-D", data, "--auth=trust", "--encoding=UTF8", "--no-locale"], { timeout: 30_000 });
  await exec("pg_ctl", [
    "-D", data, "-l", join(scratch, "server.log"), "-w", "start",
    "-o", `-h 127.0.0.1 -p ${port} -c unix_socket_directories='' -c timezone=UTC`,
  ], { timeout: 30_000 });
  started = true;
  await exec("pnpm", ["exec", "prisma", "migrate", "deploy", "--config", "apps/api/test/integration/prisma.config.ts"], {
    cwd: repository, timeout: 120_000,
    env: { ...process.env, DATABASE_URL: database.toString(), LINKSENSE_TEST_MIGRATIONS_PATH: join(repository, "prisma/migrations") },
  });
  const fail = async (): Promise<never> => { throw new Error("Read-only fixture unexpectedly started a runtime"); };
  const preflight: ConversationPreflight = {
    ensureUserHome: fail, resolve: fail, resolveRecovery: fail,
    resolveStartIntentRecovery: fail, withCapabilityStartBarrier: fail,
  };
  cacheFixture = await createRedisFixture();
  const cache = new LinkSenseRedis(config, cacheFixture.client);
  const storage = new LocalFilesystemObjectStorage({
    ...config, objectStorage: { ...config.objectStorage, provider: "local-filesystem", localRoot: scratch },
  });
  await storage.ensureBucket();
  const audit = new AuditService(prisma);
  const conversations = new ConversationService(prisma, cache, runner, audit, preflight, scratch, {
    enqueueRuntimeCleanup: fail, enqueueConversationPrewarm: fail, enqueueFormRecommendation: fail,
  });
  const events = new ConversationEventService(prisma, cache, conversations);
  const files = new FileService(prisma, conversations, storage, audit, config, cache, {
    enqueueObjectDelete: fail, enqueueWorkspaceDirectoryRemoval: fail,
  });
  const htmlPreviews = new HtmlPreviewService(new WebArtifactResources(new WebSiteRepository(prisma), storage),
    new RedisHtmlPreviewSessionStore(cache), async id => Boolean(await prisma.user.count({ where: { id, status: "active" } })));
  await app.register(jwt, { secret: randomUUID(), sign: { expiresIn: "5m" } });
  await app.register(authenticationPlugin, { prisma });
  app.setErrorHandler((error, request, reply) => sendAppError(reply, request, error));
  const prefix = "/api/v1/conversations";
  const services = { config, conversations, events, files, redis: cache } as AppServices;
  await app.register(conversationRoutes, { prefix, services });
  await app.register(fileRoutes, { prefix, services });
  await app.register(sseRoutes, { prefix, services });
  await app.register(htmlPreviewRoutes, { prefix, service: htmlPreviews, conversations });
  await app.register(htmlPreviewResourceRoutes, { prefix: "/html-preview", service: htmlPreviews });
  await registerLocalObjectStorageRoutes(app, storage);

  const user = (name: string) => prisma.user.create({
    data: { email: `${name}@example.test`, name, role: "user", status: "active" },
  });
  const [owner, other] = await Promise.all([user("owner"), user("other")]);
  const headers = { authorization: `Bearer ${app.jwt.sign({
    sub: owner.id, email: owner.email, role: owner.role, auth_valid_after: owner.authValidAfter.toISOString(),
  })}` };
  const add = (ownerId: string, title: string, date: string, archiveStatus = "active", executionTarget?: "local") =>
    prisma.conversation.create({
      data: {
        ownerId, title, titleSource: "manual", updatedAt: new Date(date), archiveStatus,
        archivedAt: archiveStatus === "archived" ? new Date(date) : null,
        runtimeGeneration: randomUUID(), workspaceRelPath: `${ownerId}/home/workspace`,
        ...(executionTarget ? { executionTarget } : {}),
      },
    });
  const [foreign, legacy, a, middleLegacy, b, archivedLegacy, archivedCloud] = await Promise.all([
    add(other.id, "Searchable other-account cloud", "2026-11-30T11:01:00.000Z"),
    add(owner.id, "Searchable legacy local", "2026-11-30T11:00:00.000Z", "active", "local"),
    add(owner.id, "Searchable old cloud with default target", "2026-11-30T10:00:00.000Z"),
    add(owner.id, "Searchable middle local", "2026-11-30T09:00:00.000Z", "active", "local"),
    add(owner.id, "Cloud result from body only", "2026-11-30T08:00:00.000Z"),
    add(owner.id, "Searchable archived local", "2026-11-30T07:00:00.000Z", "archived", "local"),
    add(owner.id, "Searchable archived cloud", "2026-11-30T06:00:00.000Z", "archived"),
  ]);
  const thread = "proof-cloud-thread";
  await prisma.conversation.update({ where: { id: b.id }, data: { codexThreadId: thread, updatedAt: b.updatedAt } });
  const turn = await prisma.conversationTurn.create({
    data: {
      conversationId: b.id, submittedBy: owner.id, sequenceNo: 1, codexThreadId: thread,
      codexTurnId: "proof-cloud-turn", status: "completed", submitMode: "normal",
      capabilityGeneration: "a".repeat(64), capabilitiesJson: [], startedAt: b.updatedAt, completedAt: b.updatedAt,
    },
  });
  await prisma.conversationMessage.create({
    data: { conversationId: b.id, turnId: turn.id, sequenceNo: 1, role: "user", contentText: "Searchable history." },
  });

  const request = (suffix: string) => app.inject({ method: "GET", url: `/api/v1/conversations${suffix}`, headers });
  const readPage = async (query: string) => {
    const response = await request(query);
    assert.equal(response.statusCode, 200, response.body);
    return z.object({ data: z.object({
      items: z.array(z.object({ id: z.uuid(), execution_target: z.enum(["cloud", "local"]) })),
      next_cursor: z.string().nullable(), total_count: z.number().optional(),
    }) }).parse(response.json()).data;
  };
  for (const search of ["", "&search=searchable"]) {
    const query = `?execution_target=cloud&limit=1${search}`;
    const first = await readPage(query);
    assert.deepEqual(first.items, [{ id: a.id, execution_target: "cloud" }]);
    assert.ok(first.next_cursor);
    const second = await readPage(`${query}&cursor=${encodeURIComponent(first.next_cursor)}`);
    assert.deepEqual(second.items, [{ id: b.id, execution_target: "cloud" }]);
    assert.equal(second.next_cursor, null);
  }
  assert.deepEqual(await readPage("?execution_target=cloud&archived=true&limit=1"), {
    items: [{ id: archivedCloud.id, execution_target: "cloud" }], next_cursor: null, total_count: 1,
  });
  const unfiltered = await readPage("?limit=3");
  assert.deepEqual(unfiltered.items.map(item => item.id), [legacy.id, a.id, middleLegacy.id]);
  assert.equal((await readPage("?archived=true&limit=1")).items[0]?.id, archivedLegacy.id);
  assert.equal((await readPage("?archived=true&limit=1")).total_count, 2);
  for (const id of [legacy.id, foreign.id]) {
    const denied = await request(`/${id}?execution_target=cloud`);
    assert.equal(denied.statusCode, 404);
    assert.equal(denied.json().error_code, "CONVERSATION_NOT_FOUND");
    assert.equal(denied.json().data, undefined);
  }
  const old = await request(`/${legacy.id}`);
  assert.equal(old.statusCode, 200, old.body);
  assert.equal(old.json().data.conversation.execution_target, "local");
  const detail = await request(`/${b.id}?execution_target=cloud&around_turn=1`);
  assert.equal(detail.statusCode, 200, detail.body);
  assert.equal(detail.json().data.messages[0].content_text, "Searchable history.");
  assert.equal(await prisma.conversation.count(), 7);
  console.log("PASS: PostgreSQL cloud-only list, title/message search, cursor continuation, archived count and authorized detail with seven mixed persisted rows.");

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const seed = async (conversation: typeof b, turnId: string) => {
    let sequenceNo = 0;
    const addFile = async (filename: string, mimeType: string, bytes: Buffer) => {
      const objectKey = `proof/${conversation.id}/${filename}`;
      await storage.putObject(objectKey, bytes, { "content-type": mimeType });
      const downloadCardEventId = randomUUID();
      const file = await prisma.conversationFile.create({ data: {
        conversationId: conversation.id, turnId, kind: "artifact", source: "agent_generated", status: "registered",
        filename, mimeType, storageBackend: "minio", minioObjectKey: objectKey, sizeBytes: bytes.length, downloadable: true, downloadCardEventId,
      } });
      const event = await prisma.conversationEvent.create({ data: {
        id: downloadCardEventId, conversationId: conversation.id, turnId, sequenceNo: ++sequenceNo, eventType: "conversation.artifact.created",
        visibility: "user_visible", sseEventId: `${conversation.id}:${sequenceNo}`,
        payloadJson: { schema_version: 1, file_id: file.id, display_name: filename, mime_type: mimeType, size_bytes: bytes.length },
      } });
      return { file, eventId: event.sseEventId };
    };
    const { file: document, eventId } = await addFile("report.txt", "text/plain", Buffer.from(`report for ${conversation.title}`));
    const { file: image } = await addFile("report.png", "image/png", png);
    const { file: html } = await addFile("report.html", "text/html", Buffer.from(`<h1>${conversation.title}</h1>`));
    return { conversation, document, image, html, eventId };
  };
  const seedOtherThread = async (conversation: typeof b) => {
    const codexThreadId = `proof-thread-${conversation.id}`;
    await prisma.conversation.update({ where: { id: conversation.id }, data: { codexThreadId } });
    const record = await prisma.conversationTurn.create({ data: {
      conversationId: conversation.id, submittedBy: conversation.ownerId, sequenceNo: 1, codexThreadId,
      codexTurnId: `proof-turn-${conversation.id}`, status: "completed", submitMode: "normal",
      capabilityGeneration: "a".repeat(64), capabilitiesJson: [], startedAt: conversation.updatedAt, completedAt: conversation.updatedAt,
    } });
    return seed(conversation, record.id);
  };
  const [cloud, local, foreignCloud] = await Promise.all([seed(b, turn.id), seedOtherThread(legacy), seedOtherThread(foreign)]);
  const target = "?execution_target=cloud";
  const artifact = (probe: typeof cloud, file: typeof cloud.document, suffix: string) =>
    `${prefix}/${probe.conversation.id}/files/${file.id}/${suffix}${target}`;
  const listeners = await app.listen({ host: "127.0.0.1", port: 0 });
  const eventsPath = (probe: typeof cloud) => `/${probe.conversation.id}/events`;
  const open = (probe: typeof cloud, payload: { session_id?: string } = {}, query = true) => app.inject({
    method: "POST", headers, payload, url: query ? artifact(probe, probe.html, "html-preview") : `${prefix}/${probe.conversation.id}/files/${probe.html.id}/html-preview`,
  });
  const stream = new AbortController();
  try {
    const incoming = await fetch(`${listeners}${prefix}${eventsPath(cloud)}${target}`, {
      headers, signal: AbortSignal.any([stream.signal, AbortSignal.timeout(5_000)]),
    });
    assert.equal(incoming.status, 200);
    assert(incoming.body);
    const reader = incoming.body.getReader();
    const decoder = new TextDecoder();
    let frames = "";
    const readUntil = async (marker: string) => {
      while (!frames.includes(marker)) {
        const chunk = await reader.read();
        assert(!chunk.done, "cloud SSE terminated before the expected event");
        frames += decoder.decode(chunk.value, { stream: true });
      }
    };
    await readUntil("\n\n");
    assert(frames.startsWith(`id: ${cloud.eventId}\nevent: conversation.artifact.created\n`));
    const created = await prisma.conversationEvent.create({ data: {
      conversationId: cloud.conversation.id, turnId: turn.id, sequenceNo: 4,
      eventType: "conversation.step.completed", visibility: "user_visible", sseEventId: `${cloud.conversation.id}:4`,
      payloadJson: { schema_version: 1, item_id: "proof-step", action: "proof", safe_summary: "Cloud step completed" },
    } });
    await cache.publishConversationEvent(cloud.conversation.id, {
      id: created.id, conversation_id: created.conversationId, turn_id: created.turnId,
      sequence_no: Number(created.sequenceNo), event_type: created.eventType, visibility: created.visibility,
      sse_event_id: created.sseEventId, payload: created.payloadJson, created_at: created.createdAt.toISOString(),
    });
    await readUntil(`id: ${created.sseEventId}\nevent: conversation.step.completed\n`);
    while (!frames.endsWith("\n\n")) {
      const chunk = await reader.read();
      assert(!chunk.done, "cloud SSE terminated before its event frame was complete");
      frames += decoder.decode(chunk.value, { stream: true });
    }
    assert(frames.includes("Cloud step completed"));
  } finally {
    stream.abort();
  }

  const cloudHistory = await request(`${eventsPath(cloud)}/history${target}`);
  assert.equal(cloudHistory.statusCode, 200, cloudHistory.body);
  assert.equal(cloudHistory.json().data.items[0].sse_event_id, cloud.eventId);
  const oldHistory = await request(`${eventsPath(local)}/history`);
  assert.equal(oldHistory.statusCode, 200, oldHistory.body);
  assert.equal(oldHistory.json().data.items[0].sse_event_id, local.eventId);

  const readerContent = await app.inject({ headers, url: artifact(cloud, cloud.document, "content") });
  assert.equal(readerContent.statusCode, 200, readerContent.body);
  assert.equal(readerContent.body, `report for ${cloud.conversation.title}`);
  const download = await app.inject({ headers, url: artifact(cloud, cloud.document, "download") });
  assert.equal(download.statusCode, 200, download.body);
  assert.match(String(download.headers["content-disposition"]), /^attachment;/u);
  assert.equal(download.body, readerContent.body);
  for (const [file, suffix] of [[cloud.image, "preview"], [cloud.image, "download"]] as const) {
    const signed = await app.inject({ method: "POST", headers, url: artifact(cloud, file, suffix) });
    assert.equal(signed.statusCode, 200, signed.body);
    const link = new URL(signed.json().data.url);
    const served = await app.inject(`${link.pathname}${link.search}`);
    assert.deepEqual(served.rawPayload, png);
  }
  const preview = await open(cloud);
  assert.equal(preview.statusCode, 200, preview.body);
  const previewData = preview.json().data;
  const reused = await open(cloud, { session_id: previewData.session_id });
  assert.equal(reused.statusCode, 200, reused.body);
  assert.equal(reused.json().data.entry_url, previewData.entry_url);
  const htmlEntry = await app.inject(previewData.entry_url);
  assert.equal(htmlEntry.statusCode, 200, htmlEntry.body);
  assert(htmlEntry.body.includes(cloud.conversation.title));
  const legacyPreview = await open(local, {}, false);
  assert.equal(legacyPreview.statusCode, 200, legacyPreview.body);

  for (const probe of [local, foreignCloud]) {
    const deniedStream = await fetch(`${listeners}${prefix}${eventsPath(probe)}${target}`, { headers, signal: AbortSignal.timeout(5_000) });
    assert.equal(deniedStream.status, 404);
    assert.equal((await deniedStream.json() as { error_code: string }).error_code, "CONVERSATION_NOT_FOUND");
    const deniedRequests = [
      request(`${eventsPath(probe)}/history${target}`),
      app.inject({ headers, url: artifact(probe, probe.document, "content") }),
      app.inject({ headers, url: artifact(probe, probe.document, "download") }),
      app.inject({ method: "POST", headers, url: artifact(probe, probe.image, "download") }),
      app.inject({ method: "POST", headers, url: artifact(probe, probe.image, "preview") }),
      open(probe),
      open(probe, { session_id: legacyPreview.json().data.session_id }),
    ];
    for (const denied of await Promise.all(deniedRequests)) {
      assert.equal(denied.statusCode, 404, denied.body);
      assert.equal(denied.json().error_code, "CONVERSATION_NOT_FOUND");
      assert.equal(denied.json().data, undefined);
    }
  }
  const wrongFile = await app.inject({ headers, url: artifact(cloud, local.document, "content") });
  assert.equal(wrongFile.statusCode, 404);
  assert.equal(wrongFile.json().error_code, "ARTIFACT_NOT_FOUND");
  console.log("PASS: real PostgreSQL, Redis and local object storage verified cloud-only SSE replay and live fan-out, history, preview/content, streamed and signed downloads, HTML open/renewal, indistinguishable 404s for local and foreign records, and legacy unscoped history/preview compatibility.");
} finally {
  await app.close();
  await prisma.$disconnect();
  await cacheFixture?.close();
  if (started) await exec("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"], { timeout: 30_000 });
  await rm(scratch, { recursive: true, force: true });
}
