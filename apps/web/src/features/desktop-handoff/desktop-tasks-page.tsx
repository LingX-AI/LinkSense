import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { DESKTOP_HANDOFF_PAGE_SIZE } from "@linksense/shared"
import { ArrowUpRightIcon, MonitorIcon } from "lucide-react"
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { useTranslation } from "react-i18next"
import { Link, useParams } from "react-router-dom"
import { z } from "zod"

import { isRetryableApiError } from "@/api/client"
import { getLoginSessionBoundary, subscribeToLoginSession } from "@/api/session"
import { useAuth } from "@/app/auth-state"
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from "@/components/feedback/page-state"
import { PageLayout } from "@/components/shell/page-layout"
import { PageTopBar } from "@/components/shell/page-top-bar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import {
  desktopTaskKeys,
  listDesktopTasks,
  readDesktopTask,
  watchDesktopTask,
} from "./desktop-task-api"
import { DesktopTaskComposer } from "./desktop-task-composer"

const taskIdSchema = z.uuid()
const fallbackRefreshMs = 15_000

function DeviceLabel({ name, online }: { name: string; online: boolean }) {
  const { t } = useTranslation()
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <Badge variant="outline">{t("desktopHandoff.local")}</Badge>
      <span className="min-w-0 wrap-anywhere">{name}</span>
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 rounded-full",
            online ? "bg-success" : "bg-muted-foreground"
          )}
        />
        {t(online ? "desktopHandoff.online" : "desktopHandoff.offline")}
      </span>
    </span>
  )
}

