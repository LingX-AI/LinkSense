import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { z } from "zod"

const desktop = vi.hoisted(() => ({
  serverUrl: null as string | null,
  fetch: vi.fn(),
  requireUpdate: vi.fn(),
}))

vi.mock("@/adapters/desktop/desktop-adapter", () => ({
  getDesktopServerUrl: () => desktop.serverUrl,
  isDesktopHost: () => desktop.serverUrl !== null,
  hostFetch: desktop.fetch,
  requireDesktopUpdate: desktop.requireUpdate,
}))

import { apiRequest, buildApiUrl } from "./client"
import { beginLoginSession } from "./session"

beforeEach(() => {
  desktop.serverUrl = null
  desktop.fetch.mockReset()
  desktop.requireUpdate.mockReset()
})
afterEach(() => vi.unstubAllEnvs())

it("targets the verified runtime server for Desktop API requests", () => {
  desktop.serverUrl = "https://tenant.linksense.example"

  expect(buildApiUrl("/system/bootstrap")).toBe(
    "https://tenant.linksense.example/api/v1/system/bootstrap"
  )
  expect(buildApiUrl("/me/model-preference", { view: "desktop" })).toBe(
    "https://tenant.linksense.example/api/v1/me/model-preference?view=desktop"
  )
})

it("keeps relative API URLs in the Web application", () => {
  expect(buildApiUrl("/system/bootstrap")).toBe("/api/v1/system/bootstrap")
})

it("accepts matching Desktop protocol even when the Web builds differ", async () => {
  desktop.serverUrl = "https://instance.example.test"
  vi.stubEnv("VITE_LINKSENSE_BUILD_ID", "a".repeat(64))
  desktop.fetch.mockResolvedValue(
    Response.json(
      { success: true, data: "bootstrap" },
      {
        headers: {
          "x-linksense-desktop-protocol": "1",
          "x-linksense-build": "b".repeat(64),
        },
      }
    )
  )

  await expect(
    apiRequest("/system/bootstrap", { schema: z.string() })
  ).resolves.toBe("bootstrap")
  expect(desktop.requireUpdate).not.toHaveBeenCalled()
})

it.each([
  ["missing", {}, 200, { success: true, data: null }],
  [
    "incompatible",
    { "x-linksense-desktop-protocol": "2" },
    409,
    { success: false, error_code: "DESKTOP_UPDATE_REQUIRED" },
  ],
  [
    "repeated",
    { "x-linksense-desktop-protocol": "1, 2" },
    200,
    { success: true, data: null },
  ],
  [
    "legacy Web guard",
    { "x-linksense-build": "b".repeat(64) },
    409,
    { success: false, error_code: "CLIENT_UPDATE_REQUIRED" },
  ],
] as const)(
  "opens the blocking Desktop update notice when the protocol is %s",
  async (_name, headers, status, body) => {
    desktop.serverUrl = "https://instance.example.test"
    desktop.fetch.mockResolvedValue(Response.json(body, { status, headers }))

    await expect(
      apiRequest("/system/bootstrap", { schema: z.unknown() })
    ).rejects.toMatchObject({ errorCode: "DESKTOP_UPDATE_REQUIRED" })
    expect(desktop.requireUpdate).toHaveBeenCalledOnce()
  }
)

it("ignores the protocol mismatch from a replaced login", async () => {
  desktop.serverUrl = "https://instance.example.test"
  desktop.fetch.mockImplementationOnce(async () => {
    beginLoginSession("sign-in")
    return new Response(null, { status: 409 })
  })

  await expect(
    apiRequest("/system/bootstrap", { schema: z.unknown() })
  ).rejects.toMatchObject({ name: "AbortError" })
  expect(desktop.requireUpdate).not.toHaveBeenCalled()
})

it("keeps a gateway outage retryable for the Desktop offline workbench", async () => {
  desktop.serverUrl = "https://instance.example.test"
  desktop.fetch.mockResolvedValue(
    new Response("Gateway unavailable", { status: 503 })
  )

  await expect(
    apiRequest("/system/bootstrap", { schema: z.unknown() })
  ).rejects.toMatchObject({ errorCode: "SERVICE_TEMPORARILY_UNAVAILABLE" })
  expect(desktop.requireUpdate).not.toHaveBeenCalled()
})
