import { afterEach, describe, expect, it, vi } from "vitest"

import { isDesktopEditor } from "./desktop-editor"

describe("desktop editor route boundary", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    window.sessionStorage.removeItem("linksense.desktopEditor")
  })

  it("recognizes only the supported resource and personal settings pages", () => {
    window.sessionStorage.setItem("linksense.desktopEditor", "1")
    for (const path of [
      "/capabilities",
      "/capabilities/applications/new",
      "/capabilities/applications/app/external-access",
      "/capabilities/applications/app/usage",
      "/capabilities/applications/app/public-knowledge",
      "/capabilities/applications/app/public-knowledge/usage",
      "/capabilities/applications/app/public-knowledge/embed",
      "/applications/open/opening",
      "/applications/app/run/task",
      "/automations",
      "/knowledge-bases",
      "/knowledge-bases/base",
      "/knowledge-bases/base/documents/file/preview",
      "/knowledge-citations/citation",
      "/settings/general",
      "/settings/profile",
      "/settings/quota",
      "/settings/personalization",
      "/settings/security",
      "/settings/mask",
      "/settings/sensitive-data",
      "/settings/credentials",
      "/settings/mcp",
      "/settings/weixin",
      "/settings/feedback",
      "/archived",
    ]) {
      expect(isDesktopEditor(path), path).toBe(true)
    }
    for (const path of [
      "/",
      "/login",
      "/conversations/new",
      "/conversations/task",
      "/desktop-tasks/task",
      "/admin/models",
      "/admin/capabilities",
      "/settings/appearance",
      "/settings/unregistered",
      "/applications/app/run/task/admin",
      "/capabilities/applications/app/unknown",
      "/knowledge-bases/base/documents/file",
      "/automations/unregistered",
    ]) {
      expect(isDesktopEditor(path), path).toBe(false)
    }
  })

  it("requires the exact session marker and falls back to Web when storage is blocked", () => {
    window.sessionStorage.setItem("linksense.desktopEditor", "true")
    expect(isDesktopEditor("/automations")).toBe(false)
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("Blocked", "SecurityError")
    })
    expect(isDesktopEditor("/automations")).toBe(false)
  })
})
