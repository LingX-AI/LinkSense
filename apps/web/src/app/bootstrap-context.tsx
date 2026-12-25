import { useEffect, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"

import { ApiError, apiRequest } from "@/api/client"
import { bootstrapSchema } from "@/api/contracts"
import { BootstrapContext, bootstrapQueryKey } from "@/app/bootstrap-state"
import { applyProductMetadata } from "@/app/product-branding"

export function BootstrapProvider({ children }: { children: ReactNode }) {
  const query = useQuery({
    queryKey: bootstrapQueryKey,
    queryFn: ({ signal }) =>
      apiRequest("/system/bootstrap", {
        schema: bootstrapSchema,
        signal,
        cache: "no-store",
      }),
    staleTime: 60_000,
    refetchInterval: 30_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    retry: (count, error) =>
      count < 1 &&
      !(
        error instanceof ApiError &&
        error.errorCode === "CLIENT_UPDATE_REQUIRED"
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
          void query.refetch({ cancelRefetch: true })
        },
      }}
    >
      {children}
    </BootstrapContext.Provider>
  )
}