function DesktopTaskIndex({ accountId }: { accountId: string }) {
  const { t } = useTranslation()
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors.at(-1)
  const tasks = useQuery({
    queryKey: cursor
      ? desktopTaskKeys.page(accountId, cursor)
      : desktopTaskKeys.list(accountId),
    queryFn: ({ signal }) => listDesktopTasks(signal, cursor),
    placeholderData: keepPreviousData,
    refetchInterval: cursor ? false : fallbackRefreshMs,
    retry: (count, error) => count === 0 && isRetryableApiError(error),
  })

  const items = tasks.data?.items ?? []
  const nextCursor =
    items.length === DESKTOP_HANDOFF_PAGE_SIZE ? items.at(-1)?.id : undefined

  return (
    <PageLayout
      title={t("desktopHandoff.title")}
      description={t("desktopHandoff.description")}
    >
      {tasks.isPending ? (
        <LoadingState variant="workspace" />
      ) : tasks.isError ? (
        <ErrorState
          variant="workspace"
          message={t("desktopHandoff.listUnavailable")}
          onRetry={() => void tasks.refetch()}
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<MonitorIcon aria-hidden="true" />}
          title={t("desktopHandoff.empty")}
          description={t("desktopHandoff.emptyDescription")}
        />
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {items.map((task) => (
            <li key={task.id}>
              <Link
                to={`/desktop-tasks/${task.id}`}
                className="flex min-h-16 items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              >
                <span className="grid min-w-0 gap-1.5">
                  <span className="font-medium wrap-anywhere">
                    {task.title}
                  </span>
                  <DeviceLabel name={task.device_name} online={task.online} />
                </span>
                <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                  <span>{t(`desktopHandoff.status.${task.status}`)}</span>
                  <ArrowUpRightIcon aria-hidden="true" className="size-3.5" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {(cursor || nextCursor) && (
        <div className="mt-4 flex gap-2">
          <Button
            variant="outline"
            disabled={!cursor || tasks.isPlaceholderData}
            onClick={() => setCursors((all) => all.slice(0, -1))}
          >
            {t("desktopHandoff.newer")}
          </Button>
          <Button
            variant="outline"
            disabled={!nextCursor || tasks.isPlaceholderData}
            onClick={() => {
              if (nextCursor) setCursors((all) => [...all, nextCursor])
            }}
          >
            {t("desktopHandoff.older")}
          </Button>
        </div>
      )}
    </PageLayout>
  )
}

function DesktopTaskDetails({
  accountId,
  taskId,
  loginSessionBoundary,
}: {
  accountId: string
  taskId: string
  loginSessionBoundary: number
}) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const detailKey = useMemo(
    () => desktopTaskKeys.detail(accountId, taskId),
    [accountId, taskId]
  )
  const detail = useQuery({
    queryKey: detailKey,
    queryFn: ({ signal }) => readDesktopTask(taskId, signal),
    refetchInterval: (query) =>
      !query.state.error || isRetryableApiError(query.state.error)
        ? fallbackRefreshMs
        : false,
    retry: (count, error) => count === 0 && isRetryableApiError(error),
  })
  const task = detail.data
  const historyRef = useRef<HTMLElement>(null)
  const followsNewestMessage = useRef(true)
  const newestMessage = task?.messages.at(-1)
  useLayoutEffect(() => {
    const history = historyRef.current
    if (history && followsNewestMessage.current) {
      history.scrollTop = history.scrollHeight
    }
  }, [newestMessage])

  const canWatch = Boolean(
    task && (!detail.error || isRetryableApiError(detail.error))
  )

  useEffect(() => {
    if (!canWatch) return

    let timer: number | undefined
    let disposed = false
    function scheduleRefresh() {
      if (disposed || timer !== undefined) return
      timer = window.setTimeout(() => {
        timer = undefined
        if (client.getQueryState(detailKey)?.fetchStatus === "fetching") {
          scheduleRefresh()
          return
        }
        void client.invalidateQueries(
          { queryKey: detailKey, exact: true },
          { cancelRefetch: false }
        )
      }, 250)
    }

    const stopWatching = watchDesktopTask(taskId, scheduleRefresh)
    return () => {
      disposed = true
      window.clearTimeout(timer)
      stopWatching()
    }
  }, [canWatch, client, detailKey, loginSessionBoundary, taskId])

  if (!task || (detail.error && !isRetryableApiError(detail.error))) {
    return (
      <div className="management-scroll">
        <PageTopBar title={t("desktopHandoff.title")} />
        {detail.isPending ? (
          <LoadingState variant="workspace" />
        ) : (
          <ErrorState
            message={t("desktopHandoff.unavailable")}
            variant="workspace"
            onRetry={() => void detail.refetch()}
          />
        )}
      </div>
    )
  }

  const blockedReason = detail.isError
    ? t("desktopHandoff.readUnavailable")
    : !task.online
      ? t("desktopHandoff.readOnly")
      : task.status === "waiting_for_approval"
        ? t("desktopHandoff.approvalOnDevice")
        : task.status === "running"
          ? t("desktopHandoff.inProgress")
          : undefined

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background">
      <PageTopBar title={t("desktopHandoff.title")} />
      <div className="mx-auto flex min-h-0 w-full max-w-3xl min-w-0 flex-1 flex-col px-4 sm:px-6">
        <header className="grid shrink-0 gap-2 border-b border-border py-4">
          <Link
            className="w-fit text-sm text-muted-foreground hover:text-foreground hover:underline"
            to="/desktop-tasks"
          >
            {t("desktopHandoff.title")}
          </Link>
          <h1 className="text-xl font-medium wrap-anywhere">{task.title}</h1>
          <div
            className="flex flex-wrap items-center justify-between gap-2"
            role="status"
          >
            <DeviceLabel
              name={task.device_name}
              online={!detail.isError && task.online}
            />
            <span className="text-xs text-muted-foreground">
              {t(`desktopHandoff.status.${task.status}`)}
            </span>
          </div>
        </header>
        <section
          ref={historyRef}
          aria-label={t("desktopHandoff.history")}
          className="min-h-0 flex-1 space-y-4 overflow-y-auto py-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          tabIndex={0}
          onScroll={(event) => {
            const history = event.currentTarget
            followsNewestMessage.current =
              history.scrollHeight - history.scrollTop - history.clientHeight <
              48
          }}
        >
          {task.history_truncated && (
            <p className="text-center text-xs text-muted-foreground">
              {t("desktopHandoff.partialHistory")}
            </p>
          )}
          {task.messages.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("desktopHandoff.noMessages")}
            </p>
          ) : (
            <ol className="grid gap-4">
              {task.messages.map((message) => (
                <li
                  key={message.id}
                  className={cn(
                    "min-w-0 space-y-1.5 text-sm wrap-anywhere",
                    message.role === "user"
                      ? "ml-auto max-w-[92%] rounded-2xl bg-[var(--app-user-surface)] px-4 py-3"
                      : "px-1 py-2"
                  )}
                >
                  <p className="text-xs font-medium text-muted-foreground">
                    {t(
                      `desktopHandoff.${message.role === "user" ? "you" : "assistant"}`
                    )}
                  </p>
                  <p className="leading-relaxed whitespace-pre-wrap">
                    {message.text}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </section>
        <div className="shrink-0 pb-4">
          <DesktopTaskComposer
            accountId={accountId}
            taskId={taskId}
            loginSessionBoundary={loginSessionBoundary}
            blockedReason={blockedReason}
            allowDraftWhileBlocked={
              !detail.isError && task.online && task.status === "running"
            }
          />
        </div>
      </div>
    </div>
  )
}

export function DesktopTasksPage() {
  const { t } = useTranslation()
  const { user } = useAuth()
  const { taskId } = useParams()
  const loginSessionBoundary = useSyncExternalStore(
    subscribeToLoginSession,
    getLoginSessionBoundary,
    getLoginSessionBoundary
  )
  if (!user) return null
  if (!taskId) return <DesktopTaskIndex accountId={user.id} />
  if (!taskIdSchema.safeParse(taskId).success) {
    return (
      <PageLayout title={t("desktopHandoff.title")}>
        <ErrorState
          message={t("desktopHandoff.unavailable")}
          variant="workspace"
        />
      </PageLayout>
    )
  }
  return (
    <DesktopTaskDetails
      key={`${user.id}:${loginSessionBoundary}:${taskId}`}
      accountId={user.id}
      taskId={taskId}
      loginSessionBoundary={loginSessionBoundary}
    />
  )
}
