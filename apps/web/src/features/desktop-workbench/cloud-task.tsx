import { CloudIcon, ExternalLinkIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import {
  getDesktopServerUrl,
  openDesktopExternal,
} from "@/adapters/desktop/desktop-adapter"
import { isLoginSessionCurrent, type LoginSessionBoundary } from "@/api/session"
import { EmptyState } from "@/components/feedback/page-state"
import { notify } from "@/components/feedback/notification"
import { Button } from "@/components/ui/button"
import { ConversationPage } from "@/pages/conversation-pages"

import { DesktopExecutionPicker } from "./execution-picker"
import { desktopCloudPath } from "./paths"
import { useDesktopTaskSession } from "./workbench-session"

export default function CloudTask({
  conversationId,
  available,
  login,
}: {
  conversationId: string | undefined
  available: boolean
  login: LoginSessionBoundary
}) {
  const { t } = useTranslation()
  const { cloudDraftStorage, sendShortcut } = useDesktopTaskSession()
  const openInWeb = (path: string) => (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={async () => {
        if (!isLoginSessionCurrent(login)) return
        try {
          const server = getDesktopServerUrl()
          if (server) await openDesktopExternal(new URL(path, server).href)
        } catch {
          if (isLoginSessionCurrent(login))
            notify.error(t("desktopWorkbench.openFailed"))
        }
      }}
    >
      <ExternalLinkIcon aria-hidden="true" />
      {t("desktopWorkbench.openCloudInWeb")}
    </Button>
  )

  if (!available) {
    return (
      <div className="grid min-h-0 flex-1 place-items-center overflow-auto p-6">
        <EmptyState
          icon={<CloudIcon aria-hidden="true" />}
          title={t("desktopWorkbench.cloudHistory")}
          description={t("desktopWorkbench.cloudUnavailable")}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <DesktopExecutionPicker cloud />
              {openInWeb(
                conversationId ? `/conversations/${conversationId}` : desktopCloudPath
              )}
            </div>
          }
        />
      </div>
    )
  }

  return (
    <ConversationPage
      conversationId={conversationId}
      showConversationActions={false}
      headerActions={conversationId ? openInWeb(`/conversations/${conversationId}`) : undefined}
      desktopCloud={{
        draftStorage: cloudDraftStorage,
        sendShortcut: sendShortcut ?? "enter",
        executionPicker: <DesktopExecutionPicker cloud />,
        openInWeb,
      }}
    />
  )
}
