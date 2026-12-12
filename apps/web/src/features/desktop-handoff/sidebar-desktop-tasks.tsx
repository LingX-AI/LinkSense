import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { NavLink } from "react-router-dom"

import { cn } from "@/lib/utils"
import { desktopTaskKeys, listDesktopTasks } from "./desktop-task-api"

export function SidebarDesktopTasks({
  accountId,
  onNavigate,
}: {
  accountId: string
  onNavigate?: () => void
}) {
  const { t } = useTranslation()
  const tasks = useQuery({
    queryKey: desktopTaskKeys.list(accountId),
    queryFn: ({ signal }) => listDesktopTasks(signal),
    staleTime: 30_000,
    retry: false,
  })
  if (tasks.isError || !tasks.data?.items.length) return null

  return (
    <nav aria-label={t("desktopHandoff.title")} className="grid gap-0.5">
      {tasks.data.items.slice(0, 3).map((task) => (
        <NavLink
          key={task.id}
          to={`/desktop-tasks/${task.id}`}
          onClick={onNavigate}
          className={({ isActive }) =>
            cn(
              "sidebar-link h-(--app-sidebar-row-height) justify-between font-normal",
              isActive && "sidebar-link-active"
            )
          }
        >
          <span className="min-w-0 flex-1 truncate text-[length:var(--app-font-13)]">
            {task.title}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {t("desktopHandoff.local")}
          </span>
        </NavLink>
      ))}
    </nav>
  )
}
