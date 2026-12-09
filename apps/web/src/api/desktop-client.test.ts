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

import {
  apiEventStreamRequest,
  apiRequest,
  buildApiUrl,
  downloadApiFile,
  isRetryableApiError,
} from "./client"
import { bootstrapSchema } from "./contracts"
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

it.each([undefined, true] as const)("reads the optional Desktop cloud capability (%s)", async (capability) => {
  desktop.serverUrl = "https://instance.example.test"
  desktop.fetch.mockResolvedValue(Response.json(
    { success: true, data: { initialized: true, desktop_cloud_tasks: capability } },
    { headers: { "x-linksense-desktop-protocol": "1" } }
  ))

  const result = await apiRequest("/system/bootstrap", { schema: bootstrapSchema })
  expect(result.initialized).toBe(true)
  expect(result.desktop_cloud_tasks).toBe(capability)
  expect(desktop.requireUpdate).not.toHaveBeenCalled()
})

const cloudTask = "/conversations/20000000-0000-4000-8000-000000000001"

it.each([
  ["cloud history", 200, () => apiRequest(cloudTask, { schema: z.unknown() })],
  ["cloud list", 409, () => apiRequest("/conversations", { schema: z.unknown() })],
  ["cloud events", 401, () => apiEventStreamRequest(`${cloudTask}/events`, {
    signal: new AbortController().signal,
  })],
  ["cloud artifact", 200, () => downloadApiFile(`${cloudTask}/files/30000000-0000-4000-8000-000000000001/download`)],
  ["cloud model choice", 503, () => apiRequest("/me/model-preference", { method: "PUT", schema: z.unknown() })],
] as const)("rejects an unnegotiated %s response without blocking the workbench", async (_name, status, request) => {
  desktop.serverUrl = "https://instance.example.test"
  const cancel = vi.fn()
  const response = new Response(new ReadableStream({ cancel }), { status })
  desktop.fetch.mockResolvedValue(response)

  await expect(request()).rejects.toMatchObject({
    status,
    errorCode: status >= 500 ? "SERVICE_TEMPORARILY_UNAVAILABLE" : "API_RESPONSE_INVALID",
  })
  expect(cancel).toHaveBeenCalledOnce()
  expect(desktop.fetch).toHaveBeenCalledOnce()
  expect(desktop.requireUpdate).not.toHaveBeenCalled()
})

it.each(["", "2", "1, 2"])("blocks a cloud response advertising an incompatible protocol (%s)", async (version) => {
  desktop.serverUrl = "https://instance.example.test"
  desktop.fetch.mockResolvedValue(new Response(null, {
    status: 409,
    headers: { "x-linksense-desktop-protocol": version },
  }))

  await expect(apiRequest(cloudTask, { schema: z.unknown() })).rejects.toMatchObject({ errorCode: "DESKTOP_UPDATE_REQUIRED" })
  expect(desktop.requireUpdate).toHaveBeenCalledOnce()
})

it("retains the blocking check for the existing account model lookup", async () => {
  desktop.serverUrl = "https://instance.example.test"
  desktop.fetch.mockResolvedValue(new Response(null, { status: 409 }))

  await expect(apiRequest("/me/model-preference", { schema: z.unknown() })).rejects.toMatchObject({ errorCode: "DESKTOP_UPDATE_REQUIRED" })
  expect(desktop.requireUpdate).toHaveBeenCalledOnce()
})

it("signals a required app update even when the desktop protocol is compatible", async () => {
  desktop.serverUrl = "https://instance.example.test"
  desktop.fetch.mockResolvedValue(Response.json(
    { success: false, error_code: "DESKTOP_UPDATE_REQUIRED" },
    { status: 409, headers: { "x-linksense-desktop-protocol": "1" } }
  ))

  await expect(
    apiRequest("/system/bootstrap", { schema: bootstrapSchema })
  ).rejects.toMatchObject({ errorCode: "DESKTOP_UPDATE_REQUIRED" })
  expect(desktop.requireUpdate).toHaveBeenCalledOnce()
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

it.each([
  [200, "text/html"],
  [404, "application/json"],
] as const)("rejects an unrelated bootstrap response (%i, %s) without requiring an app update", async (status, contentType) => {
  desktop.serverUrl = "https://instance.example.test"
  desktop.fetch.mockResolvedValue(
    new Response(null, { status, headers: { "Content-Type": contentType } })
  )

  await expect(
    apiRequest("/system/bootstrap", { schema: z.unknown() })
  ).rejects.toMatchObject({ status, errorCode: "API_RESPONSE_INVALID" })
  expect(desktop.requireUpdate).not.toHaveBeenCalled()
})

it.each([
  ["native fetch", "plugin:fetch.Fetch", true, ""],
  ["another native method", "Desktop.other", true, ""],
  ["the browser", "plugin:fetch.Fetch", false, ""],
  ["an unrelated native error", "plugin:fetch.Fetch", true, " (other error)"],
] as const)(
  "preserves only the allowlisted refresh failure from %s",
  async (_name, method, desktopHost, suffix) => {
    const server = "https://instance.example.test"
    desktop.serverUrl = desktopHost ? server : null
    const cause = Object.assign(
      new Error(
        `Post "${desktopHost ? server : ""}/api/v1/auth/refresh": DESKTOP_CREDENTIAL_STORE_UNAVAILABLE${suffix}`
      ),
      { name: "CallError", method }
    )
    desktop.fetch.mockRejectedValue(
      new TypeError(`fetch failed: ${cause.message}`, { cause })
    )

    const preserved = desktopHost && method === "plugin:fetch.Fetch" && !suffix
    const expectedCode = preserved
      ? "DESKTOP_CREDENTIAL_STORE_UNAVAILABLE"
      : "NETWORK_UNAVAILABLE"
    const error: unknown = await apiRequest("/auth/refresh", {
      method: "POST",
      schema: z.unknown(),
    }).catch((error: unknown) => error)

    expect(error).toMatchObject({ errorCode: expectedCode, message: expectedCode })
    expect(isRetryableApiError(error)).toBe(!preserved)
  }
)
