import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { createPrismaClient } from "../../src/db.js";
import { AppError } from "../../src/lib/errors.js";
import { AssistantService } from "../../src/modules/assistant/service.js";

// Disposable databases only. Never load the application .env or use an existing database.
const execute = promisify(execFile);
const repositoryRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const migrationName = "20261209120000_personal_assistant";
const root = await mkdtemp(join(tmpdir(), "linksense-personal-assistant-"));
const historical = join(root, "migrations");
const migrations = join(repositoryRoot, "prisma/migrations");
const container = `linksense-personal-assistant-${randomUUID()}`;
const password = randomUUID();
let created = false;

const docker = async (...args: string[]): Promise<string> =>
  (await execute("docker", args, { timeout: 30_000 })).stdout.trim();

async function migrate(url: string, path: string): Promise<void> {
  await execute(process.execPath, [
    join(repositoryRoot, "node_modules/prisma/build/index.js"),
    "migrate", "deploy", "--config", "apps/api/test/integration/prisma.config.ts",
  ], {
    cwd: repositoryRoot,
    timeout: 120_000,
    maxBuffer: 4_000_000,
    env: { ...process.env, DATABASE_URL: url, LINKSENSE_TEST_MIGRATIONS_PATH: path },
  });
}

async function seedUser(db: ReturnType<typeof createPrismaClient>, email: string) {
  return db.user.create({
    data: { id: randomUUID(), email, name: email.split("@")[0]!, role: "user", status: "active" },
  });
}

function serviceHarness(db: ReturnType<typeof createPrismaClient>) {
  let dispatchCount = 0;
  const conversations = {
    async createPinnedConversation(
      ownerId: string,
      title: string,
      _fallbackLocale?: string,
      idempotentConversationId?: string,
    ) {
      if (idempotentConversationId) {
        const existing = await db.conversation.findUnique({ where: { id: idempotentConversationId } });
        if (existing) {
          if (existing.ownerId !== ownerId || existing.applicationId || existing.archiveStatus !== "active" || !existing.pinnedAt || existing.collaborationMode !== "default") {
            throw new AppError("CONFLICT");
          }
          return existing;
        }
      }
      try {
        return await db.conversation.create({
          data: {
            id: idempotentConversationId ?? randomUUID(),
            ownerId,
            title,
            titleSource: "manual",
            archiveStatus: "active",
            pinnedAt: new Date(),
            workspaceRelPath: `.assistant/${ownerId}`,
            runtimeGeneration: randomUUID(),
          },
        });
      } catch (error) {
        if (idempotentConversationId) {
          const existing = await db.conversation.findUnique({ where: { id: idempotentConversationId } });
          if (existing?.ownerId === ownerId && !existing.applicationId && existing.archiveStatus === "active" && existing.pinnedAt && existing.collaborationMode === "default") {
            return existing;
          }
        }
        throw error;
      }
    },
    async acceptTurn() {
      dispatchCount += 1;
      return { pending_request_id: randomUUID(), status: "running" };
    },
  };
  return {
    service: new AssistantService(db, conversations as never, true),
    get dispatchCount() { return dispatchCount; },
  };
}

