import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { createPrismaClient } from "../../src/db.js";
import { CreditLimitService } from "../../src/modules/usage/credit-limit.js";
import type { ModelUsageCapture } from "../../src/modules/usage/model-usage.js";
import { UsageAnalyticsService } from "../../src/modules/usage/service.js";

const execute = promisify(execFile);
const repository = fileURLToPath(new URL("../../../../", import.meta.url));
const migrations = join(repository, "prisma/migrations");
const migration = "20261201193000_add_desktop_local_model_usage";
const port = await new Promise<number>((resolve, reject) => {
  const server = createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    server.close(error => {
      if (error) reject(error);
      else if (!address || typeof address === "string") reject(new Error("Missing test port"));
      else resolve(address.port);
    });
  });
});
const url = new URL(`postgresql://127.0.0.1:${port}/postgres`);
url.username = userInfo().username;
const workspace = await mkdtemp(join(tmpdir(), "ls-local-usage-pg-"));
const data = join(workspace, "data");
const previous = join(workspace, "previous");
const db = createPrismaClient(url.toString(), { log: [] });
let started = false;

try {
  // This disposable database is the only target for both migration passes.
  await execute("initdb", ["-D", data, "--auth=trust", "--encoding=UTF8", "--no-locale"], { timeout: 30_000 });
  await execute("pg_ctl", [
    "-D", data, "-l", join(workspace, "server.log"), "-w", "start",
    "-o", `-h 127.0.0.1 -p ${port} -c unix_socket_directories='' -c timezone=UTC`,
  ], { timeout: 30_000 });
  started = true;
  for (const entry of await readdir(migrations, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name < migration) {
      await cp(join(migrations, entry.name), join(previous, entry.name), { recursive: true });
    }
  }
  const migrate = (migrationsPath: string) => execute("pnpm", [
    "exec", "prisma", "migrate", "deploy", "--config", "apps/api/test/integration/prisma.config.ts",
  ], {
    cwd: repository, timeout: 120_000,
    env: { ...process.env, DATABASE_URL: url.toString(), LINKSENSE_TEST_MIGRATIONS_PATH: migrationsPath },
  });
  await migrate(previous);
  const owner = await db.user.create({
    data: { email: "local-usage@example.test", name: "Local Usage", role: "user", status: "active" },
  });
  const recorder = new UsageAnalyticsService(db);
  const localUsage = {
    requestId: randomUUID(), ownerId: owner.id, model: "local-model-fixture",
    workload: "assistant_response", modelKind: "generation", measurementMethod: "provider",
    tokenUsage: { totalTokens: 15, inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, reasoningOutputTokens: 0 },
    pricing: {
      input_price_per_million: "10",
      cached_input_price_per_million: "2",
      output_price_per_million: "20",
    },
  } satisfies ModelUsageCapture;
  const conversation = await db.conversation.create({
    data: { ownerId: owner.id, title: "Existing browser intent", titleSource: "manual", archiveStatus: "active", executionTarget: "cloud", workspaceRelPath: "existing-browser-intent", runtimeGeneration: randomUUID() },
  });
  const insertPriorWorkloads = async () => {
    for (const [workload, modelKind] of [
      ["document_embedding", "embedding"], ["query_embedding", "embedding"], ["rerank", "rerank"],
      ["memory_generation", "generation"], ["task_title_generation", "generation"], ["image_generation", "image"],
    ] as const) {
      assert.deepEqual(await recorder.recordModelUsage({
        ...localUsage, requestId: randomUUID(), model: `fixture-${workload}`, workload, modelKind,
      }), { recorded: true });
    }
  };
  const storedUsage = () => db.modelUsageRecord.findMany({ orderBy: { workload: "asc" } });
  await insertPriorWorkloads();
  const historical = await storedUsage();
  const historicalIds = new Set(historical.map(record => record.id));
  assert.equal(historical.length, 6);
  await assert.rejects(recorder.recordModelUsage(localUsage), /model_usage_records_(?:workload|model_kind)_check/u);
  assert.equal(await db.modelUsageRecord.count(), 6);

  const browserIntentId = randomUUID();
  await db.$executeRaw`
    ALTER TABLE model_usage_records
      DROP CONSTRAINT model_usage_records_model_kind_check,
      DROP CONSTRAINT model_usage_records_workload_check`;
  await db.$executeRaw`
    ALTER TABLE model_usage_records ADD CONSTRAINT model_usage_records_model_kind_check CHECK (
      model_kind IN ('embedding', 'rerank', 'generation', 'image')
      AND (
        (workload IN ('document_embedding', 'query_embedding') AND model_kind = 'embedding')
        OR (workload = 'rerank' AND model_kind = 'rerank')
        OR (workload IN ('memory_generation', 'task_title_generation', 'browser_use_intent') AND model_kind = 'generation')
        OR (workload = 'image_generation' AND model_kind = 'image')
      )
    )`;
  await db.$executeRaw`
    ALTER TABLE model_usage_records ADD CONSTRAINT model_usage_records_workload_check CHECK (
      workload IN ('document_embedding', 'query_embedding', 'rerank', 'memory_generation',
        'task_title_generation', 'browser_use_intent', 'image_generation')
    )`;
  await db.$executeRaw`
    INSERT INTO model_usage_records (
      request_id, owner_id, conversation_id, operation, workload, model_kind, model,
      measurement_method, total_tokens, input_tokens, observed_at
    ) VALUES (
      ${browserIntentId}::uuid, ${owner.id}::uuid, ${conversation.id}::uuid,
      'browser_use_intent', 'browser_use_intent', 'generation', 'existing-browser-intent',
      'provider', 1, 1, CURRENT_TIMESTAMP
    )`;
  await migrate(migrations);
  assert.deepEqual(await recorder.recordModelUsage({
    ...localUsage, requestId: randomUUID(), conversationId: conversation.id,
    workload: "browser_use_intent", operation: "browser_use_intent",
  }), { recorded: true });
  assert.equal((await db.modelUsageRecord.findUniqueOrThrow({ where: { requestId: browserIntentId } })).workload, "browser_use_intent");
  const preserved = (await storedUsage()).filter(record => historicalIds.has(record.id));
  assert.deepEqual(preserved, historical);
  await insertPriorWorkloads();
  assert.deepEqual(await recorder.recordModelUsage(localUsage), { recorded: true });
  assert.deepEqual(await recorder.recordModelUsage(localUsage), { recorded: false });
  const recorded = await db.modelUsageRecord.findUniqueOrThrow({ where: { requestId: localUsage.requestId } });
  assert.equal(recorded.conversationId, null);
  assert.equal(recorded.turnId, null);
  assert.equal(recorded.usedCreditMicros, 20_000n);
  await assert.rejects(db.modelUsageRecord.update({
    where: { requestId: localUsage.requestId }, data: { modelKind: "embedding" },
  }), /model_usage_records_model_kind_check/u);
  const credits = await new CreditLimitService(db, { timeZone: "UTC" }).personalOverview(owner.id);
  assert.equal(credits.used, "0.28");
  assert.equal(await db.modelUsageRecord.count({ where: { requestId: localUsage.requestId, conversationId: null } }), 1);
  assert.equal(await db.conversationTurn.count(), 0);
  console.log("Desktop local usage verified on PostgreSQL: preserved all prior workloads, admitted standalone usage once, and counted its credits.");
} finally {
  await db.$disconnect();
  if (started) await execute("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"], { timeout: 30_000 });
  await rm(workspace, { recursive: true, force: true });
}
