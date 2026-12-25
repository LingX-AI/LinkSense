import jwt from "@fastify/jwt"
import { aiHarnessSettingsSchema, RUNNER_TURN_START_CONTRACT_VERSION, type AiHarnessKind, type UpdateManagedModelProvider, type ManagedPricedModel } from "@linksense/shared"
import Fastify from "fastify"
import { describe, expect, it, vi } from "vitest"

import type { RunnerClient } from "../src/adapters/runner.js"
import type { PrismaClient } from "../src/generated/prisma/client.js"
import { sendAppError } from "../src/lib/http.js"
import { sanitizeAuditMetadata } from "../src/modules/audit/service.js"
import { ModelProviderSettingsService } from "../src/modules/system/model-provider-settings.js"
import type { ModelProviderProbeClient } from "../src/modules/system/model-provider-probe.js"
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
    update: vi.fn(async ({ data }: { data: { settingsJson: Record<string, unknown> } }) => {
      settings = data.settingsJson
    }),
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
  const prepareAgentPackage = vi.fn<RunnerClient["prepareAgentPackage"]>().mockResolvedValue({ status: "preparing" })
  const service = (config = testConfig()) => new SystemService(
    prisma,
    {} as ConstructorParameters<typeof SystemService>[1],
    { health, prepareAgentPackage },
    {} as ConstructorParameters<typeof SystemService>[3],
    {} as ConstructorParameters<typeof SystemService>[4],
    {} as ConstructorParameters<typeof SystemService>[5],
    config,
    {} as ConstructorParameters<typeof SystemService>[7],
  )
  return { service, health, prepareAgentPackage, runnerHealth, systemSetting, auditLog, acquireLock, available, prisma }
}

const pendingSetup = { system_initialized: true, initial_setup_required: true, default_ai_harness: "pi" }
const completion = { harness: "pi", expected_revision: 1 } as const
const savedModel: ManagedPricedModel = {
  id: "setup-model", display_name: "Setup", kind: "chat", enabled: true,
  context_window: null,
  supported_reasoning_efforts: ["medium"], default_reasoning_effort: "medium",
  input_price_per_million: "0", cached_input_price_per_million: "0", output_price_per_million: "0",
}
const savedChannel = {
  id: "primary", provider: "openai_compatible", provider_project: null, provider_location: null,
  base_url: "https://models.example.test/v1", protocol_mode: "chat_completions_bridge",
  api_key: "setup-test-key", test_model_id: "different-model", models: [savedModel],
} satisfies UpdateManagedModelProvider

function setupFixture(initial: Record<string, unknown> = pendingSetup, locked = false) {
  const state = fixture(initial)
  const config = testConfig({ LINKSENSE_ADMIN_MODEL_MANAGEMENT_ENABLED: String(!locked) })
  const testConnection = vi.fn<ModelProviderProbeClient["testConnection"]>()
    .mockResolvedValue({ status: "success", model_id: savedModel.id })
  const models = new ModelProviderSettingsService(
    state.prisma, config, { readContextWindows: async () => new Map() },
    { testConnection, discover: vi.fn(), detectProtocol: vi.fn() },
  )
  const system = state.service(config)
  const configure = (revision = 0) => models.update(actorId, {
    expected_revision: revision, default_model: savedModel.id, providers: [savedChannel],
  }, {})
  const complete = () => system.completeInitialSetup(actorId, completion, models, {})
  return { ...state, models, system, testConnection, configure, complete }
}

