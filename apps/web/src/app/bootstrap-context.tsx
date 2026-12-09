import { useEffect, useState, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"

import { supportsDesktopWorkbench } from "@/adapters/desktop/desktop-adapter"
import {
  apiRequest,
  ApiError,
  DESKTOP_SERVER_PROFILE_INVALID,
  isRetryableApiError,
} from "@/api/client"
import { bootstrapSchema } from "@/api/contracts"
import { BootstrapContext, bootstrapQueryKey } from "@/app/bootstrap-state"
import { applyProductMetadata } from "@/app/product-branding"

function canRecoverDesktopBootstrap(error: unknown) {
  return (
    isRetryableApiError(error) ||
    (error instanceof ApiError &&
      (error.errorCode === "API_RESPONSE_INVALID" ||
        error.errorCode === DESKTOP_SERVER_PROFILE_INVALID))
  )
}

export function BootstrapProvider({ children }: { children: ReactNode }) {
  const desktopWorkbench = supportsDesktopWorkbench()
  const [lastRecoveryError, setLastRecoveryError] = useState<Error | null>(null)
  const query = useQuery({
    queryKey: bootstrapQueryKey,
    queryFn: ({ signal }) =>
      apiRequest("/system/bootstrap", {
        schema: bootstrapSchema,
        signal,
        cache: "no-store",
      }),
    networkMode: desktopWorkbench ? "always" : undefined,
    staleTime: 60_000,
    // A cold offline workbench retries from its button, window focus, or a
    // reconnect event. Background polling would repeatedly hide local history.
    refetchInterval: ({ state }) =>
      desktopWorkbench && !state.data && canRecoverDesktopBootstrap(state.error)
        ? false
        : 30_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    retry: (count, error) =>
      count < 1 &&
      !(
        error instanceof ApiError &&
        [
          "CLIENT_UPDATE_REQUIRED",
          "DESKTOP_UPDATE_REQUIRED",
          DESKTOP_SERVER_PROFILE_INVALID,
        ].includes(error.errorCode)
      ),
  })
  const systemName = query.data?.system_name
  // Keep the first failure page and its focus during a follow-up fetch.
  // TanStack Query clears the error when refetching a query without data.
  if (desktopWorkbench && !query.data && query.error) {
    const recoveryError = canRecoverDesktopBootstrap(query.error)
      ? query.error
      : null
    if (recoveryError !== lastRecoveryError) setLastRecoveryError(recoveryError)
  } else if (query.data && lastRecoveryError) {
    setLastRecoveryError(null)
  }
  const isRetrying = desktopWorkbench && query.isLoading && lastRecoveryError !== null

  useEffect(() => {
    if (systemName) applyProductMetadata(document, systemName)
  }, [systemName])

  return (
    <BootstrapContext.Provider
      value={{
        bootstrap: query.data,
        isLoading: query.isLoading && !isRetrying,
        isRetrying,
        error: isRetrying ? lastRecoveryError : query.error,
        refetch: () => {
          void query.refetch({ cancelRefetch: !desktopWorkbench })
        },
      }}
    >
      {children}
    </BootstrapContext.Provider>
  )
}
