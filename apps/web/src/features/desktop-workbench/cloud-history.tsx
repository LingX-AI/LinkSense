import { useDeferredValue } from "react"
import { useInfiniteQuery } from "@tanstack/react-query"
import { CloudIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { apiRequest } from "@/api/client"
import { conversationSchema, paginatedSchema } from "@/api/contracts"
import type { LoginSessionBoundary } from "@/api/session"
import { ErrorState, LoadingState } from "@/components/feedback/page-state"
import { desktopCloudConversationListQueryKey } from "@/features/conversations/conversation-order"

import { WorkbenchHistoryLink, WorkbenchLoadMore } from "./workbench-parts"

const cloudTaskPageSchema = paginatedSchema(conversationSchema)

export function CloudHistory({ login, filter }: { login: LoginSessionBoundary; filter: string }) {
  const { t } = useTranslation()
  const search = useDeferredValue(filter.slice(0, 240))
  const tasks = useInfiniteQuery({
    queryKey: [...desktopCloudConversationListQueryKey, login, search],
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    queryFn: ({ pageParam, signal }) =>
      apiRequest("/conversations", {
        schema: cloudTaskPageSchema,
        loginSessionBoundary: login,
        query: { cursor: pageParam, search: search || undefined },
        signal,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page, _pages, _lastPage, cursors) =>
      page.next_cursor && !cursors.includes(page.next_cursor)
        ? page.next_cursor
        : undefined,
    retry: false,
  })
  const history = new Map(
    tasks.data?.pages.flatMap((page) => page.items.map((task) => [task.id, task]))
  )
  return (
    <>
      <h2 className="px-2 pt-2 pb-0.5 text-[11px] font-medium text-muted-foreground">
        {t("desktopWorkbench.cloudHistory")}
      </h2>
      {tasks.isPending && <LoadingState />}
      {tasks.isError && !tasks.isFetchNextPageError && (
        <ErrorState
          message={t("desktopWorkbench.cloudLoadFailed")}
          onRetry={() => void tasks.refetch()}
        />
      )}
      {tasks.isSuccess && history.size === 0 && (
        <p role="status" className="px-2 text-sm text-muted-foreground">
          {t(search ? "desktopWorkbench.noFilterMatches" : "desktopWorkbench.cloudEmpty")}
        </p>
      )}
      <ul className="grid gap-0.5">
        {[...history.values()].map((task) => {
          const status = task.execution_status === "failed" ? "error"
            : task.execution_status === "running" || task.execution_status === "pending" ? "running"
              : undefined
          return (
            <WorkbenchHistoryLink
              key={task.id}
              to={`/conversations/${task.id}`}
              title={task.title || t("conversation.untitled")}
              icon={<CloudIcon aria-hidden="true" />}
              trailing={status && (
                <span className="shrink-0 text-[10px] text-muted-foreground">
                  {t(`desktopWorkbench.historyStatus.${status}`)}
                </span>
              )}
            />
          )
        })}
      </ul>
      {tasks.hasNextPage && (
        <WorkbenchLoadMore
          pending={tasks.isFetching}
          failed={tasks.isFetchNextPageError}
          onClick={() => void tasks.fetchNextPage({ cancelRefetch: false })}
        />
      )}
    </>
  )
}
