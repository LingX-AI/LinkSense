import { z } from "zod";

export type HarnessWorldEncryptionKey = {
  id: string;
  from: string;
  key: string;
};

const encryptionKeySchema = z.strictObject({
  id: z.string().trim().min(1).max(64),
  from: z.iso.datetime({ offset: true }),
  key: z.string().refine((value) => {
    try {
      return Buffer.from(value, "base64").byteLength === 32;
    } catch {
      return false;
    }
  }, "expected a base64-encoded 32-byte key"),
});

export class HarnessWorldConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HarnessWorldConfigurationError";
  }
}

/**
 * Parse the production World key ring. Missing or unusable keys never fall
 * back to generated test keys: every caller must provide a stable key ring.
 */
export function parseHarnessWorldEncryptionKeys(
  raw: string | undefined,
  now = new Date(),
): HarnessWorldEncryptionKey[] {
  if (raw === undefined || raw.trim().length === 0) {
    throw new HarnessWorldConfigurationError(
      "WORKFLOW_POSTGRES_ENCRYPTION_KEYS is required for the durable harness World",
    );
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    throw new HarnessWorldConfigurationError(
      "WORKFLOW_POSTGRES_ENCRYPTION_KEYS must be a JSON array",
    );
  }
  if (!Array.isArray(decoded) || decoded.length === 0) {
    throw new HarnessWorldConfigurationError(
      "WORKFLOW_POSTGRES_ENCRYPTION_KEYS must contain at least one key",
    );
  }
  const keys = decoded.map((entry, index) => {
    const parsed = encryptionKeySchema.safeParse(entry);
    if (!parsed.success) {
      throw new HarnessWorldConfigurationError(
        `WORKFLOW_POSTGRES_ENCRYPTION_KEYS[${index}] is invalid`,
      );
    }
    return parsed.data;
  });
  if (new Set(keys.map((entry) => entry.id)).size !== keys.length) {
    throw new HarnessWorldConfigurationError(
      "WORKFLOW_POSTGRES_ENCRYPTION_KEYS contains duplicate key ids",
    );
  }
  if (
    !keys.some(
      (entry) => Date.parse(entry.from) <= now.getTime(),
    )
  ) {
    throw new HarnessWorldConfigurationError(
      "WORKFLOW_POSTGRES_ENCRYPTION_KEYS has no active key",
    );
  }
  return keys;
}

export function loadHarnessWorldSettings(
  env: NodeJS.ProcessEnv,
  now = new Date(),
): {
  connectionString: string;
  encryptionKeys: HarnessWorldEncryptionKey[];
  deploymentId: string;
  queueConcurrency: number;
  maxPoolSize: number;
} {
  const connectionString = env.WORKFLOW_POSTGRES_URL?.trim();
  if (!connectionString) {
    throw new HarnessWorldConfigurationError(
      "WORKFLOW_POSTGRES_URL is required for the durable harness World",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch {
    throw new HarnessWorldConfigurationError(
      "WORKFLOW_POSTGRES_URL must be a valid PostgreSQL URL",
    );
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new HarnessWorldConfigurationError(
      "WORKFLOW_POSTGRES_URL must use the postgres protocol",
    );
  }
  assertNoTransactionPooling(parsed);
  if ([env.DATABASE_URL, env.LINKSENSE_BUSINESS_POSTGRES_URL].some(
    (businessUrl) => businessUrl && samePostgresDatabase(parsed, businessUrl),
  )) {
    throw new HarnessWorldConfigurationError(
      "WORKFLOW_POSTGRES_URL must not reuse the business DATABASE_URL",
    );
  }
  const deploymentId =
    env.LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID?.trim() || "linksense-harness-v1";
  if (
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/u.test(deploymentId) ||
    deploymentId === "postgres"
  ) {
    throw new HarnessWorldConfigurationError(
      "LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID is invalid",
    );
  }
  const rawQueueConcurrency = env.WORKFLOW_POSTGRES_WORKER_CONCURRENCY?.trim();
  const queueConcurrency = rawQueueConcurrency
    ? Number(rawQueueConcurrency)
    : 10;
  if (
    !Number.isInteger(queueConcurrency) ||
    queueConcurrency < 1 ||
    queueConcurrency > 50
  ) {
    throw new HarnessWorldConfigurationError(
      "WORKFLOW_POSTGRES_WORKER_CONCURRENCY must be an integer between 1 and 50",
    );
  }
  return {
    connectionString,
    encryptionKeys: parseHarnessWorldEncryptionKeys(
      env.WORKFLOW_POSTGRES_ENCRYPTION_KEYS,
      now,
    ),
    deploymentId,
    queueConcurrency,
    maxPoolSize: Math.max(4, Math.min(queueConcurrency, 10) + 2),
  };
}

function assertNoTransactionPooling(url: URL): void {
  for (const [key, value] of url.searchParams) {
    const normalized = value.trim().toLowerCase();
    if (
      (key.toLowerCase() === "pgbouncer" && normalized === "true") ||
      ((key.toLowerCase() === "pool_mode" || key.toLowerCase() === "pooling") &&
        normalized === "transaction")
    ) {
      throw new HarnessWorldConfigurationError(
        "WORKFLOW_POSTGRES_URL must not use transaction pooling",
      );
    }
  }
}

function samePostgresDatabase(left: URL, rightValue: string): boolean {
  let right: URL;
  try {
    right = new URL(rightValue);
  } catch {
    return false;
  }
  if (right.protocol !== "postgres:" && right.protocol !== "postgresql:") {
    return false;
  }
  const [leftHost, leftPort, leftDatabase] = databaseIdentity(left);
  const [rightHost, rightPort, rightDatabase] = databaseIdentity(right);
  return (
    leftHost === rightHost &&
    leftPort === rightPort &&
    leftDatabase !== "" &&
    leftDatabase === rightDatabase
  );
}

function databaseIdentity(url: URL): [host: string, port: number, database: string] {
  // node-postgres accepts host and port from the query string as overrides.
  const host = url.searchParams.getAll("host").at(-1) || decodeURIComponent(url.hostname);
  const port = url.searchParams.getAll("port").at(-1) || url.port || "5432";
  return [
    host.toLowerCase().replace(/\.$/u, ""),
    Number.parseInt(port, 10),
    decodeURI(url.pathname.slice(1)),
  ];
}
