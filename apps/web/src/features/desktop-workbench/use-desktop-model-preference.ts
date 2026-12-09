import { useQuery } from "@tanstack/react-query"

import { apiRequest } from "@/api/client"
import { modelPreferenceSchema } from "@/api/contracts"
import type { LoginSessionBoundary } from "@/api/session"

import { forWorkbenchLogin } from "./workbench-session"

export function useDesktopModelPreference(
  ownerId: string | undefined,
  login: LoginSessionBoundary,
  enabled = true
) {
  return useQuery({
    queryKey: desktopModelPreferenceKey(ownerId, login),
    enabled: enabled && Boolean(ownerId),
    queryFn: ({ signal }) =>
      forWorkbenchLogin(login, () =>
        apiRequest("/me/model-preference", {
          schema: modelPreferenceSchema,
          signal,
          loginSessionBoundary: login,
        })
      ),
    networkMode: "always",
    retry: false,
  })
}

export function desktopModelPreferenceKey(
  ownerId: string | undefined,
  login: LoginSessionBoundary
) {
  return [
    "me",
    "model-preference",
    "desktop-workbench",
    ownerId,
    login,
  ] as const
}
