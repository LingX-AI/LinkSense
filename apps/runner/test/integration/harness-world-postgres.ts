import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import pino from "pino";
import { migrateDatabase } from "@workflow/world-postgres";

import { ModelGateway, type ModelGatewayLease } from "../../src/model-gateway/model-gateway.js";
import {
  assertWorldTestDatabaseUrl,
  loadLinkSenseWorldConfig,
  parseWorldEncryptionKeys,
  WORLD_TEST_DB_PREFIX,
  WORLD_TEST_MODEL,
  WORLD_TEST_PROVIDER_API_KEY,
  WORLD_TEST_ROLE_PREFIX,
  type LinkSenseEncryptionKey,
  type WorldChildConfig,
} from "./harness-world-postgres-fixture.js";

type JsonObject = Record<string, unknown>;
type ChildEvent = Record<string, unknown> & { event?: string };
type ExitState = { code: number | null; signal: NodeJS.Signals | null };
type SessionTriple = { runId: string; sessionId: string; sandboxId: string };
type ChildBaseConfig = Omit<WorldChildConfig, "gatewayBaseUrl" | "gatewayToken" | "model">;

const USAGE = { input_tokens: 11, output_tokens: 5, total_tokens: 16 };

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolveSleep) => {
    const handle = setTimeout(resolveSleep, ms);
    handle.unref();
  });
}

async function effectLines(workspace: string, fileName = "effects.log"): Promise<string[]> {
  const path = join(workspace, fileName);
  if (!existsSync(path)) return [];
  const content = await readFile(path, "utf8");
  return content.split("\n").filter((line) => line.length > 0);
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("waitUntil timed out");
    await sleep(10);
  }
}

class ChildRun {
  readonly events: ChildEvent[] = [];
  readonly child: ChildProcess;
  stderr = "";
  private stdoutBuffer = "";
  private exitState: ExitState | null = null;
  private readonly exitPromise: Promise<ExitState>;
  private readonly waiters = new Set<() => void>();

  constructor(
    readonly label: string,
    scriptPath: string,
    configPath: string,
    cwd: string,
    env: NodeJS.ProcessEnv,
  ) {
    this.child = spawn(process.execPath, ["--import", "tsx", scriptPath, configPath], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let resolveExit!: (state: ExitState) => void;
    this.exitPromise = new Promise<ExitState>((resolvePromise) => {
      resolveExit = resolvePromise;
    });
    const finish = (state: ExitState): void => {
      if (this.exitState !== null) return;
      this.exitState = state;
      this.notify();
      resolveExit(state);
    };
    if (this.child.stdout !== null) {
      this.child.stdout.setEncoding("utf8");
      this.child.stdout.on("data", (chunk: string) => this.onStdout(chunk));
    }
    if (this.child.stderr !== null) {
      this.child.stderr.setEncoding("utf8");
      this.child.stderr.on("data", (chunk: string) => {
        this.stderr += chunk;
      });
    }
    this.child.once("exit", (code, signal) => finish({ code, signal }));
    this.child.once("error", (error) => {
      this.stderr += `spawn error: ${error.message}\n`;
      finish({ code: null, signal: null });
    });
  }

  private notify(): void {
    for (const waiter of [...this.waiters]) waiter();
  }

  private onStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    for (;;) {
      const newline = this.stdoutBuffer.indexOf("\n");
      if (newline < 0) break;
      const line = this.stdoutBuffer.slice(0, newline).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (line.length === 0) continue;
      try {
        this.events.push(JSON.parse(line) as ChildEvent);
      } catch {
        this.events.push({ event: "unparsed-stdout", line });
      }
      this.notify();
    }
  }

  waitForEvent(predicate: (event: ChildEvent) => boolean, timeoutMs = 20_000): Promise<ChildEvent> {
    const deadline = Date.now() + timeoutMs;
    return new Promise<ChildEvent>((resolveEvent, rejectEvent) => {
      const cleanup = (): void => {
        clearTimeout(timer);
        this.waiters.delete(check);
      };
      const check = (): void => {
        const found = this.events.find(predicate);
        if (found !== undefined) {
          cleanup();
          resolveEvent(found);
          return;
        }
        if (this.exitState !== null) {
          cleanup();
          rejectEvent(new Error(
            `[${this.label}] exited (${JSON.stringify(this.exitState)}) before the expected event; events=${JSON.stringify(this.events)} stderr=${this.stderr.slice(-4000)}`,
          ));
        }
      };
      const timer = setTimeout(() => {
        cleanup();
        rejectEvent(new Error(
          `[${this.label}] timed out after ${timeoutMs}ms waiting for an event; events=${JSON.stringify(this.events)} stderr=${this.stderr.slice(-4000)}`,
        ));
      }, Math.max(0, deadline - Date.now()));
      this.waiters.add(check);
      check();
    });
  }

  waitForAnyEvent(predicates: Array<(event: ChildEvent) => boolean>, timeoutMs = 20_000): Promise<ChildEvent> {
    return this.waitForEvent((event) => predicates.some((predicate) => predicate(event)), timeoutMs);
  }

  kill(signal: NodeJS.Signals = "SIGKILL"): void {
    if (this.exitState === null) this.child.kill(signal);
  }

  signal(signal: NodeJS.Signals): void {
    if (this.child.pid === undefined) throw new Error("child has no pid");
    process.kill(this.child.pid, signal);
  }

  waitExit(timeoutMs = 20_000): Promise<ExitState> {
    if (this.exitState !== null) return Promise.resolve(this.exitState);
    return new Promise<ExitState>((resolveExit, rejectExit) => {
      const timer = setTimeout(() => {
        rejectExit(new Error(
          `[${this.label}] did not exit within ${timeoutMs}ms; events=${JSON.stringify(this.events)} stderr=${this.stderr.slice(-3000)}`,
        ));
      }, timeoutMs);
      void this.exitPromise.then((state) => {
        clearTimeout(timer);
        resolveExit(state);
      });
    });
  }

  async stopGracefully(waitMs = 3_000): Promise<ExitState> {
    if (this.exitState !== null) return this.exitState;
    this.kill("SIGTERM");
    try {
      return await this.waitExit(waitMs);
    } catch {
      this.kill("SIGKILL");
      return await this.waitExit(5_000);
    }
  }
}

type UpstreamRequestRecord = { index: number; body: JsonObject; aborted: boolean };

type UpstreamSend = {
  write(type: string, data: JsonObject): void;
  startText(): void;
  textDelta(delta: string): void;
  textDone(fullText: string): void;
  text(fullText: string): void;
  toolCall(call: { callId: string; name: string; arguments: string }): void;
  hold(): Promise<void>;
  aborted(): boolean;
};

type UpstreamHandler = (context: { request: UpstreamRequestRecord; send: UpstreamSend }) => Promise<void> | void;

class FakeModelUpstream {
  readonly requests: UpstreamRequestRecord[] = [];
  readonly failures: unknown[] = [];
  handler: UpstreamHandler = () => {
    throw new Error("no upstream handler configured");
  };
  private readonly server: Server;

  constructor() {
    this.server = createServer((request, response) => {
      void this.handle(request, response);
    });
  }

