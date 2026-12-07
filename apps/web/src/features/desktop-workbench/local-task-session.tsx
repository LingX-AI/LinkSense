import { useRef, useState, type ReactNode } from "react"

import { isLoginSessionCurrent, type LoginSessionBoundary } from "@/api/session"
import { useAuth } from "@/app/auth-state"

import {
  TaskSessionContext,
  useWorkbenchLogin,
  type TaskApprovalPolicies,
  type TaskDrafts,
  type TaskSubmissions,
} from "./workbench-session"

export function DesktopTaskSession({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const login = useWorkbenchLogin()
  return (
    <TaskSession key={`${user?.id ?? ""}:${login}`} login={login}>
      {children}
    </TaskSession>
  )
}

function TaskSession({
  children,
  login,
}: {
  children: ReactNode
  login: LoginSessionBoundary
}) {
  const [drafts, setDrafts] = useState<TaskDrafts>({})
  const [submissions, setSubmissions] = useState<TaskSubmissions>({})
  const [approvalPolicies, setApprovalPolicies] =
    useState<TaskApprovalPolicies>({})
  const [submitting, setSubmitting] = useState(false)
  const submissionLock = useRef(false)

  const submit = async (operation: () => Promise<void>) => {
    if (submissionLock.current || !isLoginSessionCurrent(login)) return
    submissionLock.current = true
    setSubmitting(true)
    try {
      await operation()
    } finally {
      submissionLock.current = false
      setSubmitting(false)
    }
  }

  return (
    <TaskSessionContext.Provider
      value={{
        drafts,
        setDrafts,
        submissions,
        setSubmissions,
        approvalPolicies,
        setApprovalPolicies,
        submitting,
        submit,
      }}
    >
      {children}
    </TaskSessionContext.Provider>
  )
}
