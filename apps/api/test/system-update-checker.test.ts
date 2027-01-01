import { describe, expect, it, vi } from "vitest"

import { SystemUpdateChecker } from "../src/modules/system/update-checker.js"

class MemoryUpdateCache {
  value: string | null = null

  async getSystemUpdateCache() {
    return this.value
  }

  async setSystemUpdateCache(value: string) {
    this.value = value
  }
}

const instanceId = "c5a38276-8ade-4ead-bb42-f3262f73dc89"
const release = {
  version: "v0.2.0",
  name: "LinkSense v0.2.0",
  published_at: "2026-09-01T08:00:00.000Z",
  url: "https://github.com/LingX-AI/linksense/releases/tag/v0.2.0",
  release_notes: "Administrator update notifications.",
}

function updateResponse(body: unknown = release) {
  return Response.json(body)
}

function checker(
  fetch: typeof globalThis.fetch,
  cache = new MemoryUpdateCache(),
  overrides: Partial<{
    enabled: boolean
    edition: "core" | "full"
    os: "linux" | "macos" | "unknown"
    arch: "amd64" | "arm64" | "unknown"
    instanceId: (manual: boolean) => Promise<string | null>
    now: () => Date
  }> = {},
) {
  return new SystemUpdateChecker("v0.1.1", cache, {
    enabled: true,
    instanceId: async () => instanceId,
    edition: "core",
    os: "linux",
    arch: "amd64",
    fetch,
    now: () => new Date("2026-09-01T09:00:00.000Z"),
    ...overrides,
  })
}

describe("SystemUpdateChecker", () => {
  it("reports a newer release from the update service", async () => {
    const fetch = vi.fn().mockResolvedValue(updateResponse())
    const status = await checker(fetch).getStatus()

    expect(status).toEqual({
      status: "update_available",
      current_version: "v0.1.1",
      latest_release: release,
      checked_at: "2026-09-01T09:00:00.000Z",
      error_code: null,
      auto_check: true,
    })
    expect(fetch).toHaveBeenCalledWith(
      "https://linksense.org/api/update/check/",
      expect.objectContaining({
        method: "POST",
        redirect: "error",
        credentials: "omit",
      }),
    )
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
      id: instanceId,
      version: "v0.1.1",
      edition: "core",
      os: "linux",
      arch: "amd64",
    })
  })

  it("allows the service to finish its upstream timeout and cache fallback", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout")
    try {
      const fetch = vi.fn().mockResolvedValue(updateResponse())
      await checker(fetch).getStatus()
      expect(timeout).toHaveBeenCalledWith(9_000)
      expect(fetch.mock.calls[0]?.[1].signal).toBe(timeout.mock.results[0]?.value)
    } finally {
      timeout.mockRestore()
    }
  })

  it("reports up to date when the latest release is not newer", async () => {
    const fetch = vi.fn().mockResolvedValue(
      updateResponse({ ...release, version: "v0.1.1" }),
    )
    await expect(checker(fetch).getStatus()).resolves.toMatchObject({
      status: "up_to_date",
      current_version: "v0.1.1",
      latest_release: { version: "v0.1.1" },
      error_code: null,
      auto_check: true,
    })
  })

  it("reuses the shared cache until the automatic check interval expires", async () => {
    const cache = new MemoryUpdateCache()
    const fetch = vi.fn().mockResolvedValue(updateResponse())
    const service = checker(fetch, cache)

    await service.getStatus()
    await service.getStatus()

    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it("forces a fresh check when an administrator requests one", async () => {
    const cache = new MemoryUpdateCache()
    const fetch = vi.fn().mockResolvedValue(updateResponse())
    const service = checker(fetch, cache)

    await service.getStatus()
    await service.getStatus(true)

    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("makes no request when automatic checks are disabled", async () => {
    const fetch = vi.fn()
    const status = await checker(fetch).getStatus(false, false)

    expect(status).toEqual({
      status: "disabled",
      current_version: "v0.1.1",
      latest_release: null,
      checked_at: null,
      error_code: null,
      auto_check: false,
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it("allows an explicit check while automatic checks are disabled", async () => {
    const fetch = vi.fn().mockResolvedValue(updateResponse())
    await expect(checker(fetch).getStatus(true, false)).resolves.toMatchObject({
      status: "update_available",
      auto_check: false,
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it("makes no requests at all when update checks are disabled for non-production environments", async () => {
    const fetch = vi.fn()
    const service = checker(fetch, new MemoryUpdateCache(), { enabled: false })

    await expect(service.getStatus()).resolves.toMatchObject({
      status: "unavailable",
      auto_check: true,
    })
    await expect(service.getStatus(true, false)).resolves.toMatchObject({
      status: "unavailable",
      auto_check: false,
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it("keeps the current auto_check flag when joining an in-flight check", async () => {
    let resolveResponse!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => {
      resolveResponse = resolve
    })
    const fetch = vi.fn().mockReturnValue(pending)
    const service = checker(fetch)

    const first = service.getStatus()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const second = service.getStatus(true, false)
    resolveResponse(updateResponse())

    await expect(first).resolves.toMatchObject({ auto_check: true })
    await expect(second).resolves.toMatchObject({ auto_check: false })
  })

  it("still runs a manual check when the automatic check it joined was cancelled", async () => {
    let cancel!: (id: null) => void
    const pending = new Promise<null>((resolve) => { cancel = resolve })
    const fetch = vi.fn().mockResolvedValue(updateResponse())
    const resolveId = vi.fn(async (manual: boolean) => manual ? instanceId : pending)
    const service = checker(fetch, new MemoryUpdateCache(), { instanceId: resolveId })
    const automatic = service.getStatus()
    await vi.waitFor(() => expect(resolveId).toHaveBeenCalledOnce())
    const manual = service.getStatus(true, false)
    const second = service.getStatus(true, false)
    cancel(null)
    await expect(automatic).resolves.toMatchObject({ status: "disabled", auto_check: false })
    await expect(manual).resolves.toMatchObject({ status: "update_available", auto_check: false })
    await expect(second).resolves.toMatchObject({ status: "update_available", auto_check: false })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it("rejects oversized responses from the update service", async () => {
    const oversized = "x".repeat(1_000_001)
    const response = new Response(oversized, {
      headers: { "content-type": "application/json" },
    })
    await expect(
      checker(vi.fn().mockResolvedValue(response)).getStatus(),
    ).resolves.toMatchObject({
      status: "check_failed",
      error_code: "UPDATE_RESPONSE_INVALID",
    })
  })

  it("returns stable failures without exposing service response content", async () => {
    const unavailable = await checker(
      vi.fn().mockResolvedValue(
        new Response("private diagnostic", { status: 503 }),
      ),
    ).getStatus()
    expect(unavailable).toMatchObject({
      status: "check_failed",
      error_code: "UPDATE_SERVICE_UNAVAILABLE",
    })

    const limited = await checker(
      vi.fn().mockResolvedValue(
        new Response("private diagnostic", { status: 429 }),
      ),
    ).getStatus()
    expect(limited).toMatchObject({
      status: "check_failed",
      error_code: "UPDATE_SERVICE_RATE_LIMITED",
    })
  })

  it("rejects unexpected release information", async () => {
    const fetch = vi.fn().mockResolvedValue(
      updateResponse({ ...release, url: "https://example.test/release" }),
    )
    await expect(checker(fetch).getStatus()).resolves.toMatchObject({
      status: "check_failed",
      error_code: "UPDATE_RESPONSE_INVALID",
    })
  })
})
