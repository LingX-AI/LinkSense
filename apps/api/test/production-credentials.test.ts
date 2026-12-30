import { readFileSync } from "node:fs"
import { parseEnv } from "node:util"
import { describe, expect, it, vi } from "vitest"

import { decryptJson, encryptJson } from "../src/lib/crypto.js"
import { assertProductionCredentials } from "../src/operations/production-credentials.js"
import { testConfig } from "./test-config.js"

const example = parseEnv(readFileSync(new URL("../../../.env.example", import.meta.url), "utf8"))
const hostExample = parseEnv(readFileSync(new URL("../../../deploy/development/env.host.example", import.meta.url), "utf8"))
const production = { NODE_ENV: "production" }
const fresh = { isSystemInitialized: async () => false }
const upgraded = { isSystemInitialized: async () => true }

describe("production startup credentials", () => {
  it.each(["core", "full"])("allows fresh and upgraded %s instances without an initialization token", async (edition) => {
    const config = testConfig({ NODE_ENV: "production", LINKSENSE_EDITION: edition, LINKSENSE_INITIALIZATION_TOKEN: " " })
    await expect(assertProductionCredentials(config, fresh)).resolves.toBeUndefined()
    await expect(assertProductionCredentials(config, upgraded)).resolves.toBeUndefined()
    await expect(assertProductionCredentials(testConfig({ ...production, LINKSENSE_EDITION: edition, LINKSENSE_INITIALIZATION_TOKEN: "i".repeat(64) }), fresh)).resolves.toBeUndefined()
  })

  it.each([
    "LINKSENSE_JWT_SECRET", "LINKSENSE_LOGIN_RATE_LIMIT_HMAC_SECRET",
    "LINKSENSE_PASSWORD_RESET_RATE_LIMIT_HMAC_SECRET", "LINKSENSE_CREDENTIAL_MASTER_KEY",
    "LINKSENSE_RUNNER_SHARED_SECRET", "DATABASE_URL", "REDIS_URL", "MINIO_ACCESS_KEY",
    "MINIO_SECRET_KEY", "LINKSENSE_KB_ELASTICSEARCH_PASSWORD", "DOCLING_SERVE_API_KEY",
  ])("rejects even a single example value in %s on fresh installations", async (key) => {
    const config = testConfig({ ...production, [key]: example[key] })
    await expect(assertProductionCredentials(config, fresh)).rejects.toThrow(`EXAMPLE_CREDENTIAL_${key}`)
  })

  it("detects reused and URL-encoded example passwords on different hosts", async () => {
    const url = new URL(example.DATABASE_URL ?? "")
    url.hostname = "db.example.org"
    url.password = `%${url.password.charCodeAt(0).toString(16)}${url.password.slice(1)}`
    await expect(assertProductionCredentials(testConfig({ ...production, DATABASE_URL: url.href }), fresh))
      .rejects.toThrow("EXAMPLE_CREDENTIAL_DATABASE_URL")
    await expect(assertProductionCredentials(testConfig({ ...production, LINKSENSE_INITIALIZATION_TOKEN: example.LINKSENSE_JWT_SECRET }), fresh))
      .rejects.toThrow("EXAMPLE_CREDENTIAL_LINKSENSE_INITIALIZATION_TOKEN")
  })

  it("accepts a literal percent sign supported by the PostgreSQL driver on upgrade", async () => {
    const url = new URL(testConfig().databaseUrl)
    url.password = "fixture%value"
    await expect(assertProductionCredentials(testConfig({ ...production, DATABASE_URL: url.href }), upgraded))
      .resolves.toBeUndefined()
  })

  it("checks PGPASSWORD only when pg falls back to the environment", async () => {
    vi.stubEnv("PGPASSWORD", example.POSTGRES_PASSWORD)
    try {
      const url = new URL(testConfig().databaseUrl)
      await expect(assertProductionCredentials(testConfig(production), fresh)).resolves.toBeUndefined()
      url.password = ""
      const config = testConfig({ ...production, DATABASE_URL: url.href })
      await expect(assertProductionCredentials(config, fresh)).rejects.toThrow("EXAMPLE_CREDENTIAL_PGPASSWORD")
      const warn = vi.fn()
      await assertProductionCredentials(config, upgraded, warn)
      expect(warn).toHaveBeenCalledExactlyOnceWith(["PGPASSWORD"])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it("allows the host template's database username as a MinIO account name", async () => {
    const { username } = new URL(hostExample.DATABASE_URL ?? "")
    await expect(assertProductionCredentials(testConfig({ ...production, MINIO_ACCESS_KEY: username }), fresh))
      .resolves.toBeUndefined()
  })

  it("checks the effective PostgreSQL password for socket connections and query overrides", async () => {
    const url = new URL(example.DATABASE_URL ?? "")
    const socketUrl = `postgresql://user:${url.password}@/db?host=/tmp`
    await expect(assertProductionCredentials(testConfig({ ...production, DATABASE_URL: socketUrl }), fresh))
      .rejects.toThrow("EXAMPLE_CREDENTIAL_DATABASE_URL")
    url.searchParams.set("password", "replacement")
    await expect(assertProductionCredentials(testConfig({ ...production, DATABASE_URL: url.href }), fresh))
      .resolves.toBeUndefined()
    url.password = "replacement"
    url.searchParams.set("password", example.POSTGRES_PASSWORD ?? "")
    await expect(assertProductionCredentials(testConfig({ ...production, DATABASE_URL: url.href }), fresh))
      .rejects.toThrow("EXAMPLE_CREDENTIAL_DATABASE_URL")
  })

  it.each([
    "DATABASE_URL", "LINKSENSE_JWT_SECRET", "LINKSENSE_LOGIN_RATE_LIMIT_HMAC_SECRET",
    "LINKSENSE_PASSWORD_RESET_RATE_LIMIT_HMAC_SECRET", "LINKSENSE_CREDENTIAL_MASTER_KEY",
    "LINKSENSE_RUNNER_SHARED_SECRET",
  ])("checks the host development template's %s without interrupting upgrades", async (key) => {
    const config = testConfig({ ...production, [key]: hostExample[key] })
    await expect(assertProductionCredentials(config, fresh)).rejects.toThrow(`EXAMPLE_CREDENTIAL_${key}`)
    const warn = vi.fn()
    await assertProductionCredentials(config, upgraded, warn)
    expect(warn).toHaveBeenCalledExactlyOnceWith([key])
  })

  it("preserves legacy encrypted data and warns with field names only", async () => {
    const config = testConfig({ NODE_ENV: "production", LINKSENSE_CREDENTIAL_MASTER_KEY: example.LINKSENSE_CREDENTIAL_MASTER_KEY })
    const sealed = encryptJson({ enabled: true }, config.credentialMasterKey, config.credentialKeyId)
    const warn = vi.fn()
    await assertProductionCredentials(config, upgraded, warn)
    expect(warn.mock.calls).toEqual([[["LINKSENSE_CREDENTIAL_MASTER_KEY"]]])
    expect(decryptJson(sealed, config.credentialMasterKey, config.credentialKeyId)).toEqual({ enabled: true })
  })

  it("does not treat a database error as an existing installation", async () => {
    const unavailable = { isSystemInitialized: async () => { throw new Error("unavailable") } }
    const config = testConfig({ ...production, LINKSENSE_JWT_SECRET: example.LINKSENSE_JWT_SECRET })
    await expect(assertProductionCredentials(config, unavailable)).rejects.toThrow("unavailable")
  })

  it.each(["development", "test"])("leaves %s defaults alone", async (nodeEnv) => {
    const config = testConfig({ NODE_ENV: nodeEnv, LINKSENSE_JWT_SECRET: example.LINKSENSE_JWT_SECRET })
    await expect(assertProductionCredentials(config, fresh)).resolves.toBeUndefined()
  })
})
