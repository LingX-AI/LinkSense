import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { BellIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"

import { apiRequest, ApiError } from "@/api/client"
import { automationCompletionNotificationSchema } from "@/api/contracts"
import type { LoginSessionBoundary } from "@/api/session"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"

import { readDesktopCloudConversation } from "./cloud-conversations"
import { desktopCloudPath } from "./paths"
import { forWorkbenchLogin } from "./workbench-session"

export function WorkbenchNotifications({
  ownerId,
  login,
}: {
  ownerId: string
  login: LoginSessionBoundary
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const notification = useQuery({
    queryKey: [
      "desktop-workbench",
      login,
      ownerId,
      "cloud",
      "automation-notification",
    ],
    queryFn: ({ signal }) =>
      forWorkbenchLogin(login, async () => {
        const feed = await apiRequest("/automations/completion-notifications", {
          schema: automationCompletionNotificationSchema,
          loginSessionBoundary: login,
          signal,
        })
        if (!feed.latest_unread) return null
        try {
          const chat = await readDesktopCloudConversation(
            feed.latest_unread.conversation_id,
            undefined,
            signal,
            login
          )
          return { id: chat.id, title: chat.title, archived: chat.archived }
        } catch (error) {
          if (error instanceof ApiError && [403, 404].includes(error.status))
            return null
          throw error
        }
      }),
    enabled: open,
    staleTime: 0,
    retry: false,
  })
  const label = t("nav.automationNotifications")

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<Button variant="ghost" size="icon-sm" />}
        data-slot="desktop-workbench-notifications"
        aria-label={label}
        title={label}
      >
        <BellIcon aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent align="start" className="gap-2 rounded-xl">
        <PopoverTitle>{label}</PopoverTitle>
        {notification.isPending || notification.isFetching ? (
          <p role="status" className="text-muted-foreground">
            {t("common.loading")}
          </p>
        ) : notification.isError ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="text-muted-foreground">
              {t("desktopWorkbench.notificationsFailed")}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void notification.refetch()}
            >
              {t("common.retry")}
            </Button>
          </div>
        ) : notification.data ? (
          <Link
            to={`${desktopCloudPath}/${notification.data.id}${notification.data.archived ? "?archived=true" : ""}`}
            className="rounded-md p-2 wrap-anywhere text-link-foreground hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setOpen(false)}
          >
            {notification.data.title || t("conversation.untitled")}
          </Link>
        ) : (
          <p className="text-muted-foreground">
            {t("nav.automationNotificationsEmpty")}
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}
