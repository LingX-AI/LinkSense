import { isExampleCredential, isExamplePostgresPassword } from "@linksense/shared/example-credentials"
import { parse as parsePostgresConnection } from "pg-connection-string"
import type { AppConfig } from "../config.js"
import { createLogger } from "../lib/logger.js"
import type { PrismaAuthRepository } from "../modules/auth/repository.js"

function usesExampleRedisPassword(connection: string): boolean {
  const url = URL.parse(connection)
  if (!url) return false
  return isExampleCredential(decodeURIComponent(url.password)) ||
    url.searchParams.getAll("password").some(isExampleCredential)
}

export async function assertProductionCredentials(
  config: AppConfig,
  repository: Pick<PrismaAuthRepository, "isSystemInitialized">,
  warn: (fields: string[]) => void = fields => createLogger("startup").warn(
    { fields }, "Initialized instance uses public example credentials. Plan a secure rotation.",
  ),
): Promise<void> {
  if (config.nodeEnv !== "production") return
  const fields = Object.entries({
    LINKSENSE_INITIALIZATION_TOKEN: config.initializationToken,
    LINKSENSE_JWT_SECRET: config.jwtSecret,
    LINKSENSE_LOGIN_RATE_LIMIT_HMAC_SECRET: config.loginRateLimitHmacSecret,
    LINKSENSE_PASSWORD_RESET_RATE_LIMIT_HMAC_SECRET: config.passwordResetRateLimitHmacSecret,
    LINKSENSE_CREDENTIAL_MASTER_KEY: config.credentialMasterKey,
    LINKSENSE_RUNNER_SHARED_SECRET: config.runnerSharedSecret,
    MINIO_ACCESS_KEY: config.minio.accessKey,
    MINIO_SECRET_KEY: config.minio.secretKey,
    ...(config.knowledge.enabled && {
      LINKSENSE_KB_ELASTICSEARCH_PASSWORD: config.knowledge.elasticsearch.password,
      DOCLING_SERVE_API_KEY: config.knowledge.docling.apiKey,
    }),
  }).filter(([, value]) => isExampleCredential(value)).map(([name]) => name)
  // Match pg's socket URLs, query overrides and handling of literal percent signs.
  const { password } = parsePostgresConnection(config.databaseUrl)
  if (isExamplePostgresPassword(password || process.env.PGPASSWORD)) {
    fields.push(password ? "DATABASE_URL" : "PGPASSWORD")
  }
  if (usesExampleRedisPassword(config.redisUrl)) fields.push("REDIS_URL")
  if (!fields.length) return

  // The persisted flag survives administrator deactivation and does not require a new migration.
  if (!(await repository.isSystemInitialized())) throw new Error(`EXAMPLE_CREDENTIAL_${fields[0]}`)
  warn(fields)
}
