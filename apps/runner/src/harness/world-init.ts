import { fileURLToPath } from "node:url";
import path from "node:path";

import { migrateDatabase } from "@workflow/world-postgres";
import type { Logger } from "pino";

import { createLogger } from "../lib/logger.js";
import { loadHarnessWorldSettings } from "./world-config.js";

export type HarnessWorldMigrationResult = {
  applied: readonly string[];
};

export type HarnessWorldInitDependencies = {
  migrate?: (connectionString: string) => Promise<HarnessWorldMigrationResult>;
  now?: () => Date;
};

export type HarnessWorldInitResult = {
  database: string;
  deploymentId: string;
  appliedMigrations: number;
};

/**
 * One-shot Runner image command that validates the dedicated World database
 * configuration and applies the official @workflow/world-postgres schema.
 * It never accepts the business DATABASE_URL as a fallback or logs the URL,
 * key ring, or database password.
 */
export async function initializeHarnessWorld(
  env: NodeJS.ProcessEnv = process.env,
  dependencies: HarnessWorldInitDependencies = {},
): Promise<HarnessWorldInitResult> {
  const settings = loadHarnessWorldSettings(env, dependencies.now?.() ?? new Date());
  const database = databaseName(settings.connectionString);
  const migrate =
    dependencies.migrate ??
    ((connectionString: string) => migrateDatabase(connectionString));
  const result = await migrate(settings.connectionString);
  return {
    database,
    deploymentId: settings.deploymentId,
    appliedMigrations: result.applied.length,
  };
}

export async function main(
  env: NodeJS.ProcessEnv = process.env,
  logger: Pick<Logger, "info" | "error"> = createLogger("world-init"),
  dependencies: HarnessWorldInitDependencies = {},
): Promise<void> {
  try {
    const result = await initializeHarnessWorld(env, dependencies);
    logger.info(result, "durable harness world schema ready");
  } catch (error) {
    logger.error(
      {
        errorClass: error instanceof Error ? error.name : "unknown",
        errorCode: safeErrorCode(error),
      },
      "durable harness world initialization failed",
    );
    throw error;
  }
}

function databaseName(connectionString: string): string {
  return decodeURIComponent(new URL(connectionString).pathname.replace(/^\//u, ""));
}

function safeErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

const invokedPath = process.argv[1];
if (
  invokedPath !== undefined &&
  path.resolve(invokedPath) === fileURLToPath(import.meta.url)
) {
  const deadline = setTimeout(() => {
    process.stderr.write("Durable harness World initialization timed out.\n");
    process.exit(1);
  }, 60_000);
  deadline.unref();
  main().catch(() => {
    process.exitCode = 1;
  }).finally(() => clearTimeout(deadline));
}
