import { useState, type FormEvent, type ReactNode } from "react"
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query"
import {
  CircleAlertIcon,
  DownloadIcon,
  EllipsisIcon,
  FolderOpenIcon,
  MonitorIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { useNavigate } from "react-router-dom"

import { openDesktopExternal } from "@/adapters/desktop/desktop-adapter"
import { isLoginSessionCurrent, type LoginSessionBoundary } from "@/api/session"
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from "@/components/feedback/page-state"
import { notify } from "@/components/feedback/notification"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"

import {
  localCodex,
  localCodexThreadId,
  type LocalCodexPendingSubmission,
  type LocalCodexThread,
} from "./local-codex-bridge"
import { LocalTask } from "./local-task"
import { desktopLocalPath } from "./paths"
import type { LocalCodexWorkbench } from "./use-local-codex"
import { WorkbenchHistoryLink, WorkbenchLoadMore } from "./workbench-parts"
import { useDesktopTaskSession } from "./workbench-session"

const codexInstallGuide = "https://learn.chatgpt.com/docs/codex/cli"

export function LocalHistory({
  codex,
  filter,
  selectedThreadId,
}: {
  codex: LocalCodexWorkbench
  filter: string
  selectedThreadId?: string
}) {
  const { t } = useTranslation()
  const cache = useQueryClient()
  const navigate = useNavigate()
  const { runtimeId, inRuntime } = codex
  const { artifactEditorState } = useDesktopTaskSession()
  const hasUnsavedArtifact = artifactEditorState !== "clean"
  const [renaming, setRenaming] = useState<LocalCodexThread>()
  const [deleting, setDeleting] = useState<LocalCodexThread>()
  const [renameValue, setRenameValue] = useState("")
  const [pending, setPending] = useState<"rename" | "delete">()
  const [mutationFailed, setMutationFailed] = useState(false)
  const threads = useInfiniteQuery({
    queryKey: [...codex.activeKey, "list", filter],
    initialPageParam: "",
    queryFn: ({ pageParam }) =>
      inRuntime(() => localCodex.threads(pageParam, filter)),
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
  const liveThreads = new Set(
    codex.live
      .filter((entry) => entry.turn.status === "inProgress")
      .map((entry) => entry.threadId)
  )
  const visibleThreads = [...listed.values()]
  const refreshThreadLists = () =>
    cache.invalidateQueries({ queryKey: [...codex.activeKey, "list"] })
  const renameThread = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const thread = renaming
    const name = renameValue.trim()
    if (!thread || !name || pending) return
    setPending("rename")
    setMutationFailed(false)
    try {
      await inRuntime(() => localCodex.rename(thread.id, name))
      await Promise.all([
        refreshThreadLists(),
        cache.invalidateQueries({
          queryKey: [...codex.activeKey, "thread", thread.id],
          exact: true,
        }),
      ])
      setRenaming(undefined)
    } catch {
      setMutationFailed(true)
    } finally {
      setPending(undefined)
    }
  }
  const deleteThread = async () => {
    const thread = deleting
    if (!thread || pending || (hasUnsavedArtifact && selectedThreadId === thread.id)) return
    setPending("delete")
    setMutationFailed(false)
    try {
      await inRuntime(() => localCodex.delete(thread.id))
      cache.removeQueries({
        queryKey: [...codex.activeKey, "thread", thread.id],
      })
      await refreshThreadLists()
      setDeleting(undefined)
      if (selectedThreadId === thread.id) await navigate(desktopLocalPath)
    } catch {
      setMutationFailed(true)
    } finally {
      setPending(undefined)
    }
  }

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
        {visibleThreads.map((thread) => {
          const status =
            liveThreads.has(thread.id) || thread.status === "active"
              ? "running"
              : thread.status === "systemError"
                ? "error"
                : undefined
          return (
            <WorkbenchHistoryLink
              key={thread.id}
              to={`${desktopLocalPath}/${thread.id}`}
              icon={<MonitorIcon aria-hidden="true" />}
              title={thread.title || untitled}
              trailing={
                status && (
                  <span
                    className={
                      status === "error"
                        ? "ms-auto inline-flex shrink-0 items-center gap-1 text-[10px] text-destructive-text"
                        : "ms-auto inline-flex shrink-0 items-center gap-1 text-[10px] text-link-foreground"
                    }
                  >
                    {status === "error" ? (
                      <CircleAlertIcon className="size-3" aria-hidden="true" />
                    ) : (
                      <span
                        className="size-1.5 rounded-full bg-current"
                        aria-hidden="true"
                      />
                    )}
                    {t(`desktopWorkbench.historyStatus.${status}`)}
                  </span>
                )
              }
              actions={
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("desktopWorkbench.taskActions", {
                          title: thread.title || untitled,
                        })}
                      />
                    }
                  >
                    <EllipsisIcon aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      onClick={() => {
                        setMutationFailed(false)
                        setRenameValue(thread.title)
                        setRenaming(thread)
                      }}
                    >
                      <PencilIcon aria-hidden="true" />
                      {t("desktopWorkbench.renameTask")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      disabled={
                        status === "running" ||
                        (hasUnsavedArtifact && selectedThreadId === thread.id)
                      }
                      onClick={() => {
                        setMutationFailed(false)
                        setDeleting(thread)
                      }}
                    >
                      <Trash2Icon aria-hidden="true" />
                      {t("desktopWorkbench.deleteTask")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              }
            />
          )
        })}
      </ul>
      {threads.hasNextPage && (
        <WorkbenchLoadMore
          pending={threads.isFetching}
          failed={threads.isFetchNextPageError}
          onClick={() => void threads.fetchNextPage({ cancelRefetch: false })}
        />
      )}
      <Dialog
        open={renaming !== undefined}
        onOpenChange={(open) => {
          if (!open && !pending) setRenaming(undefined)
        }}
      >
        <DialogContent
          aria-describedby="desktop-local-rename-description"
          closeLabel={t("common.close")}
        >
          <DialogHeader>
            <DialogTitle>{t("desktopWorkbench.renameTask")}</DialogTitle>
            <DialogDescription id="desktop-local-rename-description">
              {t("desktopWorkbench.renameTaskDescription")}
            </DialogDescription>
          </DialogHeader>
          <form className="grid gap-4" onSubmit={renameThread}>
            <Label className="grid gap-2 text-sm font-medium">
              {t("desktopWorkbench.taskName")}
              <Input
                autoFocus
                maxLength={512}
                value={renameValue}
                disabled={pending === "rename"}
                onChange={(event) => setRenameValue(event.currentTarget.value)}
              />
            </Label>
            {mutationFailed && (
              <p role="alert" className="text-sm text-destructive-text">
                {t("desktopWorkbench.taskActionFailed")}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pending === "rename"}
                onClick={() => setRenaming(undefined)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="submit"
                disabled={!renameValue.trim() || pending === "rename"}
              >
                {pending === "rename" && <Spinner data-icon="inline-start" />}
                {t("common.save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={deleting !== undefined}
        onOpenChange={(open) => {
          if (!open && !pending) setDeleting(undefined)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("desktopWorkbench.deleteTask")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("desktopWorkbench.deleteTaskDescription", {
                title: deleting?.title || untitled,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {mutationFailed && (
            <p role="alert" className="text-sm text-destructive-text">
              {t("desktopWorkbench.taskActionFailed")}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending === "delete"}>
              {t("common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={
                pending === "delete" ||
                (hasUnsavedArtifact && selectedThreadId === deleting?.id)
              }
              onClick={() => void deleteThread()}
            >
              {pending === "delete" && <Spinner data-icon="inline-start" />}
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

export function LocalWorkbench({
  codex,
  login,
  readOnly,
  settingsOpen,
  threadId,
  executionPicker,
  draft,
  onDraftChange,
  submission,
  onSubmissionUncertain,
  onSubmissionResolved,
}: {
  codex: LocalCodexWorkbench
  login: LoginSessionBoundary
  readOnly: boolean
  settingsOpen: boolean
  threadId: string | undefined
  executionPicker?: ReactNode
  draft: string
  onDraftChange: (value: string) => void
  submission?: LocalCodexPendingSubmission
  onSubmissionUncertain: (submission: LocalCodexPendingSubmission) => void
  onSubmissionResolved: () => void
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
            settingsOpen={settingsOpen}
            executionPicker={executionPicker}
            draft={draft}
            onDraftChange={onDraftChange}
            submission={submission}
            onSubmissionUncertain={onSubmissionUncertain}
            onSubmissionResolved={onSubmissionResolved}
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
                  `desktopWorkbench.codexTitle.${status.data?.state ?? "unavailable"}`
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
                        : status.data?.state === "sandboxUnavailable"
                          ? "desktopWorkbench.codexSandboxUnavailableDescription"
                          : "desktopWorkbench.codexUnavailableDescription"
                    )}
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              {executionPicker}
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