  async start(): Promise<string> {
    await new Promise<void>((resolveListen, rejectListen) => {
      this.server.once("error", rejectListen);
      this.server.listen(0, "127.0.0.1", resolveListen);
    });
    const address = this.server.address();
    if (address === null || typeof address === "string") throw new Error("upstream failed to bind a port");
    return `http://127.0.0.1:${address.port}/v1`;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolveClose) => this.server.close(() => resolveClose()));
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      if (request.method !== "POST" || request.url !== "/v1/responses") {
        throw new Error(`unexpected upstream request ${request.method ?? "?"} ${request.url ?? "?"}`);
      }
      if (request.headers.authorization !== `Bearer ${WORLD_TEST_PROVIDER_API_KEY}`) {
        throw new Error("unexpected upstream authorization header");
      }
      let raw = "";
      for await (const chunk of request) raw += String(chunk);
      const body = JSON.parse(raw) as JsonObject;
      const record: UpstreamRequestRecord = { index: this.requests.length, body, aborted: false };
      this.requests.push(record);
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const abortController = new AbortController();
      response.once("close", () => {
        if (!response.writableEnded) {
          record.aborted = true;
          abortController.abort();
        }
      });
      let sequence = 0;
      const write = (type: string, data: JsonObject): void => {
        if (response.writableEnded || response.destroyed) return;
        response.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...data })}\n\n`);
      };
      const base = { id: `resp_${record.index}`, object: "response", model: WORLD_TEST_MODEL, created_at: 1 };
      const itemId = `msg_${record.index}`;
      const send: UpstreamSend = {
        write,
        startText: () => {
          write("response.created", { response: { ...base, status: "in_progress", output: [] } });
          write("response.output_item.added", {
            output_index: 0,
            item: { type: "message", id: itemId, role: "assistant", status: "in_progress", content: [] },
          });
        },
        textDelta: (delta) => {
          write("response.output_text.delta", {
            output_index: 0,
            content_index: 0,
            item_id: itemId,
            delta,
          });
        },
        textDone: (fullText) => {
          const item = {
            type: "message",
            id: itemId,
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: fullText, annotations: [] }],
          };
          write("response.output_item.done", { output_index: 0, item });
          write("response.completed", {
            response: { ...base, output: [item], status: "completed", usage: USAGE },
          });
        },
        text: (fullText) => {
          send.startText();
          send.textDelta(fullText);
          send.textDone(fullText);
        },
        toolCall: ({ callId, name, arguments: args }) => {
          const item = {
            type: "function_call",
            id: `fc_${record.index}`,
            call_id: callId,
            name,
            arguments: args,
            status: "completed",
          };
          write("response.created", { response: { ...base, status: "in_progress", output: [] } });
          write("response.output_item.added", {
            output_index: 0,
            item: { ...item, arguments: "", status: "in_progress" },
          });
          write("response.function_call_arguments.delta", {
            output_index: 0,
            item_id: item.id,
            delta: args,
          });
          write("response.output_item.done", { output_index: 0, item });
          write("response.completed", {
            response: { ...base, output: [item], status: "completed", usage: USAGE },
          });
        },
        hold: () => new Promise<void>((resolveHold) => {
          if (abortController.signal.aborted) {
            resolveHold();
            return;
          }
          abortController.signal.addEventListener("abort", () => resolveHold(), { once: true });
        }),
        aborted: () => abortController.signal.aborted,
      };
      await this.handler({ request: record, send });
      if (!response.writableEnded) response.end();
    } catch (error) {
      this.failures.push(error);
      if (!response.headersSent) response.writeHead(500, { "content-type": "text/plain" });
      response.end(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    }
  }
}

type ProvisionedWorld = {
  url: string;
  role: string;
  database: string;
  adminUrl: string;
  keys: LinkSenseEncryptionKey[];
  keysJson: string;
};

function databaseNameOfUrl(raw: string): string {
  const url = new URL(raw);
  return decodeURIComponent(url.pathname.replace(/^\/+/u, ""));
}

async function provisionIsolatedWorldDatabase(): Promise<ProvisionedWorld> {
  const adminUrl = process.env.WORKFLOW_POSTGRES_URL;
  if (adminUrl === undefined || adminUrl.trim().length === 0) {
    throw new Error("T2 World test requires WORKFLOW_POSTGRES_URL pointing at an isolated PostgreSQL database");
  }
  let adminUrlObject: URL;
  try {
    adminUrlObject = new URL(adminUrl);
  } catch {
    throw new Error("WORKFLOW_POSTGRES_URL is not a valid URL");
  }
  if (adminUrlObject.protocol !== "postgres:" && adminUrlObject.protocol !== "postgresql:") {
    throw new Error("WORKFLOW_POSTGRES_URL must use the postgresql:// protocol");
  }
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  const externalKeysRaw = process.env.WORKFLOW_POSTGRES_ENCRYPTION_KEYS;
  if (externalKeysRaw === undefined || externalKeysRaw.trim().length === 0) {
    await admin.end().catch(() => undefined);
    throw new Error(
      "T2 World test requires WORKFLOW_POSTGRES_ENCRYPTION_KEYS to be set explicitly (no generated or unencrypted fallback)",
    );
  }
  const keys = parseWorldEncryptionKeys(externalKeysRaw);
  const keysJson = JSON.stringify(keys);
  const role = `${WORLD_TEST_ROLE_PREFIX}${randomBytes(4).toString("hex")}`;
  const database = `${WORLD_TEST_DB_PREFIX}${randomBytes(4).toString("hex")}`;
  const password = randomBytes(18).toString("hex");
  try {
    const current = await admin.query<{ current_database: string }>("select current_database()");
    const currentName = current.rows[0]?.current_database;
    if (currentName === undefined) throw new Error("could not determine the admin connection's database name");
    const businessUrl = process.env.DATABASE_URL;
    if (businessUrl !== undefined) {
      try {
        const businessName = databaseNameOfUrl(businessUrl);
        if (businessName === currentName) {
          throw new Error("WORKFLOW_POSTGRES_URL points at the business database; refusing to provision the World test database there");
        }
      } catch (error) {
        if (error instanceof Error && error.message.includes("business database")) throw error;
      }
    }
    await admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}' CREATEDB`);
    // PostgreSQL 16 requires SET on the new role before the creating role can
    // use it as a database owner.
    await admin.query(`GRANT "${role}" TO CURRENT_USER WITH SET TRUE`);
    await admin.query(`CREATE DATABASE "${database}" OWNER "${role}"`);
  } catch (error) {
    await admin.end().catch(() => undefined);
    throw error;
  }
  await admin.end();
  const target = new URL(adminUrl);
  target.username = role;
  target.password = password;
  target.pathname = `/${database}`;
  const url = target.toString();
  assertWorldTestDatabaseUrl(url, process.env.DATABASE_URL);
  return { url, role, database, adminUrl, keys, keysJson };
}

