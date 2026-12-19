import {
  desktopLoginAuthorizeInputSchema,
  type DesktopLoginAuthorizeInput,
} from "@linksense/shared"

export const desktopAuthorizePath = "/desktop/authorize"

export function readDesktopLoginRequest(
  destination: unknown
): DesktopLoginAuthorizeInput | null {
  if (
    typeof destination !== "string" ||
    !destination.startsWith(desktopAuthorizePath + "?") ||
    destination.length > 2_000 ||
    destination.includes("#")
  )
    return null
  const params = new URLSearchParams(
    destination.slice(desktopAuthorizePath.length)
  )
  const input = Object.fromEntries(params)
  if (params.size !== Object.keys(input).length) return null
  return desktopLoginAuthorizeInputSchema.safeParse(input).data ?? null
}
