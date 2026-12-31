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
const desktopUsage = "20261201193000_add_desktop_local_model_usage";
const desktopMigrations = new Set([
  desktopUsage,
  "20261207105900_stage_legacy_browser_intent_usage",
  "20261207110100_restore_legacy_browser_intent_usage",
  "20261212100000_add_desktop_handoff",
]);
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
  // Every migration target is created on this disposable Postgres instance.
  await execute("initdb", ["-D", data, "--auth=trust", "--encoding=UTF8", "--no-locale"], { timeout: 30_000 });
  await execute("pg_ctl", [
    "-D", data, "-l", join(workspace, "server.log"), "-w", "start",
    "-o", `-h 127.0.0.1 -p ${port} -c unix_socket_directories='' -c timezone=UTC`,
  ], { timeout: 30_000 });
  started = true;
  const main = join(workspace, "main");
  for (const entry of await readdir(migrations, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name < desktopUsage) {
      await cp(join(migrations, entry.name), join(previous, entry.name), { recursive: true });
    }
    if (!desktopMigrations.has(entry.name)) {
      await cp(join(migrations, entry.name), join(main, entry.name), { recursive: true });
    }
  }
  const migrate = (migrationsPath: string, target = url) => execute("pnpm", [
    "exec", "prisma", "migrate", "deploy", "--config", "apps/api/test/integration/prisma.config.ts",
  ], {
    cwd: repository, timeout: 120_000,
    env: { ...process.env, DATABASE_URL: target.toString(), LINKSENSE_TEST_MIGRATIONS_PATH: migrationsPath },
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

  // The early desktop server had applied only its local-usage migration.
  await cp(join(migrations, desktopUsage), join(previous, desktopUsage), { recursive: true });
  await migrate(previous);
  const conversationId = randomUUID();
  // The current Prisma conversation model needs ai_harness, which this schema predates.
  await db.$executeRaw`
    INSERT INTO conversations (id, owner_id, title, title_source, archive_status, workspace_rel_path, runtime_generation)
    VALUES (${conversationId}::uuid, ${owner.id}::uuid, 'Existing browser intent', 'manual', 'active',
      'existing-browser-intent', ${randomUUID()}::uuid)`;
  const browserIntentId = randomUUID();
  const ordinaryResponseId = randomUUID();
  for (const [requestId, workload] of [
    [browserIntentId, "browser_use_intent"],
    [ordinaryResponseId, "assistant_response"],
  ] as const) {
    assert.deepEqual(await recorder.recordModelUsage({
      ...localUsage, requestId, conversationId, workload, operation: "browser_use_intent",
    }), { recorded: true });
  }
  const findHistoricalBrowserRecords = () => db.modelUsageRecord.findMany({
    where: { requestId: { in: [browserIntentId, ordinaryResponseId] } }, orderBy: { requestId: "asc" },
  });
  const historicalBrowser = await findHistoricalBrowserRecords();
  assert.equal(historicalBrowser.length, 2);
  await migrate(migrations);
  assert.deepEqual(await findHistoricalBrowserRecords(), historicalBrowser);
  assert.deepEqual(await recorder.recordModelUsage({
    ...localUsage, requestId: randomUUID(), conversationId,
    workload: "browser_use_intent", operation: "browser_use_intent",
  }), { recorded: true });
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
  assert.equal(credits.used, "0.32");
  assert.equal(await db.modelUsageRecord.count({ where: { requestId: localUsage.requestId, conversationId: null } }), 1);
  assert.equal(await db.conversationTurn.count(), 0);
  const usageConstraints = (client: typeof db) => client.$queryRaw<{ name: string; definition: string }[]>`
    SELECT conname AS name, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
     WHERE conrelid = 'model_usage_records'::regclass
       AND conname IN ('model_usage_records_workload_check', 'model_usage_records_model_kind_check')
     ORDER BY conname`;
  const expected = await usageConstraints(db);
  assert.equal(expected.length, 2);
  assert.deepEqual(await db.$queryRaw`SELECT to_regclass('"_legacy_browser_intent_usage"') IS NULL AS cleaned`, [{ cleaned: true }]);

  await db.$executeRaw`CREATE DATABASE desktop_usage_fresh`;
  await db.$executeRaw`CREATE DATABASE desktop_usage_main`;
  for (const database of ["desktop_usage_fresh", "desktop_usage_main"]) {
    const target = new URL(url);
    target.pathname = `/${database}`;
    if (database === "desktop_usage_main") await migrate(main, target);
    await migrate(migrations, target);
    const client = createPrismaClient(target.toString(), { log: [] });
    try {
      assert.deepEqual(await usageConstraints(client), expected);
    } finally {
      await client.$disconnect();
    }
  }
  console.log("Desktop local usage verified on PostgreSQL: legacy records preserved, identical constraints on fresh and upgraded databases, and standalone credits counted once.");
} finally {
  await db.$disconnect();
  if (started) await execute("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"], { timeout: 30_000 });
  await rm(workspace, { recursive: true, force: true });
}
