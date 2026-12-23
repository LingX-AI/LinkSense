import { createWorld } from "@workflow/world-postgres";

export const WORLD_TEST_DB_PREFIX = "linksense_world_test_";
export const WORLD_TEST_ROLE_PREFIX = "linksense_world_role_";
export const WORLD_TEST_DEPLOYMENT_ID = "linksense-world-test-v1";
export const WORLD_TEST_AGENT_ID = "linksense-world-postgres-test";
export const WORLD_TEST_MODEL = "fixture-model";
export const WORLD_TEST_PROVIDER_API_KEY = "fixture-provider-key";

export type LinkSenseEncryptionKey = {
  id: string;
  from: string;
  key: string;
};

export type LinkSenseWorldConfig = {
  connectionString: string;
  encryptionKeys: LinkSenseEncryptionKey[];
};

export type WorldChildStopAt = "submitted" | "first-text-delta" | "tool-result" | "tool-executing";

export type WorldChildAction =
  | "turn"
  | "recover"
  | "queue-duplicate"
  | "wrong-triple"
  | "missing-workspace";

export type WorldChildConfig = {
  action: WorldChildAction;
  workspace: string;
  jobPrefix: string;
  sessionId: string;
  gatewayBaseUrl: string;
  gatewayToken: string;
  model: string;
  runId?: string | undefined;
  sandboxId?: string | undefined;
  prompt?: string | undefined;
  submissionId?: string | undefined;
  stopAt?: WorldChildStopAt | undefined;
  drive?: "explicit" | "none" | undefined;
  hangTool?: boolean | undefined;
  signalFirstDelta?: boolean | undefined;
  duplicateQueueCount?: number | undefined;
  wrongSessionId?: string | undefined;
  wrongSandboxId?: string | undefined;
  autoRecoverTimeoutMs?: number | undefined;
};

const isoDateTimePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u;
const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function databaseNameOf(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return undefined;
    const name = decodeURIComponent(url.pathname.replace(/^\/+/u, ""));
    return name.length > 0 ? name : undefined;
  } catch {
    return undefined;
  }
}

export function assertWorldTestDatabaseUrl(raw: string, businessDatabaseUrl?: string): string {
  const databaseName = databaseNameOf(raw);
  if (databaseName === undefined) {
    throw new Error("WORKFLOW_POSTGRES_URL must be a valid postgresql:// connection string");
  }
  if (!/^linksense_world_test_[a-z0-9_]{4,}$/u.test(databaseName)) {
    throw new Error(
      `Refusing to use database "${databaseName}": World tests only run against a database named ${WORLD_TEST_DB_PREFIX}<suffix>`,
    );
  }
  if (businessDatabaseUrl !== undefined) {
    const businessDatabaseName = databaseNameOf(businessDatabaseUrl);
    if (businessDatabaseName === databaseName) {
      throw new Error(
        `Refusing to use "${databaseName}" for World tests: it is the business database named by DATABASE_URL`,
      );
    }
  }
  return databaseName;
}

export function parseWorldEncryptionKeys(raw: string | undefined): LinkSenseEncryptionKey[] {
  if (raw === undefined || raw.trim().length === 0) {
    throw new Error(
      "WORKFLOW_POSTGRES_ENCRYPTION_KEYS must be set explicitly for the World test; unencrypted runs are not accepted",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("WORKFLOW_POSTGRES_ENCRYPTION_KEYS is not valid JSON");
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("WORKFLOW_POSTGRES_ENCRYPTION_KEYS must be a non-empty JSON array");
  }
  const seenIds = new Set<string>();
  const keys: LinkSenseEncryptionKey[] = [];
  for (const [index, entry] of parsed.entries()) {
    if (!isRecord(entry)) {
      throw new Error(`WORKFLOW_POSTGRES_ENCRYPTION_KEYS[${index}] must be an object`);
    }
    const { id, from, key } = entry;
    if (typeof id !== "string" || id.length === 0) {
      throw new Error(`WORKFLOW_POSTGRES_ENCRYPTION_KEYS[${index}].id must be a non-empty string`);
    }
    if (seenIds.has(id)) {
      throw new Error(`WORKFLOW_POSTGRES_ENCRYPTION_KEYS[${index}].id "${id}" is duplicated`);
    }
    seenIds.add(id);
    if (typeof from !== "string" || !isoDateTimePattern.test(from) || !Number.isFinite(Date.parse(from))) {
      throw new Error(
        `WORKFLOW_POSTGRES_ENCRYPTION_KEYS[${index}].from must be an ISO-8601 timestamp with an explicit offset`,
      );
    }
    if (typeof key !== "string" || !base64Pattern.test(key) || Buffer.from(key, "base64").length !== 32) {
      throw new Error(
        `WORKFLOW_POSTGRES_ENCRYPTION_KEYS[${index}].key must be a base64-encoded 32-byte key`,
      );
    }
    keys.push({ id, from, key });
  }
  const now = Date.now();
  if (!keys.some((entry) => Date.parse(entry.from) <= now)) {
    throw new Error("WORKFLOW_POSTGRES_ENCRYPTION_KEYS has no key active at the current time");
  }
  return keys;
}

export function loadLinkSenseWorldConfig(env: NodeJS.ProcessEnv): LinkSenseWorldConfig {
  const rawUrl = env.WORKFLOW_POSTGRES_URL;
  if (rawUrl === undefined || rawUrl.trim().length === 0) {
    throw new Error(
      "WORKFLOW_POSTGRES_URL must be set explicitly for the World test; DATABASE_URL is never used as a fallback",
    );
  }
  assertWorldTestDatabaseUrl(rawUrl, env.DATABASE_URL);
  return {
    connectionString: rawUrl,
    encryptionKeys: parseWorldEncryptionKeys(env.WORKFLOW_POSTGRES_ENCRYPTION_KEYS),
  };
}

export function createLinkSenseTestWorld(
  env: NodeJS.ProcessEnv,
  options: Pick<WorldChildConfig, "jobPrefix" | "stopAt">,
): ReturnType<typeof createWorld> {
  const config = loadLinkSenseWorldConfig(env);
  return createWorld({
    connectionString: config.connectionString,
    encryptionKeys: config.encryptionKeys,
    deploymentId: WORLD_TEST_DEPLOYMENT_ID,
    jobPrefix: options.jobPrefix,
    // Crash targets use explicit drive (or submit only). A competing startup
    // worker could hold a delivery lock across SIGKILL and into recovery.
    skipWorkers: options.stopAt !== undefined,
    queueConcurrency: 1,
    maxPoolSize: 4,
    applicationManagedShutdown: true,
  });
}

export function harnessAgentQueueName(agentId: string): string {
  return `__harnessagent_wkf_workflow_workflow//@ai-sdk/harness//${agentId}`;
}