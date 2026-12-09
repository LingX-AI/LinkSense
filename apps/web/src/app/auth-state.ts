import { createContext, useContext } from "react"

import type {
  DESKTOP_CREDENTIAL_STORE_UNAVAILABLE,
  DESKTOP_SERVER_PROFILE_INVALID,
} from "@/api/client"
import type { AccessSession, User } from "@/api/contracts"

export type AuthContextValue = {
  status: "loading" | "authenticated" | "anonymous" | "error"
  user: User | null
  acceptSession: (session: AccessSession) => Promise<void>
  refreshUser: (options?: { signal?: AbortSignal }) => Promise<void>
  // Optional only for state-only context fixtures; AuthProvider always supplies
  // the bounded retry routine used by the restore-error screen.
  retryRestore?: () => void
  desktopRestoreErrorCode?:
    | typeof DESKTOP_CREDENTIAL_STORE_UNAVAILABLE
    | typeof DESKTOP_SERVER_PROFILE_INVALID
    | "DESKTOP_UPDATE_REQUIRED"
  canRestoreLocalHistory?: boolean
  desktopOfflineSuppressed?: boolean
  signOut: () => Promise<void>
}

export const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuth() {
  const value = useContext(AuthContext)
  if (!value) throw new Error("AuthProvider is missing")
  return value
}
