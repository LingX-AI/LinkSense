import { useSyncExternalStore } from "react"

import {
  getLoginSessionBoundary,
  isLoginSessionCurrent,
  subscribeToLoginSession,
  type LoginSessionBoundary,
} from "@/api/session"

export function useWorkbenchLogin(): LoginSessionBoundary {
  return useSyncExternalStore(subscribeToLoginSession, getLoginSessionBoundary)
}

export async function forWorkbenchLogin<T>(
  login: LoginSessionBoundary,
  operation: () => Promise<T>
): Promise<T> {
  if (!isLoginSessionCurrent(login)) throw new Error("DESKTOP_LOGIN_CHANGED")
  const result = await operation()
  if (!isLoginSessionCurrent(login)) throw new Error("DESKTOP_LOGIN_CHANGED")
  return result
}
