import jwt from "@fastify/jwt"
import { aiHarnessSettingsSchema, RUNNER_TURN_START_CONTRACT_VERSION, type AiHarnessKind } from "@linksense/shared"
import Fastify from "fastify"
import { describe, expect, it, vi } from "vitest"

import type { RunnerClient } from "../src/adapters/runner.js"
import type { PrismaClient } from "../src/generated/prisma/client.js"
import { sendAppError } from "../src/lib/http.js"
import { sanitizeAuditMetadata } from "../src/modules/audit/service.js"
import { adminSystemRoutes } from "../src/modules/system/routes.js"
import { SystemService } from "../src/modules/system/service.js"
import { authenticationPlugin } from "../src/plugins/authentication.js"
import type { AppServices } from "../src/services.js"
import { testConfig } from "./test-config.js"

const actorId = "01900000-0000-7000-8000-000000000099"
const settingsUrl = "/api/v1/admin/ai-harness-settings"

function fixture(initial: Record<string, unknown> | null = null) {
  let settings = initial
  let lock = Promise.resolve()
  const systemSetting = {
    findUnique: vi.fn(async () => settings === null ? null : { settingsJson: settings }),
    upsert: vi.fn(async ({ update }: { update: { settingsJson: Record<string, unknown> } }) => {
      settings = update.settingsJson
    }),
  }
  const auditLog = { create: vi.fn() }
  const acquireLock = vi.fn(async (): Promise<() => void> => {
    const held = lock
    let release = () => {}
    lock = new Promise<void>((resolve) => { release = resolve })
    await held
    return release
  })
  const transaction = async <T>(
    callback: (tx: {
      $executeRaw: (sql: TemplateStringsArray) => Promise<void>
      systemSetting: typeof systemSetting
      auditLog: typeof auditLog
    }) => Promise<T>,
  ): Promise<T> => {
    let release: (() => void) | undefined
    try {
      return await callback({
        async $executeRaw(sql) {
          expect(sql.join("")).toContain("pg_advisory_xact_lock(hashtextextended('linksense-system-settings', 0))")
          release = await acquireLock()
        },
        systemSetting,
        auditLog,
      })
    } finally {
      release?.()
    }
  }
  const prisma = { systemSetting, $transaction: transaction } as unknown as PrismaClient
  const checkedAt = "2026-12-09T00:00:00.000Z"
  const component = { status: "available", reason_code: null, checked_at: checkedAt } as const
  const runnerHealth = {
    status: "available",
    ai_harness: "codex",
    checked_at: checkedAt,
    workspace: component,
    codex_home: component,
    codex_app_server: { ...component, cached: false },
    running_turns: 0,
    app_server_processes: 0,
    concurrency_limit: 20,
    app_server_process_limit: 20,
    process_limit: 20,
    turn_start_contract_version: RUNNER_TURN_START_CONTRACT_VERSION,
  } satisfies Awaited<ReturnType<RunnerClient["health"]>>
  const available: AiHarnessKind[] = ["codex", "pi"]
  const health = vi.fn<RunnerClient["health"]>().mockResolvedValue({ ...runnerHealth, available_ai_harnesses: available })
  const service = (config = testConfig()) => new SystemService(
    prisma,
    {} as ConstructorParameters<typeof SystemService>[1],
    { health },
    {} as ConstructorParameters<typeof SystemService>[3],
    {} as ConstructorParameters<typeof SystemService>[4],
    {} as ConstructorParameters<typeof SystemService>[5],
    config,
    {} as ConstructorParameters<typeof SystemService>[7],
  )
  return { service, health, runnerHealth, systemSetting, auditLog, acquireLock, available }
}

