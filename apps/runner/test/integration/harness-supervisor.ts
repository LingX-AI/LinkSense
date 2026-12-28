import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Client } from "pg";
import pino from "pino";
import { z } from "zod";

import {
  harnessSessionBindingSchema,
  type HarnessSessionBinding,
} from "@linksense/shared";

import { attachHarnessSandboxChannel } from "../../src/controller/harness-sandbox-channel.js";
import { HarnessSupervisor } from "../../src/controller/harness-supervisor.js";
import { HttpRunnerEventSink } from "../../src/event-sink.js";
import { DurableTurnProjector } from "../../src/harness/durable-projection.js";
import { ModelGateway } from "../../src/model-gateway/model-gateway.js";
import { WorkspaceManager } from "../../src/workspace/workspace-manager.js";
import {
  assertWorldTestDatabaseUrl,
  parseWorldEncryptionKeys,
  WORLD_TEST_DB_PREFIX,
  WORLD_TEST_MODEL,
  WORLD_TEST_PROVIDER_API_KEY,
  WORLD_TEST_ROLE_PREFIX,
} from "./harness-world-postgres-fixture.js";

const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
const MODEL = WORLD_TEST_MODEL;
const FIXTURE_PROVIDER_API_KEY = WORLD_TEST_PROVIDER_API_KEY;
const cleanups: Array<() => Promise<void> | void> = [];

async function provisionDatabase() {
  const adminUrl = process.env.WORKFLOW_POSTGRES_URL;
  if (!adminUrl) throw new Error("WORKFLOW_POSTGRES_URL is required");
  const rawKeys = process.env.WORKFLOW_POSTGRES_ENCRYPTION_KEYS;
  if (!rawKeys) throw new Error("WORKFLOW_POSTGRES_ENCRYPTION_KEYS is required");
  const encryptionKeys = parseWorldEncryptionKeys(rawKeys);
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  const role = `${WORLD_TEST_ROLE_PREFIX}${randomBytes(4).toString("hex")}`;
  const database = `${WORLD_TEST_DB_PREFIX}${randomBytes(4).toString("hex")}`;
  const password = randomBytes(18).toString("hex");
  try {
    await admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}' CREATEDB`);
    await admin.query(`GRANT "${role}" TO CURRENT_USER WITH SET TRUE`);
    await admin.query(`CREATE DATABASE "${database}" OWNER "${role}"`);
  } finally {
    await admin.end();
  }
  const target = new URL(adminUrl);
  target.username = role;
  target.password = password;
  target.pathname = `/${database}`;
  const url = target.toString();
  assertWorldTestDatabaseUrl(url, process.env.DATABASE_URL);
  return { url, database, role, adminUrl, encryptionKeys };
}

