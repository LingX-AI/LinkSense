import { WrenchIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import type { ConversationActivity } from "@/api/contracts"
import { ConversationActivityItem } from "@/features/conversations/conversation-activity-item"
import { normalizeLanguage } from "@/i18n"
import { formatActivityDuration, formatMessageTime } from "@/i18n/date"
import { cn } from "@/lib/utils"

function toolKind(activity: ConversationActivity) {
  if (activity.tool_activity) return activity.tool_activity
  // Older events retained a broad action but no command, file name or result.
  if (activity.action === "working_in_workspace") return "workspace"
  if (activity.action === "updating_file") return "write"
  return "other"
}

function toolStatus(activity: ConversationActivity, turnRunning: boolean) {
  if (activity.type === "tool_completed")
    return activity.tool_outcome ?? "ended"
  return turnRunning ? "running" : "stopped"
}

export function HarnessToolGroup({
  activities,
  turnRunning,
  open,
  onOpenChange,
}: {
  activities: ConversationActivity[]
  turnRunning: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"
  const rows = activities.map((activity) => {
    const state = toolStatus(activity, turnRunning)
    return {
      activity,
      state,
      kind: toolKind(activity),
      problem: state === "failed" || state === "denied" || state === "stopped",
    }
  })
  const first = rows[0]
  if (!first) return null
  const running = rows.some((row) => row.state === "running")
  const problems = rows.filter((row) => row.problem).length
  const status = problems
    ? t("conversation.harnessTools.issues", { count: problems })
    : running
      ? t("conversation.harnessTools.running")
      : rows.some((row) => row.state === "ended")
        ? t("conversation.harnessTools.ended")
        : t("conversation.harnessTools.completed")
  const label =
    rows.length === 1
      ? t("conversation.harnessTools.single", {
          tool: t(`conversation.harnessTools.${first.kind}`),
          status: t(`conversation.harnessTools.${first.state}`),
        })
      : t("conversation.harnessTools.group", {
          count: rows.length,
          status,
          tools: new Intl.ListFormat(locale, {
            type: "conjunction",
            style: "short",
          }).format(
            [...new Set(rows.map((row) => row.kind))].map((kind) =>
              t(`conversation.harnessTools.${kind}`)
            )
          ),
        })
  return (
    <ConversationActivityItem
      summary={{
        key: first.activity.item_id ?? first.activity.id,
        label,
        running,
        icon: <WrenchIcon className="size-3.5" aria-hidden="true" />,
      }}
      expandable
      open={open}
      onOpenChange={onOpenChange}
    >
      {open && (
        <ol className="flex min-w-0 list-decimal flex-col gap-1.5 pl-5 text-sm text-muted-foreground">
          {rows.map(({ activity, kind, state, problem }) => (
            <li key={activity.item_id ?? activity.id}>
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="min-w-0 break-words">
                  {t(`conversation.harnessTools.${kind}`)}
                </span>
                <span className={cn(problem && "text-destructive")}>
                  {t(`conversation.harnessTools.${state}`)}
                </span>
                {activity.created_at && (
                  <time
                    className="text-xs tabular-nums"
                    dateTime={activity.created_at}
                  >
                    {formatMessageTime(activity.created_at, locale, "second")}
                  </time>
                )}
                {activity.completed_at && (
                  <span className="text-xs tabular-nums">
                    {formatActivityDuration(
                      activity.created_at,
                      activity.completed_at,
                      locale
                    )}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </ConversationActivityItem>
  )
}
