import { useEffect, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"

import { supportsDesktopWorkbench } from "@/adapters/desktop/desktop-adapter"
import { apiRequest, ApiError, isRetryableApiError } from "@/api/client"
import { bootstrapSchema } from "@/api/contracts"
import { BootstrapContext, bootstrapQueryKey } from "@/app/bootstrap-state"
import { applyProductMetadata } from "@/app/product-branding"

export function BootstrapProvider({ children }: { children: ReactNode }) {
  const desktopWorkbench = supportsDesktopWorkbench()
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
      desktopWorkbench && !state.data && isRetryableApiError(state.error)
        ? false
        : 30_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    retry: (count, error) =>
      count < 1 &&
      !(
        error instanceof ApiError &&
        ["CLIENT_UPDATE_REQUIRED", "DESKTOP_UPDATE_REQUIRED"].includes(error.errorCode)
      ),
  })
  const systemName = query.data?.system_name

  useEffect(() => {
    if (systemName) applyProductMetadata(document, systemName)
  }, [systemName])

  return (
    <BootstrapContext.Provider
      value={{
        bootstrap: query.data,
        isLoading: query.isLoading,
        error: query.error,
        refetch: () => {
          void query.refetch()
        },
      }}
    >
      {children}
    </BootstrapContext.Provider>
  )
}