async function dropDatabase(provisioned: { database: string; role: string; adminUrl: string }) {
  const admin = new Client({ connectionString: provisioned.adminUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS "${provisioned.database}" WITH (FORCE)`);
    await admin.query(`DROP ROLE IF EXISTS "${provisioned.role}"`);
  } finally {
    await admin.end();
  }
}

async function main() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "linksense-supervisor-it-")));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const cloudAdmin = await provisionDatabase();
  cleanups.push(() => (process.env.WORKFLOW_KEEP_DB === "1" ? undefined : dropDatabase(cloudAdmin)));

  const logger = pino({ enabled: false });
  const upstreamRequests: Array<{ body: Record<string, unknown>; raw: string }> = [];
  const upstream = createServer((request, response) => {
    void (async () => {
      if (request.method !== "POST" || request.url !== "/v1/responses") {
        response.writeHead(404).end();
        return;
      }
      if (request.headers.authorization !== `Bearer ${FIXTURE_PROVIDER_API_KEY}`) {
        response.writeHead(401).end();
        return;
      }
      let raw = "";
      for await (const chunk of request) raw += String(chunk);
      const body = JSON.parse(raw) as Record<string, unknown>;
      upstreamRequests.push({ body, raw });
      const index = upstreamRequests.length - 1;
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      let sequence = 0;
      const write = (type: string, data: Record<string, unknown>) => {
        response.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...data })}\n\n`);
      };
      const base = { id: `resp_${index}`, object: "response", model: MODEL, created_at: 1 };
      if (index < 2) {
        const toolItem = index === 0
          ? {
              type: "function_call",
              id: "fc_1",
              call_id: "call_read_evidence",
              name: "readFile",
              arguments: JSON.stringify({ path: "evidence.txt" }),
              status: "completed",
            }
          : {
              type: "function_call",
              id: "fc_2",
              call_id: "call_mcp_echo",
              name: "mcp__core__echo",
              arguments: JSON.stringify({ text: "mcp-ok" }),
              status: "completed",
            };
        write("response.created", { response: { ...base, status: "in_progress", output: [] } });
        write("response.output_item.added", { output_index: 0, item: { ...toolItem, arguments: "", status: "in_progress" } });
        write("response.function_call_arguments.delta", { output_index: 0, item_id: toolItem.id, delta: toolItem.arguments });
        write("response.output_item.done", { output_index: 0, item: toolItem });
        write("response.completed", { response: { ...base, output: [toolItem], status: "completed", usage: usage } });
      } else {
        const answer = "Supervisor read the restricted file, called mcp:test-ok, and streamed this answer.";
        const itemId = `msg_${index}`;
        const item = { type: "message", id: itemId, role: "assistant", status: "completed", content: [{ type: "output_text", text: answer, annotations: [] }] };
        write("response.created", { response: { ...base, status: "in_progress", output: [] } });
        write("response.output_item.added", { output_index: 0, item: { type: "message", id: itemId, role: "assistant", status: "in_progress", content: [] } });
        write("response.output_text.delta", { output_index: 0, content_index: 0, item_id: itemId, delta: "Supervisor read the restricted file, called mcp:test-ok, " });
        write("response.output_text.delta", { output_index: 0, content_index: 0, item_id: itemId, delta: "and streamed this answer." });
        write("response.output_item.done", { output_index: 0, item });
        write("response.completed", { response: { ...base, output: [item], status: "completed", usage: usage } });
      }
      response.end();
    })().catch((error: unknown) => {
      response.writeHead(500).end(error instanceof Error ? error.message : "upstream error");
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => {
    upstream.closeAllConnections();
    upstream.close(() => resolve());
  }));
  const upstreamAddress = upstream.address();
  if (!upstreamAddress || typeof upstreamAddress === "string") throw new Error("no upstream port");
  const upstreamBaseUrl = `http://127.0.0.1:${upstreamAddress.port}/v1`;

  const gateway = new ModelGateway({ logger });
  await gateway.start();
  cleanups.push(() => gateway.close());

  const ownerId = randomUUID();
  const conversationId = randomUUID();
  const runtimeGeneration = randomUUID();
  const projectionTurnId = randomUUID();
  const sessionId = randomUUID();
  const secret = "s".repeat(40);
  const home = path.join(root, "owner", "home");
  const workspace = path.join(home, "workspace");
  await mkdir(workspace, { recursive: true });
  const evidenceMarker = `EVIDENCE-${randomBytes(5).toString("hex").toUpperCase()}`;
  await writeFile(path.join(workspace, "evidence.txt"), `line one\n${evidenceMarker}\n`, "utf8");

  // Worker-local Streamable HTTP MCP fixture. In Docker this endpoint lives
  // inside the owner's Worker network namespace; the test runs the Worker
  // channel in-process because Docker is unavailable on the host.
  const mcpCalls: string[] = [];
  const mcpServer = new McpServer({ name: "core", version: "1.0.0" });
  mcpServer.registerTool(
    "echo",
    { description: "Echo a marker through the core MCP server", inputSchema: { text: z.string() } },
    async ({ text }) => {
      mcpCalls.push(text);
      return { content: [{ type: "text", text: `mcp:${text}` }] };
    },
  );
  const mcpTransport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
  });
  await mcpServer.connect(mcpTransport);
  const mcpHttp = createServer((request, response) => {
    void (async () => {
      if (request.method === "POST") {
        let raw = "";
        for await (const chunk of request) raw += String(chunk);
        await mcpTransport.handleRequest(request, response, JSON.parse(raw));
        return;
      }
      await mcpTransport.handleRequest(request, response);
    })().catch((error: unknown) => {
      if (!response.headersSent) response.writeHead(500);
      response.end(error instanceof Error ? error.message : "mcp error");
    });
  });
  await new Promise<void>((resolve) => mcpHttp.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    await mcpTransport.close();
    await new Promise<void>((resolve) => {
      mcpHttp.closeAllConnections();
      mcpHttp.close(() => resolve());
    });
  });
  const mcpAddress = mcpHttp.address();
  if (!mcpAddress || typeof mcpAddress === "string") throw new Error("no mcp port");
  const mcpServerUrl = `http://127.0.0.1:${mcpAddress.port}/mcp`;

  const fence = { ownerInstanceId: "integration-test", ownerLeaseEpoch: 1 };
  const turnScope = {
    ownerId,
    projectionTurnId,
    runtimeGeneration,
    harness: "ai-sdk" as const,
    workspacePath: "workspace",
    readableAttachmentPaths: [],
    fence,
    get lease() { return lease; },
  };
  const channelServer = createServer((_request, response) => response.writeHead(404).end());
  const channel = attachHarnessSandboxChannel(channelServer, {
    sharedSecret: secret,
    modelGatewayBaseUrl: gateway.baseUrl,
    getTurnScope: id => id === conversationId ? turnScope : undefined,
    workspaceManager: {
      ownerFor: () => ownerId,
      pathsFor() {
        return {
          home,
          ownerControl: path.join(root, "owner", "control"),
          control: path.join(root, "owner", "control", "workspaces", conversationId),
          taskControl: path.join(root, "owner", "control", "workspaces", conversationId),
          workspace,
          codexHome: path.join(home, ".codex"),
        };
      },
      readRuntimeGeneration: async () => runtimeGeneration,
    },
  });
  await new Promise<void>((resolve) => channelServer.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    await channel.close();
    channelServer.closeAllConnections();
    await new Promise<void>((resolve) => channelServer.close(() => resolve()));
  });
  const channelAddress = channelServer.address();
  if (!channelAddress || typeof channelAddress === "string") throw new Error("no channel port");
  const workerEndpoint = `http://127.0.0.1:${channelAddress.port}`;

  const deploymentId = "linksense-supervisor-it-v1";
  let binding: HarnessSessionBinding = harnessSessionBindingSchema.parse({
    ownerId,
    conversationId,
    runtimeGeneration,
    harness: "ai-sdk",
    agentId: "linksense-ai-sdk-v1",
    sessionId,
    sandboxId: sessionId,
    runId: null,
    deploymentId,
    projectionTurnId,
    submissionId: null,
    operationFingerprint: "supervisor-it-fingerprint",
    phase: "reserved",
    revision: 1,
    ...fence,
    ownerLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    providerRevision: null,
    capabilityGeneration: null,
    mcpGeneration: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  const attachCalls: unknown[] = [];
  let releaseCalls = 0;
  const supervisor = await HarnessSupervisor.create({
    logger,
    ownerInstanceId: fence.ownerInstanceId,
    sharedSecret: secret,
    worldSettings: {
      connectionString: cloudAdmin.url,
      encryptionKeys: cloudAdmin.encryptionKeys,
      deploymentId,
      queueConcurrency: 1,
      maxPoolSize: 4,
    },
    bindingClient: {
      async probe() {},
      async pendingRun(input) {
        return { pending: input.runId === binding.runId && binding.phase === "active" };
      },
      async attach(input) {
        attachCalls.push(input);
        assert.equal(input.deploymentId, deploymentId);
        return { disposition: "executable", reasonCode: null, binding };
      },
      async reserve() {
        throw new Error("not used");
      },
      async advance(input) {
        assert.equal(input.expectedRevision, binding.revision);
        assert.equal(input.expectedLeaseEpoch, binding.ownerLeaseEpoch);
        binding = { ...binding, revision: binding.revision + 1,
          phase: input.phase ?? binding.phase, runId: input.runId ?? binding.runId };
        return { applied: true, binding };
      },
      async claim() {
        return { binding };
      },
      async release() {
        return { binding };
      },
    },
    openWorkerEndpoint: async () => ({
      endpoint: workerEndpoint,
      release: async () => {
        releaseCalls += 1;
      },
    }),
  });

  cleanups.push(() => supervisor.close());

  const projectionRoot = await mkdtemp(path.join(tmpdir(), "linksense-supervisor-projection-"));
  cleanups.push(() => rm(projectionRoot, { recursive: true, force: true }));
  const projectionWorkspace = new WorkspaceManager(projectionRoot, undefined, { fixedOwnerId: ownerId });
  const projectedBatches: Array<{ events: Array<{ deliveryId: string; event: { eventType: string; payload?: unknown } }> }> = [];
  const projectionFetch: typeof fetch = async (input, init) => {
    const pathname = new URL(String(input)).pathname;
    if (pathname === "/internal/runner/events") {
      const body = JSON.parse(String(init?.body)) as { events: Array<{ deliveryId: string; event: never }> };
      const seen = new Set(projectedBatches.flatMap(batch => batch.events.map(entry => entry.deliveryId)));
      const fresh = body.events.filter(entry => !seen.has(entry.deliveryId));
      if (fresh.length > 0) projectedBatches.push({ events: fresh });
      return new Response(JSON.stringify({
        success: true,
        data: { accepted_delivery_ids: body.events.map(entry => entry.deliveryId) },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ success: true, data: {} }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const projectionSink = new HttpRunnerEventSink("http://api.local", "shared-secret", projectionWorkspace, {
    fetch: projectionFetch,
    retryBaseMs: 1,
    retryMaxMs: 5,
  });
  cleanups.push(() => projectionSink.close());
  const projectorRef: { current?: DurableTurnProjector } = {};

  const lease = gateway.issueLease({
    conversationId,
    ownerId,
    revision: 1,
    upstreamBaseUrl,
    apiKey: FIXTURE_PROVIDER_API_KEY,
    protocolMode: "native_responses",
    model: MODEL,
    onHarnessUsage: async (payload) => {
      if (projectorRef.current) await projectorRef.current.usage(payload);
    },
    pricing: {
      input_price_per_million: "0",
      cached_input_price_per_million: "0",
      output_price_per_million: "0",
    },
  });
  cleanups.push(() => lease.release());

  const opened = await supervisor.openSession({
    ownerId,
    conversationId,
    runtimeGeneration,
    harness: "ai-sdk",
    model: MODEL,
    reasoningEffort: "high",
    gatewayToken: lease.token,
    workspaceHeader: turnScope.workspacePath,
    mcpServers: { core: { url: mcpServerUrl } },
  });
  assert.equal(opened.sessionId, sessionId);
  assert.equal(opened.runId.length > 0, true);
  assert.equal(attachCalls.length, 1);
  await supervisor.advanceBinding(sessionId, { runId: opened.runId, phase: "active" });

  const projector = await DurableTurnProjector.open({
    conversationId,
    harness: "ai-sdk",
    runtimeGeneration,
    turnId: projectionTurnId,
    submissionId: null,
    sink: projectionSink,
  });
  projectorRef.current = projector;

  const submitted = await supervisor.prompt({
    sessionId,
    prompt: "Inspect evidence.txt and report the marker.",
  });
  const stream = await supervisor.readStream(sessionId, {
    type: "submission",
    submissionId: submitted.submissionId,
  });
  // The World queue may already own the session. A competing drive must skip.
  const drives = Promise.all([
    supervisor.drive(sessionId),
    supervisor.drive(sessionId),
  ]);
  const partTypes: Record<string, number> = {};
  const deltas: string[] = [];
  let streamingText = "";
  for await (const part of stream.fullStream) {
    const type = String((part as { type?: unknown }).type);
    partTypes[type] = (partTypes[type] ?? 0) + 1;
    if (type === "text-delta") {
      const text = (part as { text?: unknown }).text;
      if (typeof text === "string") {
        deltas.push(text);
        streamingText += text;
        await projector.pushText(streamingText);
      }
    }
    if (type === "tool-call") {
      await projector.toolStarted(String((part as { toolCallId: string }).toolCallId), String((part as { toolName: string }).toolName));
    }
    if (type === "tool-result" || type === "tool-error" || type === "tool-output-denied") {
      await projector.toolCompleted(String((part as { toolCallId: string }).toolCallId), String((part as { toolName: string }).toolName));
    }
    if (type === "tool-error") {
      throw new Error(`unexpected tool-error: ${JSON.stringify(part)}`);
    }
  }
  const driveOutcomes = await drives;
  const finalText = await stream.text;
  assert.equal(finalText, "Supervisor read the restricted file, called mcp:test-ok, and streamed this answer.");
  assert.equal(deltas.join(""), finalText);
  assert.ok((partTypes["tool-result"] ?? 0) >= 2, `expected two tool-result parts, got ${JSON.stringify(partTypes)}`);
  assert.ok(driveOutcomes.includes("skipped"), "at most one concurrent drive may run");
  assert.equal(await supervisor.drive(sessionId), "skipped", "a finished submission must not run again");
  assert.equal(upstreamRequests.length, 3);
  assert.match(upstreamRequests[1]!.raw, new RegExp(evidenceMarker, "u"));
  assert.match(upstreamRequests[1]!.raw, /function_call_output|call_read_evidence/u);
  assert.deepEqual(mcpCalls, ["mcp-ok"]);
  assert.match(upstreamRequests[2]!.raw, /mcp:mcp-ok/u);

  // Simulate a Controller restart mid-projection: reopening from the durable
  // watermark must not append duplicate text, tool or terminal events.
  await projector.complete(finalText, "completed");
  const reopened = await DurableTurnProjector.open({
    conversationId,
    harness: "ai-sdk",
    runtimeGeneration,
    turnId: projectionTurnId,
    submissionId: submitted.submissionId,
    sink: projectionSink,
  });
  await reopened.pushText(finalText);
  await reopened.complete(finalText, "completed");
  await projectionSink.flushConversation(conversationId, 5_000);
  const projected = projectedBatches.flatMap(batch => batch.events);
  const projectedDeltas = projected
    .filter(({ event }) => event.eventType === "conversation.message.delta")
    .map(({ event }) => String((event.payload as { delta?: unknown }).delta ?? ""));
  assert.equal(projectedDeltas.join(""), finalText);
  const projectedCompleted = projected.filter(({ event }) => event.eventType === "conversation.message.completed");
  assert.equal(projectedCompleted.length, 1);
  const projectedTerminals = projected.filter(({ event }) => event.eventType === "conversation.status.changed");
  assert.equal(projectedTerminals.length, 1);
  assert.equal((projectedTerminals[0]!.event.payload as { turn_status?: unknown }).turn_status, "completed");
  assert.equal(projected.filter(({ event }) => event.eventType === "conversation.tool.started").length, 2);
  assert.equal(projected.filter(({ event }) => event.eventType === "conversation.tool.completed").length, 2);
  assert.ok(projected.filter(({ event }) => event.eventType === "linksense/harness/usage").length >= 1);
  await reopened.fail();
  await projectionSink.flushConversation(conversationId, 5_000);
  assert.equal(projectedBatches.flatMap(batch => batch.events).filter(({ event }) => event.eventType === "conversation.status.changed").length, 1);

  await supervisor.close();
  assert.equal(releaseCalls, 1);

  // After shutdown the World pool and channel must be fully released.
  const check = new Client({ connectionString: cloudAdmin.url });
  await check.connect();
  try {
    const deadline = Date.now() + 3_000;
    for (;;) {
      const result = await check.query<{ conns: number; locked: number }>(
        `select
           (select count(*)::int from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()) as conns,
           (select count(*)::int from graphile_worker.jobs where locked_at is not null) as locked`,
      );
      const row = result.rows[0];
      assert.ok(row);
      if (row.conns === 0 && row.locked === 0) break;
      if (Date.now() > deadline) {
        assert.fail(`lingering world resources: ${JSON.stringify(row)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } finally {
    await check.end();
  }

  console.log(`[t4-supervisor] PASSED: deployment=${deploymentId} tool=${partTypes["tool-result"]} text=${JSON.stringify(finalText)}`);
}

main()
  .catch((error: unknown) => {
    console.error("[t4-supervisor] FAILED", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const cleanup of cleanups.reverse()) {
      await Promise.resolve()
        .then(() => cleanup())
        .catch((error: unknown) => {
          console.error("[t4-supervisor] cleanup failed", error);
          process.exitCode = 1;
        });
    }
    await dropTempRootCleanup();
  });

async function dropTempRootCleanup() {
  // `cleanups` includes database, servers and supervisor in reverse order.
  // Temporary workspace directories are cleaned by the OS temp policy; an
  // explicit removal keeps the integration run idempotent.
}
