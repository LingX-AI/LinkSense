// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest"

import {
  externalLoginDestination,
  rememberExternalLoginReturn,
} from "@/app/external-login-destination"
import { browserExtensionSettingsPath } from "@/features/browser-use/settings-path"

describe("external sign-in destinations", () => {
  afterEach(() => {
    sessionStorage.clear()
    vi.useRealTimers()
  })

  it.each([browserExtensionSettingsPath])(
    "returns to the public setup entry %s after external sign-in",
    (from) => {
      rememberExternalLoginReturn({ from })
      expect(externalLoginDestination()).toBe(from)
      expect(externalLoginDestination()).toBe("/conversations/new")
    }
  )

  it("discards account-specific, external, and expired destinations", () => {
    rememberExternalLoginReturn({
      from: browserExtensionSettingsPath,
      fromUserId: "previous-account",
    })
    expect(externalLoginDestination()).toBe("/conversations/new")

    rememberExternalLoginReturn({ from: "//other.example.test/browser-extension" })
    expect(externalLoginDestination()).toBe("/conversations/new")

    vi.useFakeTimers()
    rememberExternalLoginReturn({ from: browserExtensionSettingsPath })
    vi.advanceTimersByTime(15 * 60_000)
    expect(externalLoginDestination()).toBe("/conversations/new")
  })
})
