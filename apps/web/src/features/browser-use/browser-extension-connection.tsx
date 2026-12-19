import { useEffect } from "react"
import { useQuery } from "@tanstack/react-query"
import { browserUsePairingSchema } from "@linksense/shared"
import { apiRequest } from "@/api/client"
import { useAuth } from "@/app/auth-state"
import { browserExtensionRequest } from "./bridge"
import { browserExtensionConnectionKey } from "./extension-state"
import { browserUseBrowser } from "./browser-support"

export function BrowserExtensionConnection() {
  const { status, user } = useAuth()
  const ownerId = status === "authenticated" ? user?.id : undefined
  const supportedBrowser = browserUseBrowser() !== null
  const { refetch } = useQuery({
    queryKey: browserExtensionConnectionKey(ownerId),
    enabled: Boolean(ownerId) && supportedBrowser,
    retry: false,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => {
      if (!ownerId) return null
      const options = { owner_id: ownerId, automatic: true }
      const detected = await browserExtensionRequest(
        "detect",
        undefined,
        { ...options, signal }
      )
      if (
        !detected.detected ||
        !["automatic", "confirmation"].includes(detected.pairing_mode ?? "")
      )
        return detected
      const pairing = await apiRequest("/browser-use/pairing", {
        method: "POST",
        body: {},
        schema: browserUsePairingSchema,
        signal,
      })
      if (signal.aborted) return null
      await browserExtensionRequest("pair", pairing, { ...options, signal })
      return browserExtensionRequest("detect", undefined, {
        owner_id: ownerId,
        signal,
      })
    },
  })
  useEffect(() => {
    if (!ownerId || !supportedBrowser) return
    const controller = new AbortController()
    const resume = () => {
      void browserExtensionRequest("detect", undefined, {
        owner_id: ownerId,
        resume: true,
        signal: controller.signal,
      })
    }
    const requested = (event: MessageEvent<unknown>) => {
      if (
        event.source !== window ||
        event.origin !== location.origin ||
        !event.data ||
        typeof event.data !== "object"
      )
        return
      if (
        "source" in event.data &&
        event.data.source === "linksense-extension" &&
        "type" in event.data &&
        event.data.type === "reconnect"
      )
        void refetch()
    }
    window.addEventListener("online", resume)
    window.addEventListener("focus", resume)
    window.addEventListener("message", requested)
    return () => {
      controller.abort()
      window.removeEventListener("online", resume)
      window.removeEventListener("focus", resume)
      window.removeEventListener("message", requested)
    }
  }, [ownerId, supportedBrowser, refetch])
  return null
}
