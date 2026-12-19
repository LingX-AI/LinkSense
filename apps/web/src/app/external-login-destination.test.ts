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

    rememberExternalLoginReturn({
      from: "//other.example.test/browser-extension",
    })
    expect(externalLoginDestination()).toBe("/conversations/new")

    vi.useFakeTimers()
    rememberExternalLoginReturn({ from: browserExtensionSettingsPath })
    vi.advanceTimersByTime(15 * 60_000)
    expect(externalLoginDestination()).toBe("/conversations/new")
  })

  it("returns only a validated, tab-scoped desktop authorization once, within five minutes", () => {
    vi.useFakeTimers()
    const from =
      "/desktop/authorize?" +
      new URLSearchParams({
        redirect_uri: "linksense-desktop://auth/callback",
        state: "s".repeat(43),
        code_challenge: "c".repeat(43),
        code_challenge_method: "S256",
      })
    rememberExternalLoginReturn({ from })
    expect(externalLoginDestination()).toBe(from)
    expect(externalLoginDestination()).toBe("/conversations/new")
    rememberExternalLoginReturn({ from })
    vi.advanceTimersByTime(5 * 60_000)
    expect(externalLoginDestination()).toBe("/conversations/new")
    for (const candidate of [
      { from, fromUserId: "old" },
      { from: from + "&state=x" },
      { from: from + "&extra=x" },
      { from: from + "#fragment" },
      { from: from.replace("S256", "plain") },
      { from: "https://other.example.test" + from },
      { from: from.replace("linksense-desktop", "https") },
    ]) {
      rememberExternalLoginReturn(candidate)
      expect(externalLoginDestination()).toBe("/conversations/new")
    }
  })
})
