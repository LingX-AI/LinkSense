import { useInfiniteQuery } from "@tanstack/react-query"
import { DownloadIcon, FolderOpenIcon, MonitorIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { openDesktopExternal } from "@/adapters/desktop/desktop-adapter"
import { isLoginSessionCurrent, type LoginSessionBoundary } from "@/api/session"
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from "@/components/feedback/page-state"
import { notify } from "@/components/feedback/notification"
import { Button } from "@/components/ui/button"

import { localCodex, localCodexThreadId } from "./local-codex-bridge"
import { LocalTask } from "./local-task"
import { desktopLocalPath } from "./paths"
import type { LocalCodexWorkbench } from "./use-local-codex"
import { WorkbenchHistoryLink, WorkbenchLoadMore } from "./workbench-parts"

const codexInstallGuide = "https://learn.chatgpt.com/docs/codex/cli"

export function LocalHistory({
  codex,
  filter,
}: {
  codex: LocalCodexWorkbench
  filter: string
}) {
  const { t } = useTranslation()
  const { runtimeId, inRuntime } = codex
  const threads = useInfiniteQuery({
    queryKey: [...codex.activeKey, "list"],
    initialPageParam: "",
    queryFn: ({ pageParam }) => inRuntime(() => localCodex.threads(pageParam)),
    getNextPageParam: (page, _pages, _lastPageParam, cursors) =>
      page.nextCursor && !cursors.includes(page.nextCursor)
        ? page.nextCursor
        : undefined,
    enabled: runtimeId !== undefined,
    retry: false,
    networkMode: "always",
  })
  const listed = new Map<
    string,
    NonNullable<typeof threads.data>["pages"][number]["threads"][number]
  >()
  for (const page of threads.data?.pages ?? []) {
    for (const thread of page.threads) {
      if (!listed.has(thread.id)) listed.set(thread.id, thread)
    }
  }
  const untitled = t("conversation.untitled")
  const visibleThreads = [...listed.values()].filter((thread) =>
    (thread.title || untitled).toLowerCase().includes(filter)
  )

  return (
    <>
      <h2 className="px-2 pt-2 pb-0.5 text-[11px] font-medium text-muted-foreground">
        {t("desktopWorkbench.localHistory")}
      </h2>
      {runtimeId && threads.isPending && <LoadingState />}
      {runtimeId && threads.isError && !threads.isFetchNextPageError && (
        <ErrorState
          message={t("desktopWorkbench.localLoadFailed")}
          onRetry={() => void threads.refetch()}
        />
      )}
      {threads.isSuccess &&
        visibleThreads.length === 0 &&
        (filter || !threads.hasNextPage) && (
          <p role="status" className="px-2 text-sm text-muted-foreground">
            {t(
              filter
                ? "desktopWorkbench.noFilterMatches"
                : "desktopWorkbench.noLocalTasks"
            )}
          </p>
        )}
      <ul className="grid gap-0.5">
        {visibleThreads.map((thread) => (
          <WorkbenchHistoryLink
            key={thread.id}
            to={`${desktopLocalPath}/${thread.id}`}
            icon={<MonitorIcon aria-hidden="true" />}
            title={thread.title || untitled}
          />
        ))}
      </ul>
      {threads.hasNextPage && (
        <WorkbenchLoadMore
          pending={threads.isFetching}
          failed={threads.isFetchNextPageError}
          onClick={() => void threads.fetchNextPage({ cancelRefetch: false })}
        />
      )}
    </>
  )
}

export function LocalWorkbench({
  codex,
  login,
  readOnly,
  threadId,
}: {
  codex: LocalCodexWorkbench
  login: LoginSessionBoundary
  readOnly: boolean
  threadId: string | undefined
}) {
  const { t } = useTranslation()
  const { status, runtimeId } = codex
  const install = async () => {
    if (!isLoginSessionCurrent(login)) return
    try {
      await openDesktopExternal(codexInstallGuide)
    } catch {
      if (isLoginSessionCurrent(login))
        notify.error(t("desktopWorkbench.openFailed"))
    }
  }

  return (
    <>
      {status.isPending ? (
        <LoadingState fill />
      ) : runtimeId ? (
        threadId && !localCodexThreadId.safeParse(threadId).success ? (
          <div className="p-4">
            <ErrorState message={t("desktopWorkbench.localLoadFailed")} />
          </div>
        ) : readOnly && !threadId ? (
          <div className="grid flex-1 place-items-center overflow-auto p-4">
            <EmptyState
              title={t("desktopWorkbench.localHistory")}
              description={t("desktopWorkbench.offlineChooseChat")}
              icon={<MonitorIcon />}
            />
          </div>
        ) : (
          <LocalTask
            key={`${runtimeId}:${threadId ?? "new"}`}
            threadId={threadId}
            codex={codex}
            login={login}
            readOnly={readOnly}
          />
        )
      ) : (
        <div
          data-slot="desktop-workbench-codex-setup"
          data-state={status.data?.state ?? "unavailable"}
          className="grid min-h-0 flex-1 place-items-center overflow-auto bg-(--app-workbench-canvas) p-6"
        >
          <section className="grid w-full max-w-[38rem] justify-items-center gap-4 rounded-3xl border border-(--app-workbench-divider) bg-(--app-composer) px-6 py-8 text-center shadow-[var(--app-workbench-composer-shadow)] sm:px-10 sm:py-10">
            <span className="grid size-12 place-items-center rounded-2xl bg-(--app-workbench-selected) text-link-foreground">
              <MonitorIcon className="size-6" aria-hidden="true" />
            </span>
            <div className="grid gap-2">
              <h1 className="text-2xl leading-tight font-semibold tracking-[-0.02em] text-balance">
                {t(
                  `desktopWorkbench.codexTitle.${status.data?.state === "missing" || status.data?.state === "outdated" ? status.data.state : "unavailable"}`
                )}
              </h1>
              <p className="max-w-[31rem] text-sm leading-relaxed text-pretty text-muted-foreground">
                {status.data?.state === "outdated"
                  ? t("desktopWorkbench.codexOutdatedDescription", {
                      current: status.data.version,
                      minimum: status.data.minimumVersion,
                    })
                  : t(
                      status.data?.state === "missing"
                        ? "desktopWorkbench.codexMissingDescription"
                        : "desktopWorkbench.codexUnavailableDescription"
                    )}
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              {(status.data?.state === "missing" ||
                status.data?.state === "outdated") && (
                <Button onClick={() => void install()}>
                  <DownloadIcon data-icon="inline-start" />
                  {t(
                    status.data.state === "missing"
                      ? "desktopWorkbench.installCodex"
                      : "desktopWorkbench.updateCodex"
                  )}
                </Button>
              )}
              {!readOnly && (
                <Button
                  variant="outline"
                  disabled={codex.checking || status.isFetching}
                  onClick={() => void codex.reviseStatus(true)}
                >
                  <FolderOpenIcon data-icon="inline-start" />
                  {t("desktopWorkbench.chooseCodex")}
                </Button>
              )}
              <Button
                variant="ghost"
                disabled={codex.checking || status.isFetching}
                onClick={() => void codex.reviseStatus(false)}
              >
                {t("desktopWorkbench.recheckCodex")}
              </Button>
              {codex.checking && (
                <p
                  role="status"
                  className="basis-full text-xs text-muted-foreground"
                >
                  {t("common.loading")}
                </p>
              )}
            </div>
          </section>
        </div>
      )}
    </>
  )
}