describe("default AI harness settings", () => {
  it("defaults to Codex on fresh state and keeps the production installation selection for existing rows", async () => {
    const fresh = fixture()
    await expect(fresh.service().bootstrap()).resolves.toMatchObject({ initialized: false, ai_harness: "codex" })
    expect(fresh.health).not.toHaveBeenCalled()

    const legacy = fixture({ system_initialized: true, organization_display_name: "Example" })
    for (const harness of ["pi", "dsh"] as const) {
      const service = legacy.service(testConfig({ NODE_ENV: "production", LINKSENSE_AI_HARNESS: harness }))
      await expect(service.resolveDefaultAiHarness()).resolves.toBe(harness)
      await expect(service.bootstrap()).resolves.toMatchObject({ initialized: true, ai_harness: harness })
    }
    expect(legacy.health).not.toHaveBeenCalled()
  })

  it("allows only one concurrent first choice, preserves settings and audit, and reads the result after recreation", async () => {
    const initial = { system_initialized: true, organization_display_name: "Example" }
    const { service, auditLog, systemSetting, acquireLock, health, available } = fixture(initial)
    const config = testConfig({ NODE_ENV: "production", LINKSENSE_AI_HARNESS: "dsh" })
    const firstInstance = service(config)
    const choices = await Promise.allSettled([
      firstInstance.selectAiHarness(actorId, "pi", { userAgent: "test-browser" }),
      service(config).selectAiHarness(actorId, "codex", {}),
    ])
    expect(choices[0]).toEqual({
      status: "fulfilled",
      value: { selected: "pi", effective: "pi", available, environment_override: false },
    })
    expect(choices[1]).toMatchObject({ status: "rejected", reason: { code: "CONFLICT" } })
    expect(acquireLock).toHaveBeenCalledTimes(2)
    expect(systemSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: { settingsJson: { ...initial, default_ai_harness: "pi" }, updatedBy: actorId },
    }))
    expect(auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId, action: "default_ai_harness_selected", metadataJson: { harness: "pi" }, userAgent: "test-browser",
      }),
    })
    expect(sanitizeAuditMetadata("default_ai_harness_selected", { harness: "pi", extra: "unrelated" })).toEqual({ harness: "pi" })

    health.mockRejectedValue(new Error("offline test runner"))
    const restarted = service(config)
    await expect(restarted.resolveDefaultAiHarness()).resolves.toBe("pi")
    await expect(restarted.bootstrap()).resolves.toMatchObject({ ai_harness: "pi" })
    await expect(restarted.selectAiHarness(actorId, "pi", {})).resolves.toEqual({
      selected: "pi", effective: "pi", available: [], environment_override: false,
    })
    expect(systemSetting.upsert).toHaveBeenCalledTimes(1)
    expect(auditLog.create).toHaveBeenCalledTimes(1)
  })

  it("honors a development override without replacing the stored selection", async () => {
    const { service, systemSetting, auditLog, available } = fixture({ default_ai_harness: "pi" })
    const overridden = service(testConfig({ NODE_ENV: "development", LINKSENSE_AI_HARNESS: "codex" }))
    await expect(overridden.resolveDefaultAiHarness()).resolves.toBe("codex")
    await expect(overridden.bootstrap()).resolves.toMatchObject({ ai_harness: "codex" })
    await expect(overridden.getAiHarnessSettings()).resolves.toEqual({
      selected: "pi", effective: "codex", available, environment_override: true,
    })
    await expect(overridden.selectAiHarness(actorId, "codex", {})).rejects.toMatchObject({ code: "CONFLICT" })
    expect(systemSetting.upsert).not.toHaveBeenCalled()
    expect(auditLog.create).not.toHaveBeenCalled()
  })

  it("rejects unprobed runtimes and does not infer availability from the installed harness", async () => {
    const { service, health, runnerHealth, systemSetting } = fixture({ system_initialized: true })
    const system = service()
    await expect(system.selectAiHarness(actorId, "dsh", {})).rejects.toMatchObject({ code: "AI_HARNESS_UNSUPPORTED" })
    health.mockResolvedValue(runnerHealth)
    await expect(system.getAiHarnessSettings()).resolves.toMatchObject({ available: [], effective: "codex", selected: null })
    await expect(system.selectAiHarness(actorId, "codex", {})).rejects.toMatchObject({ code: "RUNNER_UNAVAILABLE" })
    health.mockResolvedValue({ ...runnerHealth, status: "unavailable", available_ai_harnesses: ["codex"] })
    await expect(system.selectAiHarness(actorId, "codex", {})).rejects.toMatchObject({ code: "RUNNER_UNAVAILABLE" })
    expect(systemSetting.upsert).not.toHaveBeenCalled()
  })
})

describe("administrator AI harness settings routes", () => {
  it("rejects unauthorized requests and accepts only a valid first selection from an active admin", async () => {
    const { service, health, systemSetting } = fixture({ system_initialized: true })
    const app = Fastify()
    const admin = { id: actorId, email: "admin@example.test", name: "Admin", role: "admin", status: "active", authValidAfter: new Date(0) }
    const member = {
      ...admin, id: "01900000-0000-7000-8000-000000000100", email: "member@example.test", role: "user",
    }
    const prisma = {
      user: { findUnique: async ({ where }: { where: { id: string } }) => [admin, member].find(({ id }) => id === where.id) },
    } as unknown as PrismaClient
    try {
      await app.register(jwt, { secret: "test".repeat(8), sign: { expiresIn: "5m" } })
      await app.register(authenticationPlugin, { prisma })
      app.setErrorHandler((error, request, reply) => sendAppError(reply, request, error))
      await app.register(adminSystemRoutes, { prefix: "/api/v1/admin", services: { system: service() } as AppServices })
      function auth(user: typeof admin) {
        return { authorization: `Bearer ${app.jwt.sign({
          sub: user.id, email: user.email, role: user.role, auth_valid_after: user.authValidAfter.toISOString(),
        })}` }
      }
      for (const method of ["GET", "PUT"] as const) {
        const base = { method, url: settingsUrl, ...(method === "PUT" ? { payload: { harness: "pi" } } : {}) }
        expect((await app.inject(base)).statusCode).toBe(401)
        expect((await app.inject({ ...base, headers: auth(member) })).statusCode).toBe(403)
      }
      const headers = auth(admin)
      const options = { method: "PUT" as const, url: settingsUrl, headers }
      for (const payload of [{ harness: "unknown" }, { harness: "pi", owner: actorId }]) {
        const invalid = await app.inject({ ...options, payload })
        expect(invalid.statusCode).toBe(400)
        expect(invalid.json()).toMatchObject({ error_code: "VALIDATION_ERROR" })
      }
      expect(health).not.toHaveBeenCalled()
      expect(systemSetting.upsert).not.toHaveBeenCalled()

      const first = await app.inject({ method: "GET", url: settingsUrl, headers })
      expect(first.statusCode).toBe(200)
      expect(first.headers["cache-control"]).toBe("private, no-store")
      expect(aiHarnessSettingsSchema.parse(first.json().data)).toMatchObject({ effective: "codex", selected: null })
      const saved = await app.inject({ ...options, payload: { harness: "pi" } })
      expect(saved.statusCode).toBe(200)
      expect(aiHarnessSettingsSchema.parse(saved.json().data)).toMatchObject({ effective: "pi", selected: "pi" })
    } finally {
      await app.close()
    }
  })
})
