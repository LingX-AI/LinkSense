import {
  createContext,
  useContext,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from "react"

import {
  getLoginSessionBoundary,
  isLoginSessionCurrent,
  subscribeToLoginSession,
  type LoginSessionBoundary,
} from "@/api/session"

import type { ConversationDraftStorage } from "@/features/conversations/conversation-local-draft"
import type { ComposerSendShortcut } from "@/lib/composer-send-shortcut"

import type {
  LocalArtifactEditorState,
  LocalCodexApprovalPolicy,
  LocalCodexFileChange,
  LocalCodexPendingSubmission,
} from "./local-codex-bridge"

export type TaskDrafts = Record<string, string>
export type TaskSubmissions = Record<string, LocalCodexPendingSubmission>
export type TaskApprovalPolicies = Partial<
  Record<string, LocalCodexApprovalPolicy>
>
export type LocalArtifactEdit = {
  original: string
  draft: string
  revision: string
  lineBreak: "\n" | "\r\n" | "\r"
}
export type LocalArtifactRecovery = {
  threadId: string
  path: string
  change?: LocalCodexFileChange
  edit: LocalArtifactEdit
}

export const TaskSessionContext = createContext<{
  drafts: TaskDrafts
  cloudDraftStorage: ConversationDraftStorage
  setDrafts: Dispatch<SetStateAction<TaskDrafts>>
  submissions: TaskSubmissions
  setSubmissions: Dispatch<SetStateAction<TaskSubmissions>>
  approvalPolicies: TaskApprovalPolicies
  setApprovalPolicies: Dispatch<SetStateAction<TaskApprovalPolicies>>
  sendShortcut: ComposerSendShortcut | null
  setSendShortcut: (shortcut: ComposerSendShortcut | null) => void
  artifactEditorState: LocalArtifactEditorState
  setArtifactEditorState: Dispatch<SetStateAction<LocalArtifactEditorState>>
  discardArtifactEdit: () => void
  artifactRecovery: {
    get: () => LocalArtifactRecovery | undefined
    set: (draft: LocalArtifactRecovery | undefined) => void
    hasPreview: () => boolean
    setPreviewOpen: (open: boolean) => void
  }
  submitting: boolean
  submit: (operation: () => Promise<void>) => Promise<void>
} | null>(null)

export function useDesktopTaskSession() {
  const session = useContext(TaskSessionContext)
  if (!session) throw new Error("DesktopTaskSession is missing")
  return session
}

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
