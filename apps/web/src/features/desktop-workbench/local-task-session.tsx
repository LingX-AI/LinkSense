import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react"

import { isLoginSessionCurrent, type LoginSessionBoundary } from "@/api/session"
import { useAuth } from "@/app/auth-state"
import type { ComposerSendShortcut } from "@/lib/composer-send-shortcut"
import { localCodex, type LocalArtifactEditorState } from "./local-codex-bridge"

import {
  TaskSessionContext,
  useWorkbenchLogin,
  type LocalArtifactRecovery,
  type TaskApprovalPolicies,
  type TaskDrafts,
  type TaskSubmissions,
} from "./workbench-session"

const sendShortcutKey = "linksense.desktop.sendShortcut"

function readSendShortcut(): ComposerSendShortcut | null {
  try {
    const stored = localStorage.getItem(sendShortcutKey)
    if (stored === "enter" || stored === "modifier-enter") return stored
  } catch {
    // The shortcut can still be changed for this launch.
  }
  return null
}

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
  const [cloudDraftStorage] = useState(() => {
    const drafts = new Map<string, string>()
    return {
      getItem: (key: string) => drafts.get(key) ?? null,
      setItem: (key: string, value: string) => {
        drafts.set(key, value)
      },
      removeItem: (key: string) => {
        drafts.delete(key)
      },
    }
  })
  const [submissions, setSubmissions] = useState<TaskSubmissions>({})
  const [approvalPolicies, setApprovalPolicies] =
    useState<TaskApprovalPolicies>({})
  const [sendShortcut, setSendShortcut] = useState(readSendShortcut)
  const [submitting, setSubmitting] = useState(false)
  const [artifactEditorState, setArtifactEditorState] =
    useState<LocalArtifactEditorState>("clean")
  const [artifactRecovery] = useState(() => {
    // An App Server restart remounts the task, but never the signed-in session.
    let draft: LocalArtifactRecovery | undefined
    let previewOpen = false
    return {
      get: () => draft,
      set: (next: LocalArtifactRecovery | undefined) => {
        draft = next
      },
      hasPreview: () => previewOpen,
      setPreviewOpen: (open: boolean) => {
        previewOpen = open
      },
    }
  })
  const submissionLock = useRef(false)

  const discardArtifactEdit = useCallback(() => {
    artifactRecovery.set(undefined)
    setArtifactEditorState("clean")
    // An attached editor releases its native guard after it stops accepting
    // input. Without a preview, only the recovered in-memory draft was open.
    if (!artifactRecovery.hasPreview())
      void localCodex.setArtifactEditorState("clean", login).catch(() => undefined)
  }, [artifactRecovery, login])

  useLayoutEffect(
    () => () => {
      if (artifactRecovery.get())
        void localCodex.setArtifactEditorState("clean").catch(() => undefined)
    },
    [artifactRecovery]
  )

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
        cloudDraftStorage,
        submissions,
        setSubmissions,
        approvalPolicies,
        setApprovalPolicies,
        sendShortcut,
        setSendShortcut: (shortcut) => {
          setSendShortcut(shortcut)
          try {
            if (shortcut === null) localStorage.removeItem(sendShortcutKey)
            else localStorage.setItem(sendShortcutKey, shortcut)
          } catch {
            // Keep the setting in memory when storage is unavailable.
          }
        },
        artifactEditorState,
        setArtifactEditorState,
        discardArtifactEdit,
        artifactRecovery,
        submitting,
        submit,
      }}
    >
      {children}
    </TaskSessionContext.Provider>
  )
}
