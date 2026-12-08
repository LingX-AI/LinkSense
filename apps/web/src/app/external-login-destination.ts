import { browserExtensionSettingsPath } from "@/features/browser-use/settings-path"
import { desktopRemotePath } from "@/features/desktop-remote/paths"

const setupReturnKeys = {
  [browserExtensionSettingsPath]: "linksense.browser-use-login-return",
  [desktopRemotePath]: "linksense.desktop-remote-login-return",
}
const setupReturnLifetimeMs = 15 * 60_000

export function rememberExternalLoginReturn(state: unknown): void {
  try {
    const destination =
      typeof state === "object" &&
      state !== null &&
      "from" in state &&
      (!("fromUserId" in state) || state.fromUserId === undefined)
        ? state.from
        : undefined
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
      if (Number.isFinite(expiresAt) && expiresAt > Date.now()) destination = path
    }
  } catch {
    return "/conversations/new"
  }
  return destination
}
