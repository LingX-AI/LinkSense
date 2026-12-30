import { useRef, useState } from "react"
import { XIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { NavLink, useMatch } from "react-router-dom"

import { useAuth } from "@/app/auth-state"
import { useBootstrap } from "@/app/bootstrap-state"
import { useClientUpdate } from "@/app/use-client-update"
import { SystemNoticeDialogContent } from "@/components/shell/system-notice-dialog-content"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose } from "@/components/ui/dialog"
import { useSystemUpdateStatus } from "@/features/admin/system-update-query"
import { TelemetryInvitation } from "@/features/admin/telemetry"
import { agentIdentity } from "@/lib/agent-identity"
import { cn } from "@/lib/utils"
import { AgentUpgradeArtwork } from "./agent-upgrade-artwork"
import { SystemUpdateArtwork } from "./system-update-artwork"

const UPDATE_NOTICE_STORAGE_PREFIX = "linksense.system-update.dismissed."

export function SystemUpdateNotice() {
  const { t } = useTranslation()
  const { user } = useAuth()
  const { bootstrap } = useBootstrap()
  const clientUpdate = useClientUpdate()
  const query = useSystemUpdateStatus()
  const agentSettings = useMatch("/admin/default-agent")
  const actionLink = useRef<HTMLAnchorElement>(null)
  const [dismissedKey, setDismissedKey] = useState<string | null>(null)
  const version =
    query.data?.status === "update_available"
      ? query.data.latest_release.version
      : null

  // Cached query data still needs authorization. Refresh and maintenance notices
  // take priority so independent modal dialogs cannot compete for focus.
  if (
    user?.role !== "admin" ||
    user.status !== "active" ||
    clientUpdate ||
    bootstrap?.maintenance?.active ||
    (agentSettings && bootstrap?.default_ai_harness_inherited)
  ) {
    return null
  }

  const guideKey = `linksense.default-agent-guide.dismissed.${user.id}`
  // Reserve this visit for one announcement, even if the release check finishes later.
  const inherited =
    bootstrap?.default_ai_harness_inherited &&
    (dismissedKey === guideKey || !isStoredNoticeDismissed(guideKey))
      ? bootstrap.ai_harness
      : null
  const updateKey = `${UPDATE_NOTICE_STORAGE_PREFIX}${user.id}.${version}`
  if (!inherited && (!version || isStoredNoticeDismissed(updateKey))) {
    return bootstrap?.initialized &&
      bootstrap.telemetry_available === true &&
      !bootstrap.initial_setup_required &&
      !query.isPending &&
      !dismissedKey ? (
      <TelemetryInvitation key={user.id} />
    ) : null
  }

  const notice = inherited
    ? {
        key: guideKey,
        title: t("admin.aiHarness.guideTitle"),
        description: t("admin.aiHarness.guideDescription", {
          current: agentIdentity[inherited].name,
        }),
        hero: <AgentUpgradeArtwork current={inherited} />,
        later: t("common.gotIt"),
        action: t("admin.aiHarness.guideAction"),
        to: "/admin/default-agent",
        close: t("common.close"),
      }
    : {
        key: updateKey,
        title: t("systemUpdate.notice.title", { version }),
        description: t("systemUpdate.notice.description"),
        hero: <SystemUpdateArtwork />,
        later: t("systemUpdate.notice.later"),
        action: t("systemUpdate.notice.action"),
        to: "/admin/system-update",
        close: t("systemUpdate.notice.dismiss"),
      }
  const dismissed = dismissedKey === notice.key

  function dismissNotice(): void {
    try {
      window.localStorage.setItem(notice.key, "true")
    } catch {
      // Keep dismissal effective in this mounted shell when storage is unavailable.
    }
    setDismissedKey(notice.key)
  }

  return (
    <Dialog
      open={!dismissed}
      onOpenChange={(open) => {
        if (!open) dismissNotice()
      }}
    >
      <SystemNoticeDialogContent
        title={notice.title}
        description={notice.description}
        hero={notice.hero}
        initialFocus={actionLink}
        footer={
          <>
            <DialogClose
              render={
                <Button
                  variant="ghost"
                  size={inherited ? "xl" : "lg"}
                  className="rounded-full"
                />
              }
            >
              {notice.later}
            </DialogClose>
            <Button
              size={inherited ? "xl" : "lg"}
              className="min-w-32 rounded-full text-center whitespace-normal"
              nativeButton={false}
              role="link"
              onClick={inherited ? dismissNotice : undefined}
              render={<NavLink ref={actionLink} to={notice.to} />}
            >
              {notice.action}
            </Button>
          </>
        }
        closeControl={
          <DialogClose
            render={
              <Button
                variant="ghost"
                size="icon"
                className={cn(
                  "absolute top-4 right-4 rounded-full bg-background/75 text-foreground hover:bg-background hover:text-foreground",
                  inherited && "top-2 right-2 size-11"
                )}
              />
            }
          >
            <XIcon />
            <span className="sr-only">{notice.close}</span>
          </DialogClose>
        }
      />
    </Dialog>
  )
}

function isStoredNoticeDismissed(storageKey: string): boolean {
  try {
    return window.localStorage.getItem(storageKey) === "true"
  } catch {
    return false
  }
}