async function dropProvisionedWorldDatabase(provisioned: ProvisionedWorld): Promise<void> {
  const admin = new Client({ connectionString: provisioned.adminUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS "${provisioned.database}" WITH (FORCE)`);
    await admin.query(`DROP ROLE IF EXISTS "${provisioned.role}"`);
  } finally {
    await admin.end();
  }
}

async function dumpWorldRows(connectionString: string): Promise<string> {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    const result = await client.query<{ payload: string | null }>(`
      select coalesce((select string_agg(row_to_json(t)::text, E'\\n') from workflow.workflow_runs t), '') as payload
      union all
      select coalesce((select string_agg(row_to_json(t)::text, E'\\n') from workflow.workflow_events t), '')
      union all
      select coalesce((select string_agg(row_to_json(t)::text, E'\\n') from workflow.workflow_stream_chunks t), '')
    `);
    return result.rows.map((row) => row.payload ?? "").join("\n");
  } finally {
    await client.end();
  }
}

function issueAiSdkLease(gateway: ModelGateway, upstreamBaseUrl: string): ModelGatewayLease {
  return gateway.issueLease({
    conversationId: randomUUID(),
    ownerId: "linksense-world-test-owner",
    revision: 1,
    upstreamBaseUrl,
    apiKey: WORLD_TEST_PROVIDER_API_KEY,
    protocolMode: "native_responses",
    model: WORLD_TEST_MODEL,
    pricing: {
      input_price_per_million: "0",
      cached_input_price_per_million: "0",
      output_price_per_million: "0",
    },
  });
}

function sessionTriple(child: ChildRun): SessionTriple {
  const event = child.events.find((entry) => entry.event === "session");
  assert.ok(event !== undefined, `[${child.label}] missing session event; events=${JSON.stringify(child.events)}`);
  return {
    runId: String(event.runId),
    sessionId: String(event.sessionId),
    sandboxId: String(event.sandboxId),
  };
}

function submittedId(child: ChildRun): string {
  const event = child.events.find((entry) => entry.event === "submitted");
  assert.ok(event !== undefined, `[${child.label}] missing submitted event; events=${JSON.stringify(child.events)}`);
  return String(event.submissionId);
}

async function main(): Promise<void> {
  const runnerRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const childScript = fileURLToPath(new URL("./harness-world-postgres-child.ts", import.meta.url));
  const rootDir = await mkdtemp(join(tmpdir(), "linksense-world-postgres-"));
  const configDir = join(rootDir, "configs");
  await mkdir(configDir, { recursive: true });

  const report: { startedAt: string; baseline: string; scenarios: Record<string, unknown> } = {
    startedAt: new Date().toISOString(),
    baseline: "06c4c377",
    scenarios: {},
  };
  const cleanups: Array<() => Promise<void> | void> = [];
  let world: ProvisionedWorld | undefined;
  const logger = pino({ enabled: false });
  const gateway = new ModelGateway({ logger });
  let childCounter = 0;
  const children: ChildRun[] = [];

  const startChild = async (label: string, config: WorldChildConfig): Promise<ChildRun> => {
    childCounter += 1;
    const configPath = join(configDir, `${String(childCounter).padStart(2, "0")}-${label}.json`);
    await writeFile(configPath, JSON.stringify(config), "utf8");
    const childDir = join(rootDir, "children", `${String(childCounter).padStart(2, "0")}-${label}`);
    const homeDir = join(childDir, "home");
    const tempDir = join(childDir, "tmp");
    await mkdir(homeDir, { recursive: true });
    await mkdir(tempDir, { recursive: true });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: homeDir,
      TMPDIR: tempDir,
      TMP: tempDir,
      TEMP: tempDir,
      WORKFLOW_POSTGRES_URL: world!.url,
      WORKFLOW_POSTGRES_ENCRYPTION_KEYS: world!.keysJson,
    };
    const child = new ChildRun(label, childScript, configPath, runnerRoot, env);
    children.push(child);
    return child;
  };

  const configFor = (base: ChildBaseConfig, token: string): WorldChildConfig => ({
    ...base,
    gatewayBaseUrl: gateway.baseUrl,
    gatewayToken: token,
    model: WORLD_TEST_MODEL,
  });

  const createWorkspace = async (name: string): Promise<string> => {
    const workspace = join(rootDir, "workspaces", name);
    await mkdir(workspace, { recursive: true });
    return workspace;
  };

  const assertScenarioClean = async (scenario: string): Promise<void> => {
    const lingering = children.filter((child) =>
      child.label.split("-")[0] === scenario &&
      child.child.exitCode === null &&
      child.child.signalCode === null);
    assert.equal(
      lingering.length,
      0,
      `[${scenario}] lingering child processes: ${lingering.map((child) => child.label).join(",")}`,
    );
    const client = new Client({ connectionString: world!.url });
    await client.connect();
    try {
      const deadline = Date.now() + 2_500;
      for (;;) {
        // Unlocked, never-attempted `startup-recovery:` jobs are the durable
        // World's idempotent boot markers for still-active session runs (a
        // recovered World keeps its run open until session idle). They are
        // not leases; no job may be locked or in retry, and no connection
        // from a finished child process may remain.
        const stats = await client.query<{ conns: number; locked: number; unexpected: number }>(
          `select
             (select count(*)::int from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()) as conns,
             (select count(*)::int from graphile_worker.jobs where locked_at is not null) as locked,
             (select count(*)::int from graphile_worker.jobs
               where not (key like 'startup-recovery:%' and attempts = 0 and locked_at is null)) as unexpected`,
        );
        const row = stats.rows[0];
        assert.ok(row !== undefined);
        if (row.conns === 0 && row.locked === 0 && row.unexpected === 0) break;
        if (Date.now() > deadline) {
          assert.fail(
            `[${scenario}] lingering resources: connections=${row.conns} lockedJobs=${row.locked} unexpectedJobs=${row.unexpected}`,
          );
        }
        await sleep(50);
      }
    } finally {
      await client.end();
    }
  };

  try {
    await gateway.start();
    cleanups.push(() => gateway.close());

    world = await provisionIsolatedWorldDatabase();
    cleanups.push(async () => {
      if (process.env.WORLD_TEST_KEEP_DB !== "1") await dropProvisionedWorldDatabase(world!);
    });

    // ---------------------------------------------------------------------
    // P0: environment guards, database isolation, encryption and migrations
    // ---------------------------------------------------------------------
    const rawEncryptionKeys = world.keysJson;
    const guardChecks: string[] = [];
    const expectGuardRejection = async (name: string, run: () => unknown, pattern: RegExp): Promise<void> => {
      let error: unknown;
      try {
        run();
      } catch (caught) {
        error = caught;
      }
      assert.ok(error instanceof Error, `guard "${name}" must throw`);
      assert.match(error.message, pattern, `guard "${name}" message: ${error.message}`);
      guardChecks.push(name);
    };
    await expectGuardRejection(
      "missing-workflow-url-does-not-fall-back-to-database-url",
      () => loadLinkSenseWorldConfig({ DATABASE_URL: world!.url, WORKFLOW_POSTGRES_ENCRYPTION_KEYS: rawEncryptionKeys }),
      /WORKFLOW_POSTGRES_URL/u,
    );
    await expectGuardRejection(
      "rejects-non-test-database-name",
      () => loadLinkSenseWorldConfig({
        WORKFLOW_POSTGRES_URL: "postgresql://user:pass@127.0.0.1:5432/linksense",
        WORKFLOW_POSTGRES_ENCRYPTION_KEYS: rawEncryptionKeys,
      }),
      /linksense_world_test_/u,
    );
    await expectGuardRejection(
      "rejects-business-database-name",
      () => loadLinkSenseWorldConfig({
        WORKFLOW_POSTGRES_URL: "postgresql://user:pass@127.0.0.1:5432/linksense_world_test_deadbeef",
        DATABASE_URL: "postgresql://user:pass@127.0.0.1:5432/linksense_world_test_deadbeef",
        WORKFLOW_POSTGRES_ENCRYPTION_KEYS: rawEncryptionKeys,
      }),
      /business database/u,
    );
    await expectGuardRejection(
      "rejects-missing-encryption-keys",
      () => loadLinkSenseWorldConfig({ WORKFLOW_POSTGRES_URL: world!.url }),
      /WORKFLOW_POSTGRES_ENCRYPTION_KEYS/u,
    );
    await expectGuardRejection(
      "rejects-malformed-encryption-json",
      () => parseWorldEncryptionKeys("[not json"),
      /not valid JSON/u,
    );
    await expectGuardRejection(
      "rejects-empty-encryption-key-list",
      () => parseWorldEncryptionKeys("[]"),
      /non-empty/u,
    );
    await expectGuardRejection(
      "rejects-null-encryption-key",
      () => parseWorldEncryptionKeys(JSON.stringify([{ id: "k1", from: "2020-01-01T00:00:00.000Z", key: null }])),
      /32-byte key/u,
    );
    await expectGuardRejection(
      "rejects-short-encryption-key",
      () => parseWorldEncryptionKeys(JSON.stringify([{ id: "k1", from: "2020-01-01T00:00:00.000Z", key: "AAAA" }])),
      /32-byte key/u,
    );
    await expectGuardRejection(
      "rejects-future-only-encryption-key",
      () => parseWorldEncryptionKeys(JSON.stringify([
        { id: "k1", from: "2999-01-01T00:00:00.000Z", key: randomBytes(32).toString("base64") },
      ])),
      /no key active/u,
    );
    assert.equal(parseWorldEncryptionKeys(rawEncryptionKeys).length, 1);
    assert.equal(
      assertWorldTestDatabaseUrl(world.url, process.env.DATABASE_URL),
      world.database,
    );
    assert.ok(world.database.startsWith(WORLD_TEST_DB_PREFIX));
    assert.ok(world.role.startsWith(WORLD_TEST_ROLE_PREFIX));

    const firstMigration = await migrateDatabase(world.url);
    const secondMigration = await migrateDatabase(world.url);
    assert.ok(firstMigration.applied.length > 0, "first migrateDatabase call must apply migrations");
    assert.equal(secondMigration.applied.length, 0, "second migrateDatabase call must be a no-op");
    {
      const client = new Client({ connectionString: world.url });
      await client.connect();
      try {
        const schemas = await client.query<{ schema_name: string }>(
          "select schema_name from information_schema.schemata where schema_name = any($1::text[]) order by schema_name",
          [["graphile_worker", "workflow"]],
        );
        assert.deepEqual(schemas.rows.map((row) => row.schema_name), ["graphile_worker", "workflow"]);
      } finally {
        await client.end();
      }
    }
    report.scenarios.p0_guard_and_migrations = {
      guardChecks,
      appliedOnFirstMigration: firstMigration.applied.length,
      appliedOnSecondMigration: secondMigration.applied.length,
      schemas: ["graphile_worker", "workflow"],
      encryptionKeyId: world.keys[0]?.id,
    };
    process.stdout.write("[t2] P0 guard, isolated database and migrations passed\n");
    await assertScenarioClean("p0");

    // ---------------------------------------------------------------------
    // P1: two turns across two processes (R01 baseline)
    // ---------------------------------------------------------------------
    const p1 = await (async () => {
      const workspace = await createWorkspace("p1-two-turn");
      const upstream = new FakeModelUpstream();
      cleanups.push(() => upstream.close());
      const upstreamBaseUrl = await upstream.start();
      const marker = `MARKER-${randomBytes(6).toString("hex").toUpperCase()}`;
      const promptOne = `First call recordMarker with ${marker}, then tell me it was recorded in one line.`;
      const promptTwo = "Which marker did you ask me to record earlier? Reply with the marker only.";
      const jobPrefix = "worldtest_p1_";
      upstream.handler = ({ request, send }) => {
        if (request.index === 0) {
          send.toolCall({
            callId: "call_record_1",
            name: "recordMarker",
            arguments: JSON.stringify({ text: marker }),
          });
          return;
        }
        if (request.index === 1) {
          send.text(`Recorded ${marker}.`);
          return;
        }
        if (request.index === 2) {
          send.text(`The marker was ${marker}.`);
          return;
        }
        throw new Error(`unexpected request ${request.index}`);
      };

      let leaseA: ModelGatewayLease | undefined;
      let leaseB: ModelGatewayLease | undefined;
      try {
        leaseA = issueAiSdkLease(gateway, upstreamBaseUrl);
        const childA = await startChild("p1-a", configFor({
          action: "turn",
          workspace,
          jobPrefix,
          sessionId: randomUUID(),
          prompt: promptOne,
        }, leaseA.token));
        const startedA = Date.now();
        const finishedA = await childA.waitForEvent((event) => event.event === "finished", 30_000);
        const exitA = await childA.waitExit();
        assert.equal(exitA.code, 0, `child A failed: ${JSON.stringify(exitA)} stderr=${childA.stderr}`);
        leaseA.release();
        leaseA = undefined;

        const triple = sessionTriple(childA);
        const submissionId = submittedId(childA);
        assert.equal(finishedA.runId, triple.runId);
        assert.match(String(finishedA.text), new RegExp(`Recorded ${marker}`, "u"));
        assert.deepEqual(await effectLines(workspace), [marker]);
        assert.equal(upstream.requests.length, 2);
        assert.ok(
          JSON.stringify(upstream.requests[0]?.body).includes("recordMarker"),
          "recordMarker host tool must be offered to the model",
        );

        leaseB = issueAiSdkLease(gateway, upstreamBaseUrl);
        const childB = await startChild("p1-b", configFor({
          action: "turn",
          workspace,
          jobPrefix,
          ...triple,
          prompt: promptTwo,
        }, leaseB.token));
        const finishedB = await childB.waitForEvent((event) => event.event === "finished", 30_000);
        const exitB = await childB.waitExit();
        assert.equal(exitB.code, 0, `child B failed: ${JSON.stringify(exitB)} stderr=${childB.stderr}`);
        leaseB.release();
        leaseB = undefined;

        const sessionEventB = childB.events.find((event) => event.event === "session");
        assert.equal(sessionEventB?.mode, "resume");
        assert.equal(finishedB.runId, triple.runId);
        assert.equal(finishedB.sessionId, triple.sessionId);
        assert.equal(finishedB.sandboxId, triple.sandboxId);
        assert.match(String(finishedB.text), new RegExp(marker, "u"));

        const thirdRequest = upstream.requests[2];
        assert.ok(thirdRequest !== undefined);
        const thirdBody = JSON.stringify(thirdRequest.body);
        assert.ok(thirdBody.includes(marker), "second process request must include the earlier marker");
        assert.ok(thirdBody.includes("recordMarker"), "second process request must include the earlier tool call");
        assert.ok(thirdBody.includes(`Recorded ${marker}`), "second process request must include the first answer");
        assert.deepEqual(await effectLines(workspace), [marker]);
        assert.equal(upstream.requests.length, 3);
        assert.deepEqual(upstream.failures, []);

        const plaintextDump = await dumpWorldRows(world!.url);
        assert.equal(plaintextDump.includes(marker), false, "encrypted World rows must not contain the marker in plaintext");
        assert.equal(plaintextDump.includes(promptOne), false, "encrypted World rows must not contain prompt one in plaintext");
        assert.equal(plaintextDump.includes(promptTwo), false, "encrypted World rows must not contain prompt two in plaintext");

        report.scenarios.p1_two_turn_cross_process = {
          triple,
          submissionId,
          firstTurnMs: Date.now() - startedA,
          modelRequests: upstream.requests.length,
          toolExecutions: 1,
          encryptedRowsHidePlaintext: true,
        };
        process.stdout.write(`[t2] P1 two-turn cross-process passed (${upstream.requests.length} model requests)\n`);
        return { workspace, jobPrefix, triple, submissionId, upstream, marker };
      } finally {
        leaseA?.release();
        leaseB?.release();
      }
    })();
    await assertScenarioClean("p1");

    // ---------------------------------------------------------------------
    // P2: crash after prompt (submitted), before any drive
    // ---------------------------------------------------------------------
    const p2 = await (async () => {
      const workspace = await createWorkspace("p2-submitted-crash");
      const upstream = new FakeModelUpstream();
      cleanups.push(() => upstream.close());
      const upstreamBaseUrl = await upstream.start();
      const prompt = "Recover after submitted crash.";
      const finalText = "Recovered from submitted state.";
      const jobPrefix = "worldtest_p2_";
      upstream.handler = ({ request, send }) => {
        if (request.index === 0) {
          const body = JSON.stringify(request.body);
          if (!body.includes(prompt)) throw new Error("first recovery request missing the submitted prompt");
          send.text(finalText);
          return;
        }
        throw new Error(`unexpected request ${request.index}`);
      };
      let leaseA: ModelGatewayLease | undefined;
      let leaseB: ModelGatewayLease | undefined;
      try {
        leaseA = issueAiSdkLease(gateway, upstreamBaseUrl);
        const childA = await startChild("p2-a", configFor({
          action: "turn",
          workspace,
          jobPrefix,
          sessionId: randomUUID(),
          prompt,
          stopAt: "submitted",
        }, leaseA.token));
        const submitted = await childA.waitForEvent((event) => event.event === "submitted", 20_000);
        const triple = sessionTriple(childA);
        const submissionId = String(submitted.submissionId);
        assert.equal(submitted.runId, triple.runId);
        childA.kill("SIGKILL");
        const exitA = await childA.waitExit();
        assert.equal(exitA.signal, "SIGKILL");
        leaseA.release();
        leaseA = undefined;
        const probe = new Client({ connectionString: world!.url });
        await probe.connect();
        try {
          const { rowCount } = await probe.query(
            "select 1 from graphile_worker.jobs where locked_at is not null",
          );
          assert.equal(rowCount, 0, "the submit-only process must not claim a delivery before recovery");
        } finally {
          await probe.end();
        }
        assert.equal(upstream.requests.length, 0, "killed before drive must not reach the model");
        assert.deepEqual(await effectLines(workspace), []);

        leaseB = issueAiSdkLease(gateway, upstreamBaseUrl);
        const startedB = Date.now();
        const childB = await startChild("p2-b", configFor({
          action: "recover",
          workspace,
          jobPrefix,
          ...triple,
          submissionId,
          drive: "none",
          autoRecoverTimeoutMs: 20_000,
        }, leaseB.token));
        const outcomeB = await childB.waitForAnyEvent(
          [
            (event) => event.event === "finished",
            (event) => event.event === "auto-recover-timeout",
            (event) => event.event === "fatal",
          ],
          25_000,
        );
        const recoveryMs = Date.now() - startedB;
        assert.equal(
          outcomeB.event,
          "finished",
          `B cold start must recover the submitted prompt without a new request; events=${JSON.stringify(childB.events)} stderr=${childB.stderr.slice(-3000)}`,
        );
        const exitB = await childB.waitExit();
        assert.equal(exitB.code, 0, `auto recovery child exit: ${JSON.stringify(exitB)} stderr=${childB.stderr}`);
        leaseB.release();
        leaseB = undefined;
        assert.equal(outcomeB.text, finalText);
        assert.equal(outcomeB.runId, triple.runId);
        assert.equal(childB.events.some((event) => event.event === "submitted"), false);
        assert.equal(upstream.requests.length, 1, "recovery must not duplicate the model request");
        assert.deepEqual(await effectLines(workspace), []);
        assert.deepEqual(upstream.failures, []);
        const result = {
          triple,
          submissionId,
          autoRecovered: true,
          recoveryMs,
          modelRequests: upstream.requests.length,
        };
        report.scenarios.p2_submitted_crash = result;
        process.stdout.write(`[t2] P2 submitted-crash passed (autoRecovered=true, recoveryMs=${recoveryMs})\n`);
        return { workspace, jobPrefix, triple, submissionId, result };
      } finally {
        leaseA?.release();
        leaseB?.release();
      }
    })();
    await assertScenarioClean("p2");

    // ---------------------------------------------------------------------
    // P3: crash after the first visible text fragment (partial stream)
    // ---------------------------------------------------------------------
    await (async () => {
      const workspace = await createWorkspace("p3-text-fragment-crash");
      const upstream = new FakeModelUpstream();
      cleanups.push(() => upstream.close());
      const upstreamBaseUrl = await upstream.start();
      const prompt = "Answer with the recovery phrase.";
      const partial = "Partial draft that must be withdrawn.";
      const finalText = "Recovered complete answer.";
      const jobPrefix = "worldtest_p3_";
      upstream.handler = async ({ request, send }) => {
        if (request.index === 0) {
          send.startText();
          send.textDelta(partial);
          await send.hold();
          return;
        }
        if (request.index === 1) {
          if (!JSON.stringify(request.body).includes(prompt)) throw new Error("retry request missing original prompt");
          send.text(finalText);
          return;
        }
        throw new Error(`unexpected request ${request.index}`);
      };
      let leaseA: ModelGatewayLease | undefined;
      let leaseB: ModelGatewayLease | undefined;
      try {
        leaseA = issueAiSdkLease(gateway, upstreamBaseUrl);
        const childA = await startChild("p3-a", configFor({
          action: "turn",
          workspace,
          jobPrefix,
          sessionId: randomUUID(),
          prompt,
          stopAt: "first-text-delta",
        }, leaseA.token));
        const stop = await childA.waitForEvent((event) => event.event === "stop", 20_000);
        assert.equal(stop.reason, "first-text-delta");
        assert.match(String(stop.text), /Partial draft/u);
        const triple = sessionTriple(childA);
        const submissionId = submittedId(childA);
        childA.kill("SIGKILL");
        const exitA = await childA.waitExit();
        assert.equal(exitA.signal, "SIGKILL");
        leaseA.release();
        leaseA = undefined;
        await waitUntil(() => upstream.requests[0]?.aborted === true, 2_000).catch(() => undefined);
        const firstRequestAborted = upstream.requests[0]?.aborted === true;

        leaseB = issueAiSdkLease(gateway, upstreamBaseUrl);
        const startedB = Date.now();
        const childB = await startChild("p3-b", configFor({
          action: "recover",
          workspace,
          jobPrefix,
          ...triple,
          submissionId,
          drive: "explicit",
        }, leaseB.token));
        const finishedB = await childB.waitForEvent((event) => event.event === "finished", 25_000);
        const recoveryMs = Date.now() - startedB;
        const exitB = await childB.waitExit();
        assert.equal(exitB.code, 0, `child B failed: ${JSON.stringify(exitB)} stderr=${childB.stderr}`);
        leaseB.release();
        leaseB = undefined;

        assert.equal(finishedB.runId, triple.runId);
        assert.equal(finishedB.text, finalText, "withdrawn partial output must not remain in the recovered final text");
        assert.equal(String(finishedB.text).includes("Partial draft"), false);
        // fullStream cannot retract parts it already delivered while the crash
        // was being recovered; readStream's text/steps rebuild from surviving
        // parts, which is what the assertion above verifies.
        const fullStreamEchoedWithdrawnPartial = String(finishedB.deltaText).includes("Partial draft");
        assert.equal(upstream.requests.length, 2);
        assert.deepEqual(await effectLines(workspace), []);
        assert.deepEqual(upstream.failures, []);
        const result = {
          triple,
          submissionId,
          firstRequestAborted,
          recoveryMs,
          modelRequests: upstream.requests.length,
          withdrawnPartial: partial,
          fullStreamEchoedWithdrawnPartial,
          streamPartTypes: finishedB.partTypes,
        };
        report.scenarios.p3_text_fragment_crash = result;
        process.stdout.write(`[t2] P3 text-fragment-crash passed (recoveryMs=${recoveryMs})\n`);
        return result;
      } finally {
        leaseA?.release();
        leaseB?.release();
      }
    })();
    await assertScenarioClean("p3");

    // ---------------------------------------------------------------------
    // P4: crash after a countable tool result was committed
    // ---------------------------------------------------------------------
    await (async () => {
      const workspace = await createWorkspace("p4-tool-result-crash");
      const upstream = new FakeModelUpstream();
      cleanups.push(() => upstream.close());
      const upstreamBaseUrl = await upstream.start();
      const marker = "COMMIT-ONCE";
      const prompt = "Record COMMIT-ONCE with recordMarker, then confirm it was recorded.";
      const finalText = "Tool result persisted.";
      const jobPrefix = "worldtest_p4_";
      upstream.handler = async ({ request, send }) => {
        if (request.index === 0) {
          send.toolCall({
            callId: "call_commit_once",
            name: "recordMarker",
            arguments: JSON.stringify({ text: marker }),
          });
          return;
        }
        await Promise.race([send.hold(), sleep(350)]);
        if (send.aborted()) return;
        send.text(finalText);
      };
      let leaseA: ModelGatewayLease | undefined;
      let leaseB: ModelGatewayLease | undefined;
      try {
        leaseA = issueAiSdkLease(gateway, upstreamBaseUrl);
        const childA = await startChild("p4-a", configFor({
          action: "turn",
          workspace,
          jobPrefix,
          sessionId: randomUUID(),
          prompt,
          stopAt: "tool-result",
        }, leaseA.token));
        const stop = await childA.waitForEvent((event) => event.event === "stop", 20_000);
        assert.equal(stop.reason, "tool-result");
        const triple = sessionTriple(childA);
        const submissionId = submittedId(childA);
        childA.kill("SIGKILL");
        const exitA = await childA.waitExit();
        assert.equal(exitA.signal, "SIGKILL");
        leaseA.release();
        leaseA = undefined;
        assert.deepEqual(await effectLines(workspace), [marker]);

        leaseB = issueAiSdkLease(gateway, upstreamBaseUrl);
        const childB = await startChild("p4-b", configFor({
          action: "recover",
          workspace,
          jobPrefix,
          ...triple,
          submissionId,
          drive: "explicit",
        }, leaseB.token));
        const finishedB = await childB.waitForEvent((event) => event.event === "finished", 25_000);
        const exitB = await childB.waitExit();
        assert.equal(exitB.code, 0, `child B failed: ${JSON.stringify(exitB)} stderr=${childB.stderr}`);
        leaseB.release();
        leaseB = undefined;

        assert.equal(finishedB.runId, triple.runId);
        assert.equal(finishedB.text, finalText);
        assert.deepEqual(await effectLines(workspace), [marker], "committed tool side effect must not repeat");
        const toolExecutionsA = childA.events.filter((event) => event.event === "tool-executing").length;
        const toolExecutionsB = childB.events.filter((event) => event.event === "tool-executing").length;
        assert.equal(toolExecutionsA, 1);
        assert.equal(toolExecutionsB, 0);
        assert.deepEqual(upstream.failures, []);
        const recoveryRequest = upstream.requests[1];
        assert.ok(recoveryRequest !== undefined);
        const recoveryBody = JSON.stringify(recoveryRequest.body);
        assert.ok(recoveryBody.includes("function_call_output"), "recovery request must include the committed tool result");
        assert.ok(recoveryBody.includes(marker), "recovery request must include the recorded marker");
        const result = {
          triple,
          submissionId,
          toolExecutions: 1,
          toolExecutionsAfterRecovery: toolExecutionsB,
          modelRequests: upstream.requests.length,
          abortedRequests: upstream.requests.filter((entry) => entry.aborted).length,
          recoveryMs: undefined as number | undefined,
        };
        report.scenarios.p4_tool_result_crash = result;
        process.stdout.write(`[t2] P4 tool-result-crash passed (modelRequests=${upstream.requests.length})\n`);
        return result;
      } finally {
        leaseA?.release();
        leaseB?.release();
      }
    })();
    await assertScenarioClean("p4");

    // ---------------------------------------------------------------------
    // P5: crash while a tool ran, after its side effect but before the
    // result was committed ("unknown side effect outcome", fail-closed)
    // ---------------------------------------------------------------------
    await (async () => {
      const workspace = await createWorkspace("p5-unknown-tool-crash");
      const upstream = new FakeModelUpstream();
      cleanups.push(() => upstream.close());
      const upstreamBaseUrl = await upstream.start();
      const marker = "RISKY-ONCE";
      const prompt = "Call unconfirmedMarker with RISKY-ONCE.";
      const jobPrefix = "worldtest_p5_";
      upstream.handler = ({ request, send }) => {
        if (request.index === 0) {
          send.toolCall({
            callId: "call_risky_once",
            name: "unconfirmedMarker",
            arguments: JSON.stringify({ text: marker }),
          });
          return;
        }
        const body = JSON.stringify(request.body);
        if (!body.includes("Tool call was interrupted before producing a result.")) {
          throw new Error(`recovery request did not carry the interrupted tool result: ${body.slice(0, 2000)}`);
        }
        send.text("The unconfirmed tool was interrupted; it was not replayed.");
      };
      let leaseA: ModelGatewayLease | undefined;
      let leaseB: ModelGatewayLease | undefined;
      try {
        leaseA = issueAiSdkLease(gateway, upstreamBaseUrl);
        const childA = await startChild("p5-a", configFor({
          action: "turn",
          workspace,
          jobPrefix,
          sessionId: randomUUID(),
          prompt,
        }, leaseA.token));
        const executing = await childA.waitForEvent(
          (event) => event.event === "tool-executing" && event.tool === "unconfirmedMarker",
          20_000,
        );
        assert.equal(executing.tool, "unconfirmedMarker");
        const triple = sessionTriple(childA);
        const submissionId = submittedId(childA);
        await sleep(80);
        childA.kill("SIGKILL");
        const exitA = await childA.waitExit();
        assert.equal(exitA.signal, "SIGKILL");
        leaseA.release();
        leaseA = undefined;
        assert.deepEqual(await effectLines(workspace, "risky-effects.log"), [marker]);
        assert.deepEqual(await effectLines(workspace), []);
        const requestsAfterA = upstream.requests.length;
        assert.equal(requestsAfterA, 1, "tool call is the only request before the crash");

        leaseB = issueAiSdkLease(gateway, upstreamBaseUrl);
        const childB = await startChild("p5-b", configFor({
          action: "recover",
          workspace,
          jobPrefix,
          ...triple,
          submissionId,
          drive: "explicit",
        }, leaseB.token));
        const outcomeB = await childB.waitForAnyEvent(
          [
            (event) => event.event === "finished",
            (event) => event.event === "fatal",
            (event) => event.event === "drive-error",
          ],
          15_000,
        );
        assert.equal(
          outcomeB.event,
          "finished",
          `recovery should finish with a reported tool failure, got ${JSON.stringify(outcomeB)} events=${JSON.stringify(childB.events)} stderr=${childB.stderr.slice(-3000)}`,
        );
        const exitB = await childB.waitExit(8_000).catch(() => childB.stopGracefully());
        leaseB.release();
        leaseB = undefined;

        assert.deepEqual(
          await effectLines(workspace, "risky-effects.log"),
          [marker],
          "an unconfirmed tool side effect must never be executed a second time",
        );
        assert.equal(
          childB.events.filter((event) => event.event === "tool-executing").length,
          0,
          "recovery process must not re-run the unconfirmed tool",
        );
        assert.deepEqual(await effectLines(workspace), []);
        const failureSignals = childB.events.filter((event) =>
          event.event === "drive-error" ||
          event.event === "fatal" ||
          event.event === "error-part" ||
          event.event === "tool-error-part" ||
          event.event === "close-error");
        assert.ok(failureSignals.length > 0, "interrupted tool must surface as a failure");
        assert.ok(
          failureSignals.some((event) => JSON.stringify(event).includes("interrupted before it finished")),
          "tool failure must state that the call was interrupted",
        );
        assert.equal(
          outcomeB.text,
          "The unconfirmed tool was interrupted; it was not replayed.",
          `events=${JSON.stringify(childB.events)} stderr=${childB.stderr.slice(-2500)} failures=${JSON.stringify(upstream.failures)}`,
        );
        assert.equal(exitB.code, 0, `recovery child exit: ${JSON.stringify(exitB)} stderr=${childB.stderr}`);
        assert.deepEqual(upstream.failures, []);
        const result = {
          triple,
          submissionId,
          outcomeEvent: outcomeB.event,
          exitB,
          failedClosed: true,
          failureSignals,
          recoveryModelRequests: upstream.requests.length - requestsAfterA,
          totalModelRequests: upstream.requests.length,
          riskySideEffects: 1,
          finalText: outcomeB.text,
        };
        report.scenarios.p5_unknown_tool_side_effect_crash = result;
        process.stdout.write(`[t2] P5 unknown-tool-crash passed (no replay, failureSignals=${failureSignals.length})\n`);
        return result;
      } finally {
        leaseA?.release();
        leaseB?.release();
      }
    })();
    await assertScenarioClean("p5");

    // ---------------------------------------------------------------------
    // P6a: wrong sessionId / sandboxId triple is rejected
    // ---------------------------------------------------------------------
    await (async () => {
      const dummyToken = randomBytes(32).toString("base64url");
      const rejectedChecks: Array<{ name: string; message: string }> = [];
      for (const variant of ["sessionId", "sandboxId"] as const) {
        const child = await startChild(`p6a-${variant}`, configFor({
          action: "wrong-triple",
          workspace: p2.workspace,
          jobPrefix: p2.jobPrefix,
          sessionId: p2.triple.sessionId,
          runId: p2.triple.runId,
          ...(variant === "sessionId" ? { wrongSessionId: randomUUID() } : { wrongSandboxId: randomUUID() }),
        }, dummyToken));
        const outcome = await child.waitForEvent(
          (event) => event.event === "rejected" || event.event === "unexpected-session" || event.event === "fatal",
          15_000,
        );
        const exit = await child.waitExit();
        assert.equal(outcome.event, "rejected", `${variant} mismatch must reject; got ${JSON.stringify(outcome)} stderr=${child.stderr}`);
        assert.equal(exit.code, 0);
        assert.match(String(outcome.message), new RegExp(variant, "iu"));
        rejectedChecks.push({ name: variant, message: String(outcome.message) });
      }
      report.scenarios.p6a_wrong_triple = { rejectedChecks };
      process.stdout.write(`[t2] P6a wrong-triple rejection passed (${rejectedChecks.length} checks)\n`);
      return rejectedChecks;
    })();
    await assertScenarioClean("p6a");

    // ---------------------------------------------------------------------
    // P6b: released/invalid gateway credential must fail before upstream
    // ---------------------------------------------------------------------
    await (async () => {
      const workspace = await createWorkspace("p6b-invalid-credential");
      const upstream = new FakeModelUpstream();
      cleanups.push(() => upstream.close());
      const upstreamBaseUrl = await upstream.start();
      const prompt = "This turn must not run.";
      const jobPrefix = "worldtest_p6b_";
      upstream.handler = ({ send }) => send.text("Must never be reached.");
      let leaseA: ModelGatewayLease | undefined;
      try {
        leaseA = issueAiSdkLease(gateway, upstreamBaseUrl);
        const childA = await startChild("p6b-a", configFor({
          action: "turn",
          workspace,
          jobPrefix,
          sessionId: randomUUID(),
          prompt,
          stopAt: "submitted",
        }, leaseA.token));
        await childA.waitForEvent((event) => event.event === "submitted", 20_000);
        const triple = sessionTriple(childA);
        const submissionId = submittedId(childA);
        childA.kill("SIGKILL");
        await childA.waitExit();
        leaseA.release();
        leaseA = undefined;

        const releasedLease = issueAiSdkLease(gateway, upstreamBaseUrl);
        const releasedToken = releasedLease.token;
        releasedLease.release();
        const childB = await startChild("p6b-b", configFor({
          action: "recover",
          workspace,
          jobPrefix,
          ...triple,
          submissionId,
          drive: "explicit",
        }, releasedToken));
        const outcomeB = await childB.waitForAnyEvent(
          [
            (event) => event.event === "finished",
            (event) => event.event === "fatal",
            (event) => event.event === "drive-error",
          ],
          20_000,
        );
        const exitB = await childB.waitExit(8_000).catch(() => childB.stopGracefully());
        assert.equal(upstream.requests.length, 0, "invalid gateway credential must never reach the upstream provider");
        assert.deepEqual(await effectLines(workspace), []);
        const failureSignals = childB.events.filter((event) =>
          event.event === "drive-error" ||
          event.event === "fatal" ||
          event.event === "error-part" ||
          event.event === "tool-error-part" ||
          (event.event === "finished" && (event.textError !== null || event.driveError !== null || typeof event.finishReason === "object")));
        assert.ok(failureSignals.length > 0, "invalid gateway credential must surface as a failure");
        assert.deepEqual(upstream.failures, []);
        const result = {
          triple,
          submissionId,
          outcomeEvent: outcomeB.event,
          exitB,
          upstreamRequests: upstream.requests.length,
          failureSignals,
        };
        report.scenarios.p6b_invalid_credential = result;
        process.stdout.write(`[t2] P6b invalid-credential passed (outcome=${String(outcomeB.event)}, upstreamRequests=0)\n`);
        return result;
      } finally {
        leaseA?.release();
      }
    })();
    await assertScenarioClean("p6b");

    // ---------------------------------------------------------------------
    // P6c: missing workspace must surface an error, never silently succeed
    // ---------------------------------------------------------------------
    await (async () => {
      const workspace = join(rootDir, "workspaces", `missing-${randomUUID()}`);
      const upstream = new FakeModelUpstream();
      cleanups.push(() => upstream.close());
      const upstreamBaseUrl = await upstream.start();
      const marker = "MISSING-WS";
      const prompt = "Write MISSING-WS with recordMarker.";
      const jobPrefix = "worldtest_p6c_";
      upstream.handler = ({ request, send }) => {
        if (request.index === 0) {
          send.toolCall({
            callId: "call_missing_ws",
            name: "recordMarker",
            arguments: JSON.stringify({ text: marker }),
          });
          return;
        }
        send.text("Model observed a tool error from the missing workspace.");
      };
      let leaseA: ModelGatewayLease | undefined;
      let leaseB: ModelGatewayLease | undefined;
      try {
        leaseA = issueAiSdkLease(gateway, upstreamBaseUrl);
        const childA = await startChild("p6c-a", configFor({
          action: "turn",
          workspace,
          jobPrefix,
          sessionId: randomUUID(),
          prompt,
          stopAt: "submitted",
        }, leaseA.token));
        await childA.waitForEvent((event) => event.event === "submitted", 20_000);
        const triple = sessionTriple(childA);
        const submissionId = submittedId(childA);
        assert.equal(existsSync(workspace), false);
        childA.kill("SIGKILL");
        await childA.waitExit();
        leaseA.release();
        leaseA = undefined;

        leaseB = issueAiSdkLease(gateway, upstreamBaseUrl);
        const childB = await startChild("p6c-b", configFor({
          action: "missing-workspace",
          workspace,
          jobPrefix,
          ...triple,
          submissionId,
          drive: "explicit",
        }, leaseB.token));
        const outcomeB = await childB.waitForAnyEvent(
          [
            (event) => event.event === "finished",
            (event) => event.event === "fatal",
            (event) => event.event === "drive-error",
          ],
          20_000,
        );
        const exitB = await childB.waitExit(8_000).catch(() => childB.stopGracefully());
        leaseB.release();
        leaseB = undefined;

        assert.equal(existsSync(workspace), false, "missing workspace must not be created silently");
        const errorSignals = childB.events.filter((event) =>
          event.event === "tool-error-part" ||
          event.event === "error-part" ||
          event.event === "fatal" ||
          event.event === "drive-error" ||
          (event.event === "finished" && (event.textError !== null || event.driveError !== null)));
        const toolErrorMessages = childB.events
          .filter((event) => event.event === "tool-error-part" || event.event === "error-part" || event.event === "fatal")
          .map((event) => JSON.stringify(event));
        assert.ok(
          errorSignals.length > 0 || toolErrorMessages.length > 0,
          `missing workspace must surface an error; events=${JSON.stringify(childB.events)} stderr=${childB.stderr}`,
        );
        assert.ok(
          errorSignals.some((event) => JSON.stringify(event).includes("ENOENT")),
          `missing workspace error should identify the missing path/process (ENOENT); events=${JSON.stringify(errorSignals)}`,
        );
        assert.equal(exitB.code, 0, `missing-workspace child exit: ${JSON.stringify(exitB)} stderr=${childB.stderr}`);
        assert.deepEqual(upstream.failures, []);
        const result = {
          triple,
          submissionId,
          outcomeEvent: outcomeB.event,
          exitB,
          workspaceCreated: existsSync(workspace),
          errorSignals,
          upstreamRequests: upstream.requests.length,
        };
        report.scenarios.p6c_missing_workspace = result;
        process.stdout.write(`[t2] P6c missing-workspace passed (errorSignals=${errorSignals.length})\n`);
        return result;
      } finally {
        leaseA?.release();
        leaseB?.release();
      }
    })();
    await assertScenarioClean("p6c");

    // ---------------------------------------------------------------------
    // P6d: duplicate queue deliveries for an already finished run are no-ops
    // ---------------------------------------------------------------------
    await (async () => {
      const dummyToken = randomBytes(32).toString("base64url");
      const child = await startChild("p6d-duplicate-queue", configFor({
        action: "queue-duplicate",
        workspace: p1.workspace,
        jobPrefix: p1.jobPrefix,
        ...p1.triple,
        duplicateQueueCount: 2,
      }, dummyToken));
      const queued = await child.waitForEvent((event) => event.event === "queued", 15_000);
      assert.equal(queued.count, 2);
      const outcome = await child.waitForAnyEvent(
        [(event) => event.event === "finished", (event) => event.event === "fatal", (event) => event.event === "drive-error"],
        15_000,
      );
      const exit = await child.waitExit();
      assert.equal(outcome.event, "finished", `duplicate queue delivery failed: ${JSON.stringify(child.events)} stderr=${child.stderr}`);
      assert.equal(exit.code, 0);
      assert.deepEqual(await effectLines(p1.workspace), [p1.marker]);
      assert.equal(p1.upstream.requests.length, 3, "duplicate queue deliveries must not trigger another model request");
      const result = {
        queued: queued.count,
        modelRequestsUnchanged: p1.upstream.requests.length,
        effectsUnchanged: true,
        outcomeEvent: outcome.event,
      };
      report.scenarios.p6d_duplicate_queue = result;
      process.stdout.write("[t2] P6d duplicate-queue passed\n");
      return result;
    })();
    await assertScenarioClean("p6d");

    // ---------------------------------------------------------------------
    // P6e: a frozen (SIGSTOP) original process is not treated as dead; a
    // second process must skip driving while it lives and still tail the
    // same stream once the original resumes.
    // ---------------------------------------------------------------------
    await (async () => {
      const workspace = await createWorkspace("p6e-stale-process");
      const upstream = new FakeModelUpstream();
      cleanups.push(() => upstream.close());
      const upstreamBaseUrl = await upstream.start();
      const prompt = "Stream slowly while another process checks staleness.";
      const partial = "partial before freeze; ";
      const rest = "rest after resume.";
      const fullText = partial + rest;
      const jobPrefix = "worldtest_p6e_";
      let releaseGate!: () => void;
      const gate = new Promise<void>((resolveGate) => {
        releaseGate = resolveGate;
      });
      upstream.handler = async ({ request, send }) => {
        if (request.index !== 0) throw new Error(`unexpected duplicate model request ${request.index}`);
        if (!JSON.stringify(request.body).includes(prompt)) throw new Error("initial request missing prompt");
        send.startText();
        send.textDelta(partial);
        await Promise.race([gate, send.hold()]);
        if (send.aborted()) return;
        send.textDelta(rest);
        send.textDone(fullText);
      };
      let leaseA: ModelGatewayLease | undefined;
      let leaseB: ModelGatewayLease | undefined;
      try {
        leaseA = issueAiSdkLease(gateway, upstreamBaseUrl);
        const childA = await startChild("p6e-a", configFor({
          action: "turn",
          workspace,
          jobPrefix,
          sessionId: randomUUID(),
          prompt,
          signalFirstDelta: true,
        }, leaseA.token));
        const firstDelta = await childA.waitForEvent((event) => event.event === "first-delta", 25_000);
        assert.equal(firstDelta.text, partial);
        const triple = sessionTriple(childA);
        const submissionId = submittedId(childA);
        childA.signal("SIGSTOP");
        await sleep(120);

        leaseB = issueAiSdkLease(gateway, upstreamBaseUrl);
        const childB = await startChild("p6e-b", configFor({
          action: "recover",
          workspace,
          jobPrefix,
          ...triple,
          submissionId,
          drive: "explicit",
        }, leaseB.token));
        const driveEventB = await childB.waitForAnyEvent(
          [
            (event) => event.event === "drive",
            (event) => event.event === "drive-error",
            (event) => event.event === "fatal",
            (event) => event.event === "finished",
          ],
          15_000,
        );
        const secondProcessDriveOutcome = driveEventB.event === "drive" ? String(driveEventB.outcome) : String(driveEventB.event);
        assert.equal(
          driveEventB.event,
          "drive",
          `second process should report a drive outcome, got ${JSON.stringify(driveEventB)} stderr=${childB.stderr}`,
        );
        assert.equal(driveEventB.outcome, "skipped", "a live (frozen) original process must not be treated as dead");
        assert.equal(upstream.requests.length, 1, "second process must not issue a duplicate model request");

        releaseGate();
        childA.signal("SIGCONT");
        const finishedA = await childA.waitForEvent((event) => event.event === "finished", 25_000);
        const finishedB = await childB.waitForEvent((event) => event.event === "finished", 25_000);
        const exitA = await childA.waitExit();
        const exitB = await childB.waitExit();
        leaseA.release();
        leaseA = undefined;
        leaseB.release();
        leaseB = undefined;
        assert.equal(exitA.code, 0, `child A failed: ${JSON.stringify(exitA)} stderr=${childA.stderr}`);
        assert.equal(exitB.code, 0, `child B failed: ${JSON.stringify(exitB)} stderr=${childB.stderr}`);
        assert.equal(finishedA.text, fullText);
        assert.equal(finishedA.deltaText, fullText);
        assert.equal(finishedB.text, fullText, "second process must tail the same stream until session idle");
        assert.equal(finishedB.deltaText, fullText);
        assert.equal(finishedB.runId, triple.runId);
        assert.equal(upstream.requests.length, 1);
        assert.deepEqual(await effectLines(workspace), []);
        assert.deepEqual(upstream.failures, []);
        const result = {
          triple,
          submissionId,
          secondProcessDriveOutcome,
          modelRequests: upstream.requests.length,
          finalTextMatchedBothProcesses: true,
        };
        report.scenarios.p6e_frozen_process = result;
        process.stdout.write(`[t2] P6e frozen-process passed (drive=${secondProcessDriveOutcome})\n`);
        return result;
      } finally {
        if (childCounter > 0) {
          // Make sure the frozen child cannot outlive the test on failure.
          for (const child of children) {
            if (child.label === "p6e-a" && child.events.length >= 0) {
              try {
                child.signal("SIGCONT");
              } catch {
                // Already exited.
              }
            }
          }
        }
        leaseA?.release();
        leaseB?.release();
      }
    })();
    await assertScenarioClean("p6e");

    assert.equal(loadLinkSenseWorldConfig({
      WORKFLOW_POSTGRES_URL: world.url,
      DATABASE_URL: process.env.DATABASE_URL,
      WORKFLOW_POSTGRES_ENCRYPTION_KEYS: rawEncryptionKeys,
    }).connectionString, world.url);

    const reportPath = process.env.WORLD_TEST_REPORT_PATH ?? join(tmpdir(), "linksense-world-postgres-t2-report.json");
    await writeFile(reportPath, JSON.stringify(report, null, 2), "utf8");
    process.stdout.write(`[t2] ALL SCENARIOS PASSED\n[t2] report: ${reportPath}\n`);
  } finally {
    for (const child of children) {
      if (child.child.exitCode === null && child.child.signalCode === null) {
        try {
          child.signal("SIGCONT");
        } catch {
          // process already gone
        }
        child.kill("SIGKILL");
      }
    }
    await Promise.allSettled(children.map((child) => child.waitExit(5_000)));
    for (const cleanup of cleanups.reverse()) {
      await Promise.resolve(cleanup()).catch(() => undefined);
    }
    await rm(rootDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(`[t2] FAILED: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});