describe("initial installation", () => {
  it("keeps the setup gate after saving an Agent and model, and unlocks tasks only after a verified connection", async () => {
    const state = setupFixture({ system_initialized: true, initial_setup_required: true, default_ai_harness_selection_required: true })
    await expect(state.complete()).rejects.toMatchObject({ code: "AI_HARNESS_SELECTION_REQUIRED" })
    await state.system.selectAiHarness(actorId, "pi", {})
    await expect(state.complete()).rejects.toMatchObject({ code: "MODEL_PROVIDER_NOT_CONFIGURED" })
    await state.configure()
    await expect(state.service().bootstrap()).resolves.toMatchObject({
      initialized: true, initial_setup_required: true, default_ai_harness_selection_required: false, ai_harness: "pi",
    })
    await expect(state.service().resolveDefaultAiHarness()).rejects.toMatchObject({ code: "MODEL_PROVIDER_NOT_CONFIGURED" })
    await expect(state.models.resolveRuntimeForSelection(savedModel.id, "medium")).rejects.toMatchObject({ code: "MODEL_PROVIDER_NOT_CONFIGURED" })
    await expect(state.models.getAdminSettings()).resolves.toMatchObject({ configured: true, revision: 1 })
    expect(state.testConnection).not.toHaveBeenCalled()
    state.testConnection.mockResolvedValueOnce({ status: "unsupported", model_id: savedModel.id })
    await expect(state.complete()).rejects.toMatchObject({ code: "MODEL_PROVIDER_CONNECTION_FAILED" })
    expect(state.systemSetting.update).not.toHaveBeenCalled()
    await expect(state.complete()).resolves.toEqual({ completed: true })
    expect(state.testConnection).toHaveBeenCalledWith(expect.objectContaining({
      kind: "chat", model_id: savedModel.id, api_key: savedChannel.api_key,
      base_url: savedChannel.base_url, protocol_mode: savedChannel.protocol_mode,
    }))
    await expect(state.service().bootstrap()).resolves.toMatchObject({ initial_setup_required: false, ai_harness: "pi" })
    await expect(state.service().resolveDefaultAiHarness()).resolves.toBe("pi")
    await expect(state.models.resolveRuntimeForSelection(savedModel.id, "medium")).resolves.toMatchObject({ model: savedModel.id })
    await expect(state.complete()).rejects.toMatchObject({ code: "CONFLICT" })
    expect(state.testConnection).toHaveBeenCalledTimes(2)
    expect(state.auditLog.create).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ action: "initial_setup_completed", actorId, result: "success" }),
    })
    expect(JSON.stringify(state.auditLog.create.mock.calls)).not.toContain(savedChannel.api_key)
  })

  it("does not probe or change an upgraded installation or a stale revision", async () => {
    for (const initial of [
      { system_initialized: true, default_ai_harness: "pi" },
      { ...pendingSetup, initial_setup_required: null },
      { ...pendingSetup, default_ai_harness: "codex" },
    ]) {
      const state = setupFixture(initial)
      await expect(state.complete()).rejects.toMatchObject({ code: "CONFLICT" })
      expect(state.testConnection).not.toHaveBeenCalled()
      expect(state.systemSetting.update).not.toHaveBeenCalled()
    }
    const stale = setupFixture()
    await stale.configure()
    await stale.configure(1)
    await expect(stale.complete()).rejects.toMatchObject({ code: "CONFLICT" })
    expect(stale.testConnection).not.toHaveBeenCalled()
  })

  it.each(["agent", "model", "runner"])("keeps the setup pending if the %s changes during the connection test", async (field) => {
    const state = setupFixture()
    await state.configure()
    state.testConnection.mockImplementationOnce(async () => {
      if (field === "agent") await state.system.selectAiHarness(actorId, "codex", {})
      if (field === "model") await state.configure(1)
      if (field === "runner") state.health.mockRejectedValue(new Error("offline"))
      return { status: "success", model_id: savedModel.id }
    })
    await expect(state.complete()).rejects.toMatchObject({ code: field === "runner" ? "RUNNER_UNAVAILABLE" : "CONFLICT" })
    await expect(state.service().bootstrap()).resolves.toMatchObject({ initial_setup_required: true })
    expect(state.systemSetting.update).not.toHaveBeenCalled()
  })

  it("allows only the deployment's saved model when model management is locked", async () => {
    const state = setupFixture(pendingSetup, true)
    await expect(state.complete()).rejects.toMatchObject({ code: "MODEL_MANAGEMENT_DISABLED" })
    await state.configure()
    await expect(state.models.testConnection({
      ...savedChannel, kind: "chat", model_id: savedModel.id,
    })).rejects.toMatchObject({ code: "MODEL_MANAGEMENT_DISABLED" })
    await expect(state.complete()).resolves.toEqual({ completed: true })
    expect(state.testConnection).toHaveBeenCalledTimes(1)
  })

  it("rejects a default chat model with no effort supported by the selected Agent before probing", async () => {
    const state = setupFixture()
    await state.models.update(actorId, {
      expected_revision: 0,
      providers: [{ ...savedChannel, models: [{
        ...savedModel, supported_reasoning_efforts: ["ultra"], default_reasoning_effort: "ultra",
      }] }],
      default_model: savedModel.id,
    }, {})
    await expect(state.complete()).rejects.toMatchObject({ code: "MODEL_SELECTION_INVALID" })
    expect(state.testConnection).not.toHaveBeenCalled()
    expect(state.systemSetting.update).not.toHaveBeenCalled()
  })

  it("serializes concurrent completions and records the transition once", async () => {
    const state = setupFixture()
    await state.configure()
    state.auditLog.create.mockClear()
    const results = await Promise.allSettled([state.complete(), state.complete()])
    expect(results).toContainEqual({ status: "fulfilled", value: { completed: true } })
    expect(results).toContainEqual({ status: "rejected", reason: expect.objectContaining({ code: "CONFLICT" }) })
    expect(state.systemSetting.update).toHaveBeenCalledTimes(1)
    expect(state.auditLog.create).toHaveBeenCalledTimes(1)
  })
})