async function verify(db: ReturnType<typeof createPrismaClient>) {
  const ownerA = await db.user.findFirstOrThrow({ where: { email: "assistant-a@example.test" } });
  const ownerB = await db.user.findFirstOrThrow({ where: { email: "assistant-b@example.test" } });
  const a = serviceHarness(db);
  const b = serviceHarness(db);
  const homeA = await a.service.bootstrap(ownerA.id);
  assert.deepEqual(await a.service.bootstrap(ownerA.id), homeA);
  const homeB = await b.service.bootstrap(ownerB.id);
  assert.notEqual(homeA.conversation_id, homeB.conversation_id);

  await db.conversation.update({
    where: { id: homeA.conversation_id },
    data: { archiveStatus: "archived", archivedAt: new Date() },
  });
  const recoveredHome = await a.service.bootstrap(ownerA.id);
  assert.notEqual(recoveredHome.conversation_id, homeA.conversation_id);
  const recoveredProfile = await db.assistantProfile.findUnique({
    where: { ownerId: ownerA.id },
    select: { conversationId: true },
  });
  assert.equal(recoveredProfile?.conversationId, recoveredHome.conversation_id);

  await db.conversation.update({
    where: { id: recoveredHome.conversation_id },
    data: { archiveStatus: "archived", archivedAt: new Date() },
  });
  const [firstConcurrentHome, secondConcurrentHome] = await Promise.all([
    a.service.bootstrap(ownerA.id),
    a.service.bootstrap(ownerA.id),
  ]);
  assert.deepEqual(firstConcurrentHome, secondConcurrentHome);
  assert.notEqual(firstConcurrentHome.conversation_id, recoveredHome.conversation_id);
  const activeHomes = await db.conversation.findMany({
    where: {
      ownerId: ownerA.id,
      title: "Personal Assistant",
      archiveStatus: "active",
      applicationId: null,
      pinnedAt: { not: null },
    },
    select: { id: true },
  });
  assert.deepEqual(activeHomes, [{ id: firstConcurrentHome.conversation_id }]);
  assert.equal(await db.conversation.count({ where: { ownerId: ownerA.id, title: "Personal Assistant" } }), 3);

  const createdTodo = await a.service.createTodo(ownerA.id, {
    title: "Private integration-check todo",
    notes: null,
    priority: "high",
    due_at: null,
    conversation_id: null,
  });
  assert.equal((await a.service.listTodos(ownerA.id, { limit: 20 })).items.length, 1);
  assert.equal((await b.service.listTodos(ownerB.id, { limit: 20 })).items.length, 0);
  await assert.rejects(
    b.service.updateTodo(ownerB.id, createdTodo.id, { title: "Cross-user write" }),
    (error: unknown) => (error as { code?: string }).code === "NOT_FOUND",
  );
  await a.service.completeTodo(ownerA.id, createdTodo.id);
  assert.equal((await a.service.listTodos(ownerA.id, { status: "completed", limit: 20 })).items.length, 1);
  await a.service.updateTodo(ownerA.id, createdTodo.id, { status: "pending" });
  const dispatched = await a.service.dispatchTodo(ownerA.id, createdTodo.id, {});
  await a.service.dispatchTodo(ownerA.id, createdTodo.id, {});
  assert.equal(a.dispatchCount, 1);
  assert.equal((await db.conversation.count({ where: { id: dispatched.conversation_id, ownerId: ownerA.id } })), 1);
  assert.equal(await db.assistantProfile.count(), 2);
  assert.equal(await db.assistantTodo.count(), 1);
}

try {
  await mkdir(historical, { recursive: true });
  for (const entry of await readdir(migrations, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name < migrationName) {
      await cp(join(migrations, entry.name), join(historical, entry.name), { recursive: true });
    }
  }
  await docker(
    "run", "--rm", "--label", "com.linksense.test.disposable=true", "--detach", "--name", container,
    "--publish", "127.0.0.1::5432", "--env", `POSTGRES_PASSWORD=${password}`, "postgres:17-alpine",
  );
  created = true;
  const port = Number((await docker("port", container, "5432")).split(":").at(-1));
  assert(Number.isInteger(port) && port > 0);
  for (let attempt = 0; ; attempt++) {
    try { await docker("exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"); break; }
    catch (error) { if (attempt >= 50) throw error; await delay(100); }
  }

  for (const mode of ["production_upgrade", "fresh_install"] as const) {
    await docker("exec", container, "createdb", "-U", "postgres", mode);
    const url = `postgresql://postgres:${password}@127.0.0.1:${port}/${mode}`;
    const db = createPrismaClient(url);
    try {
      if (mode === "production_upgrade") {
        await migrate(url, historical);
        await seedUser(db, "assistant-a@example.test");
        await seedUser(db, "assistant-b@example.test");
        const userCount = await db.user.count();
        await migrate(url, migrations);
        assert.equal(await db.user.count(), userCount);
      } else {
        await migrate(url, migrations);
        await seedUser(db, "assistant-a@example.test");
        await seedUser(db, "assistant-b@example.test");
      }
      await verify(db);
      const beforeRepeat = await db.assistantTodo.findMany();
      await migrate(url, migrations);
      assert.deepEqual(await db.assistantTodo.findMany(), beforeRepeat);
      console.log(`PASS ${mode}: migration, retained users, archived-home recovery, concurrent bootstrap, private todos and single dispatch.`);
    } finally {
      await db.$disconnect();
    }
  }
} finally {
  try { if (created) await docker("rm", "--force", "--volumes", container); }
  finally { await rm(root, { recursive: true, force: true }); }
}
