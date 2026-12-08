import { useEffect, type ReactNode } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import dayjs from "dayjs"
import { matchPath, useLocation } from "react-router-dom"

import { canChangeDesktopServer } from "@/adapters/desktop/desktop-adapter"
import { LoadingState } from "@/components/feedback/page-state"

import { localCodex } from "./local-codex-bridge"
import { desktopLocalPath } from "./paths"
import { SignedInWorkbench } from "./workbench"
import { forWorkbenchLogin, useWorkbenchLogin } from "./workbench-session"

// The native grant does not authenticate any App routes or cloud requests.
export default function DesktopOfflineFallback({
  fallback,
  onRetry,
}: {
  fallback: ReactNode
  onRetry: () => void
}) {
  const login = useWorkbenchLogin()
  const cache = useQueryClient()
  const { pathname } = useLocation()
  const grant = useQuery({
    queryKey: ["desktop-workbench", login, "offline-grant"],
    queryFn: ({ signal }) =>
      forWorkbenchLogin(login, async () => {
        const result = await localCodex.restoreLocalHistory()
        signal.throwIfAborted()
        return result
      }),
    networkMode: "always",
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  })
  const ownerId = grant.data?.ownerId
  const expiresAt = grant.data?.expiresAt
  useEffect(() => {
    if (!expiresAt || !ownerId) return
    const delay = dayjs(expiresAt).diff(dayjs())
    const timer = window.setTimeout(
      () => {
        cache.setQueryData(["desktop-workbench", login, "offline-grant"], null)
        cache.removeQueries({
          queryKey: ["desktop-workbench", login, ownerId, "local-offline"],
        })
      },
      Math.max(0, Math.min(delay, 2_147_483_647))
    )
    return () => window.clearTimeout(timer)
  }, [cache, expiresAt, login, ownerId])

  // The OS credential prompt can outlast the offline probe's network timeout.
  // Keep the connection recovery actions available while the prompt is open.
  if (grant.isPending && !canChangeDesktopServer()) return <LoadingState fullScreen />
  if (!ownerId || !expiresAt || !dayjs(expiresAt).isAfter(dayjs())) {
    return fallback
  }
  const selection = matchPath(`${desktopLocalPath}/:selection`, pathname)
    ?.params.selection
  return (
    <SignedInWorkbench
      key={`${ownerId}:${login}:offline`}
      ownerId={ownerId}
      login={login}
      selection={selection}
      offlineRetry={onRetry}
    />
  )
}
