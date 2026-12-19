import { desktopLoginAuthorizeInputSchema } from "@linksense/shared"
import { z } from "zod"

import { browserExtensionSettingsPath } from "@/features/browser-use/settings-path"
import {
  desktopAuthorizePath,
  readDesktopLoginRequest,
} from "@/features/desktop-login/request"

const setupReturnKeys = {
  [browserExtensionSettingsPath]: "linksense.browser-use-login-return",
}
const setupReturnLifetimeMs = 15 * 60_000
const desktopReturnKey = "linksense.desktop-login-return"
const desktopReturnSchema = z.strictObject({
  request: desktopLoginAuthorizeInputSchema,
  expiresAt: z.number().int().positive(),
})

export function rememberExternalLoginReturn(state: unknown): void {
  try {
    const destination =
      typeof state === "object" &&
      state !== null &&
      "from" in state &&
      (!("fromUserId" in state) || state.fromUserId === undefined)
        ? state.from
        : undefined
    const request = readDesktopLoginRequest(destination)
    sessionStorage.removeItem(desktopReturnKey)
    if (request) {
      sessionStorage.setItem(
        desktopReturnKey,
        JSON.stringify({ request, expiresAt: Date.now() + 5 * 60_000 })
      )
    }
    for (const [path, key] of Object.entries(setupReturnKeys)) {
      if (destination === path) {
        sessionStorage.setItem(key, String(Date.now() + setupReturnLifetimeMs))
      } else {
        sessionStorage.removeItem(key)
      }
    }
  } catch {
    return
  }
}

export function externalLoginDestination(): string {
  let destination = "/conversations/new"
  try {
    for (const [path, key] of Object.entries(setupReturnKeys)) {
      const expiresAt = Number(sessionStorage.getItem(key))
      sessionStorage.removeItem(key)
      if (Number.isFinite(expiresAt) && expiresAt > Date.now())
        destination = path
    }
    const desktop = sessionStorage.getItem(desktopReturnKey)
    sessionStorage.removeItem(desktopReturnKey)
    if (desktop) {
      const saved = desktopReturnSchema.safeParse(JSON.parse(desktop))
      if (saved.success && saved.data.expiresAt > Date.now()) {
        return (
          desktopAuthorizePath + "?" + new URLSearchParams(saved.data.request)
        )
      }
    }
  } catch {
    return "/conversations/new"
  }
  return destination
}