describe("default AI harness settings", () => {
  it.each([
    [{ system_initialized: true }, null],
    [{ system_initialized: true, default_ai_harness: "codex" }, "codex"],
    [{ system_initialized: true, default_ai_harness: "dsh" }, "dsh"],
    [{ system_initialized: true, default_ai_harness: "claude" }, "claude"],
    [{ system_initialized: true, default_ai_harness: "ai-sdk" }, null],
    [pendingSetup, null],
    [{ system_initialized: true, default_ai_harness_selection_required: true }, null],
    [{ system_initialized: false }, null],
  ] as const)("prepares only a previously installed default on startup for %o", async (initial, expected) => {
    const { service, health, runnerHealth, prepareAgentPackage } = fixture(initial)
    health.mockResolvedValue({ ...runnerHealth, available_ai_harnesses: [], downloadable_ai_harnesses: ["codex", "pi", "dsh", "claude"] })
    await service().prepareInstalledAgent()
    if (expected) expect(prepareAgentPackage).toHaveBeenCalledWith({ harness: expected, start: true })
    else expect(prepareAgentPackage).not.toHaveBeenCalled()
  })

  it("lists downloadable Agents separately and refuses to select an unverified package", async () => {
    const { service, runnerHealth, health, systemSetting } = fixture()
    health.mockResolvedValue({ ...runnerHealth, available_ai_harnesses: [], downloadable_ai_harnesses: ["codex", "pi", "dsh", "claude"] })
    await expect(service().getAiHarnessSettings()).resolves.toMatchObject({
      available: [], downloadable: ["codex", "pi", "dsh", "claude"],
    })
    await expect(service().selectAiHarness(actorId, "claude", {})).rejects.toMatchObject({ code: "AI_HARNESS_UNSUPPORTED" })
    await expect(service().selectAiHarness(actorId, "dsh", {})).rejects.toMatchObject({ code: "AI_HARNESS_UNSUPPORTED" })
    expect(systemSetting.upsert).not.toHaveBeenCalled()
  })

  it("selects the bundled AI SDK without requesting a package download", async () => {
    const { service, runnerHealth, health, available } = fixture()
    available.push("ai-sdk")
    health.mockResolvedValueOnce({ ...runnerHealth, available_ai_harnesses: available })
    await expect(service().selectAiHarness(actorId, "ai-sdk", {})).resolves.toMatchObject({
      selected: "ai-sdk",
      effective: "ai-sdk",
      available,
    })
    expect(health).toHaveBeenCalledWith({ includeResourceUsage: false, aiHarness: "ai-sdk" })
  })

  it("requires an explicit first selection on both fresh and previously initialized installations", async () => {
    const fresh = fixture({ system_initialized: true, default_ai_harness_selection_required: true })
    await expect(fresh.service().bootstrap()).resolves.toMatchObject({
      initialized: true, ai_harness: "codex", default_ai_harness_selection_required: true,
    })
    await expect(fresh.service().resolveDefaultAiHarness()).rejects.toMatchObject({ code: "AI_HARNESS_SELECTION_REQUIRED" })
    await expect(fresh.service().getAiHarnessSettings()).resolves.toEqual({
      selected: null, effective: "codex", available: ["codex", "pi"], selection_required: true,
    })
    expect(fresh.health).toHaveBeenCalledWith({ includeResourceUsage: false, includeAiHarnesses: true })

    const upgraded = fixture({ system_initialized: true, organization_display_name: "Example" })
    for (const harness of ["codex", "pi", "dsh", "claude", "ai-sdk"] as const) {
      const service = upgraded.service(testConfig({ NODE_ENV: "production", LINKSENSE_INSTALLED_AI_HARNESS: harness }))
      await expect(service.resolveDefaultAiHarness()).rejects.toMatchObject({ code: "AI_HARNESS_SELECTION_REQUIRED" })
      await expect(service.bootstrap()).resolves.toMatchObject({
        initialized: true, default_ai_harness_selection_required: true, initial_setup_required: false,
      })
    }
    await upgraded.service().prepareInstalledAgent()
    expect(upgraded.health).not.toHaveBeenCalled()
    await upgraded.service().selectAiHarness(actorId, "pi", {})
    await expect(upgraded.service().resolveDefaultAiHarness()).resolves.toBe("pi")
  })

  it.each([
    [{}, false],
    [{ system_initialized: true }, true],
    [{ system_initialized: true, default_ai_harness: null, initial_setup_required: null }, true],
    [{ system_initialized: true, initial_setup_required: true }, true],
    [{ system_initialized: true, default_ai_harness_selection_required: true }, true],
    [{ system_initialized: true, initial_setup_required: false, default_ai_harness: "pi" }, false],
    [{ system_initialized: true, default_ai_harness: "codex" }, false],
  ] as const)("identifies a missing Agent selection during bootstrap without contacting the Runner (%j)", async (settings, selectionRequired) => {
    const state = fixture(settings)
    await expect(state.service().bootstrap()).resolves.toMatchObject({ default_ai_harness_selection_required: selectionRequired })
    expect(state.health).not.toHaveBeenCalled()
    expect(state.systemSetting.upsert).not.toHaveBeenCalled()
  })

  it("clears the required Agent selection when an admin explicitly chooses Codex", async () => {
    const state = fixture({ system_initialized: true })
    const service = state.service()
    await expect(service.bootstrap()).resolves.toMatchObject({ default_ai_harness_selection_required: true })
    await service.selectAiHarness(actorId, "codex", {})
    await expect(service.bootstrap()).resolves.toMatchObject({ ai_harness: "codex", default_ai_harness_selection_required: false })
  })

  it("keeps the saved Claude selection when a previous runtime is active and refuses unverified packages", async () => {
    const state = fixture({ system_initialized: true, default_ai_harness: "pi" })
    const service = state.service()
    await expect(service.selectAiHarness(actorId, "claude", {})).rejects.toMatchObject({ code: "AI_HARNESS_UNSUPPORTED" })
    expect(state.systemSetting.upsert).not.toHaveBeenCalled()
    state.health.mockResolvedValueOnce({ ...state.runnerHealth, available_ai_harnesses: ["pi", "claude", "ai-sdk"] })
    await expect(service.selectAiHarness(actorId, "claude", {})).resolves.toMatchObject({ selected: "claude", effective: "claude" })
    expect(sanitizeAuditMetadata("default_ai_harness_selected", { harness: "claude", extra: "other" })).toEqual({ harness: "claude" })
    const restarted = state.service()
    await expect(restarted.bootstrap()).resolves.toMatchObject({ ai_harness: "claude", default_ai_harness_selection_required: false })
    await expect(restarted.getAiHarnessSettings()).resolves.toMatchObject({ selected: "claude", effective: "claude", available: state.available })
    await expect(restarted.resolveDefaultAiHarness()).resolves.toBe("claude")
  })

  it("keeps the saved Claude selection when a previous runtime is active and refuses unverified packages", async () => {
    const state = fixture({ system_initialized: true, default_ai_harness: "pi" })
    const service = state.service()
    await expect(service.selectAiHarness(actorId, "claude", {})).rejects.toMatchObject({ code: "AI_HARNESS_UNSUPPORTED" })
    expect(state.systemSetting.upsert).not.toHaveBeenCalled()
    state.health.mockResolvedValueOnce({ ...state.runnerHealth, available_ai_harnesses: ["pi", "claude"] })
    await expect(service.selectAiHarness(actorId, "claude", {})).resolves.toMatchObject({ selected: "claude", effective: "claude" })
    expect(sanitizeAuditMetadata("default_ai_harness_selected", { harness: "claude", extra: "other" })).toEqual({ harness: "claude" })
    const restarted = state.service()
    await expect(restarted.bootstrap()).resolves.toMatchObject({ ai_harness: "claude" })
    await expect(restarted.getAiHarnessSettings()).resolves.toMatchObject({ selected: "claude", effective: "claude", available: state.available })
    await expect(restarted.resolveDefaultAiHarness()).resolves.toBe("claude")
  })

  it("serializes concurrent changes and lets the administrator switch again", async () => {
    const initial = { system_initialized: true, organization_display_name: "Example", default_ai_harness: "dsh" }
    const { service, auditLog, systemSetting, acquireLock, health, runnerHealth, available } = fixture(initial)
    const config = testConfig({ NODE_ENV: "production" })
    const firstInstance = service(config)
    const choices = await Promise.allSettled([
      firstInstance.selectAiHarness(actorId, "pi", { userAgent: "test-browser" }),
      service(config).selectAiHarness(actorId, "codex", {}),
    ])
    // Both requests are valid changes; the advisory lock decides their order.
    expect(choices[0]).toMatchObject({ status: "fulfilled", value: { selected: "pi", effective: "pi" } })
    expect(choices[1]).toMatchObject({ status: "fulfilled", value: { selected: "codex", effective: "codex" } })
    expect(acquireLock).toHaveBeenCalledTimes(2)
    expect(systemSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: { settingsJson: expect.objectContaining({ default_ai_harness_selection_required: false }), updatedBy: actorId },
    }))
    expect(auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId, action: "default_ai_harness_selected", metadataJson: { harness: "pi" }, userAgent: "test-browser",
      }),
    })
    expect(sanitizeAuditMetadata("default_ai_harness_selected", { harness: "pi", extra: "unrelated" })).toEqual({ harness: "pi" })
    expect(systemSetting.upsert).toHaveBeenLastCalledWith(expect.objectContaining({
      update: expect.objectContaining({ settingsJson: expect.objectContaining({ default_ai_harness: "codex" }) }),
    }))

    health.mockRejectedValue(new Error("offline test runner"))
    const restarted = service(config)
    await expect(restarted.resolveDefaultAiHarness()).resolves.toBe("codex")
    await expect(restarted.bootstrap()).resolves.toMatchObject({ ai_harness: "codex" })
    // A change needs a reachable Runner; re-reading the saved choice does not.
    await expect(restarted.selectAiHarness(actorId, "pi", {})).rejects.toMatchObject({ code: "RUNNER_UNAVAILABLE" })
    health.mockResolvedValue({ ...runnerHealth, available_ai_harnesses: available })
    await expect(restarted.selectAiHarness(actorId, "pi", {})).resolves.toEqual({
      selected: "pi", effective: "pi", available: ["codex", "pi"], selection_required: false,
    })
    expect(systemSetting.upsert).toHaveBeenCalledTimes(3)
    expect(auditLog.create).toHaveBeenCalledTimes(3)
  })

  it("ignores legacy environment values without replacing the stored selection", async () => {
    const { service, systemSetting, auditLog, available } = fixture({ default_ai_harness: "dsh" })
    const overridden = service(testConfig({ NODE_ENV: "development", LINKSENSE_AI_HARNESS: "codex" }))
    await expect(overridden.resolveDefaultAiHarness()).resolves.toBe("dsh")
    await expect(overridden.bootstrap()).resolves.toMatchObject({ ai_harness: "dsh" })
    await expect(overridden.getAiHarnessSettings()).resolves.toEqual({
      selected: "dsh", effective: "dsh", available, selection_required: false,
    })
    await expect(overridden.selectAiHarness(actorId, "pi", {})).resolves.toMatchObject({ selected: "pi", effective: "pi" })
    expect(systemSetting.upsert).toHaveBeenCalledTimes(1)
    expect(auditLog.create).toHaveBeenCalledTimes(1)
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
    const { system, health, systemSetting, models, configure, testConnection } = setupFixture({
      system_initialized: true, initial_setup_required: true, default_ai_harness_selection_required: true,
    })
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
      const agentRuntime = vi.fn().mockResolvedValue({ phase: "idle" })
      const write = vi.fn()
      const prepareAgentPackage = vi.fn().mockResolvedValue({ status: "preparing" })
      const services = { system, modelProviderSettings: models, runner: { agentRuntime, prepareAgentPackage }, audit: { write } }
      await app.register(adminSystemRoutes, { prefix: "/api/v1/admin", services: services as unknown as AppServices })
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
      const prepare = { method: "POST" as const, url: settingsUrl + "/prepare", payload: { harness: "pi", start: true } }
      expect((await app.inject(prepare)).statusCode).toBe(401)
      expect((await app.inject({ ...prepare, headers: auth(member) })).statusCode).toBe(403)
      expect((await app.inject({ ...prepare, headers, payload: { ...prepare.payload, url: "custom" } })).statusCode).toBe(400)
      expect(prepareAgentPackage).not.toHaveBeenCalled()
      expect((await app.inject({ ...prepare, headers })).json().data).toEqual({ status: "preparing" })
      expect(prepareAgentPackage).toHaveBeenCalledExactlyOnceWith(prepare.payload)
      const runtime = { url: "/api/v1/admin/agent-runtime", headers }
      for (const method of ["GET", "POST"] as const) {
        expect((await app.inject({ method, url: runtime.url })).statusCode).toBe(401)
        expect((await app.inject({ ...runtime, method, headers: auth(member) })).statusCode).toBe(403)
      }
      for (const payload of [
        { action: "install", version: "latest" },
        { action: "rollback", version: "1.1.0", image: "untrusted" },
        { action: "preferences", auto_check: false, auto_install: true },
      ]) {
        expect((await app.inject({ ...runtime, method: "POST", payload })).statusCode).toBe(400)
      }
      expect(agentRuntime).not.toHaveBeenCalled()
      expect((await app.inject({ ...runtime, method: "GET" })).statusCode).toBe(200)
      const command = { action: "install", version: "1.1.0" }
      const accepted = await app.inject({ ...runtime, method: "POST", payload: command })
      expect(accepted.statusCode).toBe(200)
      expect(accepted.headers["cache-control"]).toBe("private, no-store")
      expect(agentRuntime).toHaveBeenLastCalledWith(command)
      expect(write).toHaveBeenCalledWith(expect.objectContaining({
        actorId, action: "agent_runtime_action_requested", metadata: command,
      }))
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
      await configure()
      const finish = { method: "POST" as const, url: "/api/v1/admin/initial-setup/complete", payload: completion }
      expect((await app.inject(finish)).statusCode).toBe(401)
      expect((await app.inject({ ...finish, headers: auth(member) })).statusCode).toBe(403)
      for (const payload of [
        { ...completion, api_key: "injected" }, { ...completion, harness: "invalid" },
        { ...completion, expected_revision: -1 }, { harness: "pi" },
      ]) {
        expect((await app.inject({ ...finish, headers, payload })).statusCode).toBe(400)
      }
      expect(testConnection).not.toHaveBeenCalled()
      const complete = await app.inject({ ...finish, headers })
      expect(complete.statusCode).toBe(200)
      expect(complete.headers["cache-control"]).toBe("private, no-store")
      expect(complete.json().data).toEqual({ completed: true })
      expect(complete.body).not.toContain(savedChannel.api_key)
      expect(testConnection).toHaveBeenCalledTimes(1)
    } finally {
      await app.close()
    }
  })

  it.each([
    [{ system_initialized: true, initial_setup_required: false }, false],
    [{ system_initialized: true, initial_setup_required: true, default_ai_harness_selection_required: true }, true],
    [{ system_initialized: true, default_ai_harness: null }, false],
  ])("enables the durable Codex harness during startup initialization when no Agent is saved (%j)", async (initial, initialSetupRequired) => {
    const state = fixture(initial)
    await state.service().prepare()

    expect(state.systemSetting.update).toHaveBeenCalledTimes(1)
    expect(state.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: null,
        action: "default_ai_harness_selected",
        targetType: "system_settings",
        result: "success",
        metadataJson: { harness: "codex" },
      }),
    })
    await expect(state.service().bootstrap()).resolves.toMatchObject({
      ai_harness: "codex",
      default_ai_harness_selection_required: false,
      initial_setup_required: initialSetupRequired,
    })
    await expect(state.service().getAiHarnessSettings()).resolves.toMatchObject({
      selected: "codex",
      effective: "codex",
      selection_required: false,
    })
    if (initialSetupRequired) {
      // Harness selection is resolved; only the remaining model setup gate blocks admission.
      await expect(state.service().resolveDefaultAiHarness()).rejects.toMatchObject({ code: "MODEL_PROVIDER_NOT_CONFIGURED" })
    } else {
      await expect(state.service().resolveDefaultAiHarness()).resolves.toBe("codex")
    }

    // Re-running system initialization is idempotent and does not duplicate writes or audit entries.
    await state.service().prepare()
    expect(state.systemSetting.update).toHaveBeenCalledTimes(1)
    expect(state.auditLog.create).toHaveBeenCalledTimes(1)
  })

  it("preserves an existing administrator Agent choice during startup initialization", async () => {
    const state = fixture({ system_initialized: true, default_ai_harness: "pi", initial_setup_required: false })
    await state.service().prepare()
    expect(state.systemSetting.update).not.toHaveBeenCalled()
    expect(state.auditLog.create).not.toHaveBeenCalled()
    await expect(state.service().resolveDefaultAiHarness()).resolves.toBe("pi")
  })

  it("does not preselect an Agent before system initialization completes", async () => {
    const state = fixture({ system_initialized: false })
    await state.service().prepare()
    expect(state.systemSetting.update).not.toHaveBeenCalled()
    expect(state.auditLog.create).not.toHaveBeenCalled()
  })

  it("does not overwrite a concurrent administrator choice committed after the startup fast-path read", async () => {
    const state = fixture({ system_initialized: true, initial_setup_required: false })
    // Call 1: maintenance cleanup read; Call 2: fast-path read (no choice yet);
    // Call 3: transaction read after acquiring the settings lock (admin choice committed).
    state.systemSetting.findUnique
      .mockResolvedValueOnce({ settingsJson: { system_initialized: true, initial_setup_required: false } })
      .mockResolvedValueOnce({ settingsJson: { system_initialized: true, initial_setup_required: false } })
      .mockResolvedValueOnce({ settingsJson: { system_initialized: true, initial_setup_required: false, default_ai_harness: "pi" } })
    await state.service().prepare()
    expect(state.systemSetting.update).not.toHaveBeenCalled()
    expect(state.auditLog.create).not.toHaveBeenCalled()
  })
})
