import { describe, expect, it, vi } from "vitest"

import type { PrismaClient } from "../src/generated/prisma/client.js"
import { SystemUpdateChecker } from "../src/modules/system/update-checker.js"
import { SystemUpdateSettingsService } from "../src/modules/system/update-settings.js"

function fixture(initial: Record<string, unknown> = {}) {
  let settings = { ...initial }
  const auditLog = { create: vi.fn() }
  const transaction = {
    $executeRaw: vi.fn(),
    systemSetting: {
      findUnique: vi.fn(async () => ({ settingsJson: settings })),
      upsert: vi.fn(async (input: {
        create?: { settingsJson: Record<string, unknown> }
        update?: { settingsJson: Record<string, unknown> }
      }) => {
        settings = input.update?.settingsJson ?? input.create?.settingsJson ?? settings
      }),
    },
    auditLog,
  }
  const prisma = {
    systemSetting: {
      findUnique: vi.fn(async () => ({ settingsJson: settings })),
    },
    $transaction: vi.fn(async (
      run: (tx: typeof transaction) => Promise<unknown>,
    ) => {
      const snapshot = settings
      try {
        return await run(transaction)
      } catch (error) {
        settings = snapshot
        throw error
      }
    }),
  }
  return {
    service: new SystemUpdateSettingsService(prisma as unknown as PrismaClient),
    settings: () => settings,
    auditLog,
  }
}

describe("SystemUpdateSettingsService", () => {
  it("defaults automatic update checks to enabled and preserves an explicit choice", async () => {
    await expect(fixture().service.read()).resolves.toEqual({ auto_check: true })
    await expect(
      fixture({ system_update_auto_check: false }).service.read(),
    ).resolves.toEqual({ auto_check: false })
  })

  it("persists the switch and records the administrator change", async () => {
    const f = fixture({ system_update_auto_check: true, organization_display_name: "Keep me" })

    await expect(
      f.service.update(
        "00000000-0000-4000-8000-000000000099",
        { auto_check: false },
        { ipAddress: "192.0.2.1", userAgent: "Vitest" },
      ),
    ).resolves.toEqual({ auto_check: false })

    expect(f.settings()).toEqual({
      system_update_auto_check: false,
      organization_display_name: "Keep me",
    })
    expect(f.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "system_update_settings_updated",
        metadataJson: { auto_check: false },
      }),
    })
  })

  it("propagates audit write failures so the transaction rolls back", async () => {
    const f = fixture({ system_update_auto_check: true })
    f.auditLog.create.mockRejectedValueOnce(new Error("audit unavailable"))
    await expect(
      f.service.update(
        "00000000-0000-4000-8000-000000000099",
        { auto_check: false },
        {},
      ),
    ).rejects.toThrow("audit unavailable")
    expect(f.settings()).toEqual({ system_update_auto_check: true })
  })

  it("keeps one random instance ID without changing existing settings", async () => {
    const f = fixture({ organization_display_name: "Example" })

    const first = await f.service.instanceId()
    const second = await f.service.instanceId()

    expect(second).toBe(first)
    expect(first).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    )
    expect(f.settings()).toMatchObject({
      organization_display_name: "Example",
      system_update_instance_id: first,
    })
  })

  it("honors an opt-out committed during the cache lookup without blocking a manual check", async () => {
    const f = fixture({ system_initialized: true, community_statistics: false })
    let finishRead!: (value: null) => void
    const cache = new Promise<null>((resolve) => { finishRead = resolve })
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 503 }))
    const checker = new SystemUpdateChecker("v0.3.16", {
      getSystemUpdateCache: () => cache,
      setSystemUpdateCache: vi.fn(),
    }, {
      enabled: true,
      instanceId: (manual) => f.service.instanceId(manual),
      fetch,
    })
    const pending = checker.getStatus(false, (await f.service.read()).auto_check)
    await f.service.update("00000000-0000-4000-8000-000000000099", { auto_check: false }, {})
    finishRead(null)
    await expect(pending).resolves.toMatchObject({ status: "disabled", auto_check: false })
    expect(fetch).not.toHaveBeenCalled()
    expect(f.settings()).not.toHaveProperty("system_update_instance_id")
    await expect(checker.getStatus(true, false)).resolves.toMatchObject({
      status: "check_failed", auto_check: false,
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
