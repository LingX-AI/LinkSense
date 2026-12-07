import { beforeEach, expect, it, vi } from "vitest"

const desktop = vi.hoisted(() => ({
  serverUrl: null as string | null,
}))

vi.mock("@/adapters/desktop/desktop-adapter", () => ({
  getDesktopServerUrl: () => desktop.serverUrl,
  hostFetch: (input: RequestInfo | URL, init?: RequestInit) =>
    fetch(input, init),
}))

import { buildApiUrl } from "./client"

beforeEach(() => {
  desktop.serverUrl = null
})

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
