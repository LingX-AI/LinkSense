import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react"
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  Code2Icon,
  ChevronDownIcon,
  FileTextIcon,
  FilesIcon,
  FolderOpenIcon,
  FolderSearchIcon,
  LaptopIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SquareIcon,
  TerminalIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { useNavigate } from "react-router-dom"

import type { ReasoningEffort } from "@/api/contracts"
import { isLoginSessionCurrent, type LoginSessionBoundary } from "@/api/session"
import { useAuth } from "@/app/auth-state"
import { useProductName } from "@/app/product-branding"
import { notify } from "@/components/feedback/notification"
import { ErrorState, LoadingState } from "@/components/feedback/page-state"
import { StatusBanner } from "@/components/feedback/status-banner"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { ConversationModelSelector } from "@/features/conversations/conversation-model-selector"
import { useConversationScroll } from "@/features/conversations/use-conversation-scroll"
import { cn } from "@/lib/utils"

import {
  LocalArtifactPreview,
  localArtifactDockWidth,
  type LocalArtifactTarget,
} from "./local-artifact-preview"
import {
  localCodex,
  type LocalCodexTurn,
  type LocalWorkspace,
} from "./local-codex-bridge"
import { LocalComputerStatus } from "./local-computer-status"
import { localFileLabel } from "./local-file-label"
import { LocalTaskApprovals, LocalTaskFiles } from "./local-task-actions"
import { visibleLocalTurns } from "./local-live-turns"
import { desktopLocalPath } from "./paths"
import { useDesktopModelPreference } from "./use-desktop-model-preference"
import type { LocalCodexWorkbench } from "./use-local-codex"
import { WorkbenchLoadMore, WorkbenchMessage } from "./workbench-parts"

const maxPromptBytes = 128 * 1024
const starterTasks = [
  {
    key: "organizeFiles",
    icon: FolderSearchIcon,
    surface: "bg-(--app-workbench-starter-blue)",
  },
  {
    key: "research",
    icon: FileTextIcon,
    surface: "bg-(--app-workbench-starter-sand)",
  },
  {
    key: "build",
    icon: Code2Icon,
    surface: "bg-(--app-workbench-starter-lilac)",
  },
] as const

type Selection = { model: string; effort: ReasoningEffort }

export function LocalTask({
  threadId,
  codex,
  login,
  readOnly,
}: {
  threadId: string | undefined
  codex: LocalCodexWorkbench
  login: LoginSessionBoundary
  readOnly: boolean
}) {
  const { t } = useTranslation()
  const productName = useProductName()
  const { user } = useAuth()
  const navigate = useNavigate()
  const cache = useQueryClient()
  const { inRuntime } = codex
  const mounted = useRef(false)
  const scroll = useRef<HTMLDivElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const fileHeading = useRef<HTMLHeadingElement>(null)
  const composerInput = useRef<HTMLTextAreaElement>(null)
  const {
    scrollContainerRef,
    contentRef,
    showScrollToBottom,
    scrollToBottom,
    scrollToElement,
    pauseAutoFollow,
  } = useConversationScroll(threadId ?? "")
  const registerTranscript = useCallback(
    (element: HTMLDivElement | null) => {
      scroll.current = element
      scrollContainerRef(element)
    },
    [scrollContainerRef]
  )
  const picking = useRef(false)
  const stopping = useRef(false)
  const revealing = useRef(false)
  const [workspace, setWorkspace] = useState<LocalWorkspace>()
  const [draft, setDraft] = useState("")
  const [selection, setSelection] = useState<Selection>()
  const [error, setError] = useState<
    "submitFailed" | "workspaceFailed" | "stopFailed"
  >()
  const [pickerPending, setPickerPending] = useState(false)
  const [stoppedTurnId, setStoppedTurnId] = useState<string>()
  const [artifact, setArtifact] = useState<LocalArtifactTarget>()
  const openArtifact = useCallback(
    (path: string, trigger: HTMLButtonElement) => {
      setArtifact({
        path,
        trigger,
        docked: (viewport.current?.clientWidth ?? 0) >= localArtifactDockWidth,
      })
    },
    []
  )
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const threadKey = useMemo(
    () => [...codex.activeKey, "thread", threadId] as const,
    [codex.activeKey, threadId]
  )
  const thread = useQuery({
    queryKey: threadKey,
    queryFn: () => inRuntime(() => localCodex.thread(threadId ?? "")),
    enabled: Boolean(threadId),
    retry: false,
    networkMode: "always",
  })
  const revealArtifact = async (path: string) => {
    const threadId = thread.data?.id
    if (!threadId || revealing.current) return
    revealing.current = true
    try {
      await inRuntime(() => localCodex.revealArtifact(threadId, path))
    } catch {
      if (mounted.current && isLoginSessionCurrent(login))
        notify.error(t("taskArtifacts.revealFailed"))
    } finally {
      revealing.current = false
    }
  }
  // The native history index can be absent during the first turn, which live events already render.
  const firstTurnInProgress =
    !readOnly &&
    Boolean(
      threadId &&
      codex.live.some(
        (entry) =>
          entry.threadId === threadId &&
          entry.acceptedFirstTurn &&
          entry.turn.status === "inProgress"
      )
    )
  const history = useInfiniteQuery({
    queryKey: [...threadKey, "history"],
    initialPageParam: "",
    queryFn: ({ pageParam }) =>
      inRuntime(() => localCodex.history(threadId ?? "", pageParam)),
    getNextPageParam: (page, _pages, _lastPageParam, cursors) =>
      page.nextCursor && !cursors.includes(page.nextCursor)
        ? page.nextCursor
        : undefined,
    enabled: Boolean(threadId) && !firstTurnInProgress,
    retry: false,
    networkMode: "always",
  })
  const preference = useDesktopModelPreference(user?.id, login, !readOnly)
  const persistedTurns = useMemo(
    () =>
      (history.data?.pages.flatMap((page) => page.turns) ?? []).toReversed(),
    [history.data]
  )
  const turns = useMemo(
    () =>
      threadId ? visibleLocalTurns(persistedTurns, codex.live, threadId) : [],
    [codex.live, persistedTurns, threadId]
  )
  const changedFiles = useMemo(
    () => [
      ...new Set(
        turns.flatMap((turn) =>
          turn.items.flatMap((item) =>
            item.kind === "fileChange" && item.status === "completed"
              ? (item.paths ?? [])
              : []
          )
        )
      ),
    ],
    [turns]
  )
  const activeTurn = useMemo(
    () => turns.findLast((turn) => turn.status === "inProgress"),
    [turns]
  )
  const latest = turns.at(-1)
  const computerTurn = activeTurn ?? latest

  const previousModel = selection?.model ?? thread.data?.model
  const modelPreference = useMemo(() => {
    const data = preference.data
    if (!data) return undefined
    const models = data.models.filter((model) => model.enabled)
    const model = previousModel
      ? models.find((model) => model.id === previousModel)
      : (models.find((model) => model.id === data.selected_model) ??
        models.find((model) => model.id === data.default_model))
    const effortChoice =
      selection?.model === model?.id
        ? selection?.effort
        : model?.id === data.selected_model
          ? data.selected_reasoning_effort
          : undefined
    const effort =
      model &&
      effortChoice &&
      model.supported_reasoning_efforts.includes(effortChoice)
        ? effortChoice
        : model?.default_reasoning_effort
    return {
      ...data,
      models,
      selected_model: model?.id ?? null,
      selected_reasoning_effort: effort ?? null,
    }
  }, [preference.data, previousModel, selection])
  const modelId = modelPreference?.selected_model
  const effort = modelPreference?.selected_reasoning_effort
  const modelUnavailable =
    Boolean(previousModel) && modelPreference !== undefined && !modelId
  const selectModel = useCallback((model: string, effort: ReasoningEffort) => {
    setSelection({ model, effort })
  }, [])
  const busy =
    codex.submitting || Boolean(activeTurn) || thread.data?.status === "active"
  const oversized = new TextEncoder().encode(draft).length > maxPromptBytes
  const canSubmit = Boolean(
    !readOnly &&
    modelPreference?.configured &&
    !preference.isError &&
    !preference.isFetching &&
    modelId &&
    effort &&
    draft.trim() &&
    !oversized &&
    !busy &&
    !pickerPending &&
    (threadId ? thread.isSuccess && history.isSuccess : workspace)
  )

  const pickWorkspace = async () => {
    if (picking.current) return
    picking.current = true
    setPickerPending(true)
    setError(undefined)
    try {
      const picked = await inRuntime(localCodex.workspace)
      if (picked) setWorkspace(picked)
    } catch {
      if (isLoginSessionCurrent(login)) setError("workspaceFailed")
    } finally {
      picking.current = false
      setPickerPending(false)
    }
  }
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit || !modelId || !effort) return
    const prompt = draft.trim()
    setError(undefined)
    void codex.submit(async () => {
      try {
        if (threadId) {
          const turn = await inRuntime(() =>
            localCodex.continue(threadId, modelId, effort, prompt)
          )
          codex.turnAccepted(threadId, turn)
          if (mounted.current) {
            scrollToBottom()
            setDraft("")
          }
        } else if (workspace) {
          const result = await inRuntime(() =>
            localCodex.start(workspace.id, modelId, effort, prompt)
          )
          cache.setQueryData(
            [...codex.activeKey, "thread", result.thread.id],
            result.thread
          )
          codex.turnAccepted(result.thread.id, result.turn, true)
          if (mounted.current && isLoginSessionCurrent(login)) {
            setDraft("")
            await navigate(`${desktopLocalPath}/${result.thread.id}`)
          }
        }
      } catch {
        if (mounted.current && isLoginSessionCurrent(login)) {
          void cache.invalidateQueries({
            queryKey: [...codex.activeKey, "list"],
          })
          if (threadId) void cache.invalidateQueries({ queryKey: threadKey })
          setError("submitFailed")
        }
      }
    })
  }
  const stop = async () => {
    if (
      !threadId ||
      !activeTurn ||
      stopping.current ||
      stoppedTurnId === activeTurn.id
    )
      return
    stopping.current = true
    setStoppedTurnId(activeTurn.id)
    setError(undefined)
    try {
      await inRuntime(() => localCodex.interrupt(threadId, activeTurn.id))
    } catch {
      if (isLoginSessionCurrent(login)) {
        setStoppedTurnId(undefined)
        setError("stopFailed")
      }
    } finally {
      stopping.current = false
    }
  }

  const title = thread.data?.title || t("conversation.untitled")
  const cwd = thread.data?.cwd
  const workspaceLabel = cwd ? localFileLabel(cwd) : workspace?.name
  const turnStatus = activeTurn ? "running" : latest?.status
  const revealHistoryError = Boolean(
    threadId &&
    (thread.isError ||
      (!firstTurnInProgress &&
        history.isError &&
        !history.isFetchNextPageError))
  )

  const content = (
    <>
      {threadId && (
        <>
          <header
            data-slot="desktop-workbench-task-titlebar"
            className="shrink-0 border-b border-(--app-workbench-divider) bg-(--app-workbench-canvas) px-4 py-3 sm:px-6 [@media(max-height:42rem)]:py-2"
          >
            <div className="mx-auto grid max-w-(--app-reading-width) items-center gap-y-1.5 @min-[34rem]/local-task:grid-cols-[minmax(0,1fr)_minmax(0,3fr)_minmax(0,1fr)] @min-[34rem]/local-task:gap-x-2">
              <div className="min-w-0 text-center @min-[34rem]/local-task:col-start-2">
                <h1
                  className="line-clamp-2 text-sm leading-snug font-semibold wrap-anywhere"
                  title={title}
                >
                  {title}
                </h1>
                <div className="mt-0.5 flex min-w-0 flex-wrap items-center justify-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <LaptopIcon
                      className="size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="truncate">
                      {t("desktopWorkbench.local")}
                    </span>
                  </span>
                  {readOnly && cwd && (
                    <span
                      className="inline-flex min-w-0 items-center gap-1.5"
                      title={cwd}
                    >
                      <FolderOpenIcon
                        className="size-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span className="truncate">{workspaceLabel}</span>
                    </span>
                  )}
                  {!readOnly && turnStatus && (
                    <span
                      role="status"
                      className={cn(
                        "inline-flex min-w-0 items-center gap-1.5",
                        activeTurn && "text-link-foreground"
                      )}
                    >
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-current"
                        aria-hidden="true"
                      />
                      <span className="truncate">
                        {t(`statuses.${turnStatus}`)}
                      </span>
                    </span>
                  )}
                </div>
              </div>
              {thread.data && changedFiles.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-controls="desktop-local-artifacts"
                  className="h-auto min-h-8 min-w-0 justify-self-center wrap-anywhere whitespace-normal motion-reduce:transition-none @min-[34rem]/local-task:justify-self-end"
                  onClick={() => {
                    const heading = fileHeading.current
                    if (!heading) return
                    scrollToElement(heading)
                    heading.focus({ preventScroll: true })
                  }}
                >
                  <FilesIcon data-icon="inline-start" aria-hidden="true" />
                  {t("conversation.taskOverview.changes")}
                </Button>
              )}
            </div>
          </header>
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div
              ref={registerTranscript}
              data-slot="desktop-local-transcript"
              role="region"
              aria-label={title}
              tabIndex={0}
              className="min-h-0 flex-1 overflow-auto overscroll-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              onFocus={(event) => {
                if (event.target !== event.currentTarget) pauseAutoFollow()
              }}
              onPointerDown={(event) => {
                if (
                  event.target instanceof Element &&
                  event.target.closest("button")
                )
                  pauseAutoFollow()
              }}
            >
              <div
                ref={contentRef}
                className="mx-auto flex min-h-full w-full max-w-[calc(var(--app-reading-width)+4rem)] flex-col gap-7 px-5 py-8 sm:px-7 [@media(max-height:42rem)]:gap-4 [@media(max-height:42rem)]:py-3"
              >
                {(thread.isPending ||
                  (history.isPending && turns.length === 0)) && (
                  <LoadingState />
                )}
                {revealHistoryError && (
                  <ErrorState
                    message={t("desktopWorkbench.localLoadFailed")}
                    onRetry={() => {
                      pauseAutoFollow()
                      if (thread.isError) void thread.refetch()
                      if (history.isError) void history.refetch()
                    }}
                  />
                )}
                {history.hasNextPage && (
                  <WorkbenchLoadMore
                    pending={history.isFetching}
                    failed={history.isFetchNextPageError}
                    onClick={() => {
                      pauseAutoFollow()
                      void history.fetchNextPage({ cancelRefetch: false })
                    }}
                  />
                )}
                {history.isSuccess && turns.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    {t("desktopWorkbench.noMessages")}
                  </p>
                )}
                <LocalTranscript turns={turns} />
                {thread.data && changedFiles.length > 0 && (
                  <LocalTaskFiles
                    thread={thread.data}
                    paths={changedFiles}
                    headingRef={fileHeading}
                    onPreview={openArtifact}
                    onReveal={(path) => void revealArtifact(path)}
                  />
                )}
              </div>
            </div>
            {showScrollToBottom && (
              <Button
                type="button"
                variant="floating"
                size="icon-lg"
                className="absolute end-4 bottom-2 rounded-full motion-reduce:transition-none"
                aria-label={t("conversation.scrollToBottom")}
                title={t("conversation.scrollToBottom")}
                onClick={() => {
                  scroll.current?.focus({ preventScroll: true })
                  scrollToBottom()
                }}
              >
                <ArrowDownIcon aria-hidden="true" />
              </Button>
            )}
          </div>
        </>
      )}
      {!readOnly && (
        <div
          className={cn(
            "min-h-0",
            threadId
              ? "shrink-0 px-4 py-3 sm:px-6 [@media(max-height:42rem)]:py-2"
              : "flex flex-1 flex-col overflow-auto overscroll-contain px-5 py-8 sm:px-8"
          )}
        >
          <div
            className={cn(
              "mx-auto grid w-full gap-3",
              threadId
                ? "max-w-(--app-reading-width) [@media(max-height:42rem)]:gap-1.5"
                : "my-auto max-w-[52rem] gap-5"
            )}
          >
            {!threadId && (
              <>
                <header className="mx-auto grid max-w-[38rem] justify-items-center gap-2 text-center">
                  <span className="grid size-10 place-items-center rounded-2xl bg-(--app-workbench-selected) text-link-foreground">
                    <LaptopIcon className="size-5" aria-hidden="true" />
                  </span>
                  <h1 className="text-3xl leading-tight font-semibold tracking-[-0.025em] text-balance sm:text-4xl">
                    {t("desktopWorkbench.homeTitle")}
                  </h1>
                  <p className="text-sm leading-relaxed text-pretty text-muted-foreground">
                    {t("desktopWorkbench.homeDescription")}
                  </p>
                </header>
                <section
                  data-slot="desktop-local-starters"
                  aria-labelledby="desktop-local-starters-heading"
                  className="grid gap-2.5"
                >
                  <div className="flex items-end justify-between gap-3 px-0.5">
                    <h2
                      id="desktop-local-starters-heading"
                      className="text-sm font-semibold"
                    >
                      {t("desktopWorkbench.starterTitle")}
                    </h2>
                    <span className="text-xs text-muted-foreground">
                      {t("desktopWorkbench.starterHint")}
                    </span>
                  </div>
                  <div className="grid gap-2.5 @min-[42rem]/local-task:grid-cols-3">
                    {starterTasks.map(({ key, icon: Icon, surface }) => (
                      <Button
                        key={key}
                        type="button"
                        variant="plain"
                        data-starter={key}
                        className={cn(
                          "group grid h-auto min-h-32 w-full content-between gap-5 rounded-2xl border border-(--app-workbench-starter-border) p-4 text-start whitespace-normal transition-[background-color,border-color,transform] duration-150 ease-out hover:border-(--app-workbench-selected-border) active:translate-y-0 active:scale-[0.98] motion-reduce:transition-none",
                          surface
                        )}
                        onClick={() => {
                          setDraft(t(`desktopWorkbench.starters.${key}.prompt`))
                          composerInput.current?.focus()
                        }}
                      >
                        <span className="grid size-9 place-items-center rounded-xl bg-(--app-workbench-starter-icon) text-(--app-text) shadow-[var(--app-workbench-starter-icon-shadow)]">
                          <Icon className="size-4.5" aria-hidden="true" />
                        </span>
                        <span className="grid gap-1">
                          <span className="text-sm font-semibold">
                            {t(`desktopWorkbench.starters.${key}.title`)}
                          </span>
                          <span className="text-xs leading-relaxed text-(--app-control-foreground)">
                            {t(`desktopWorkbench.starters.${key}.description`)}
                          </span>
                        </span>
                      </Button>
                    ))}
                  </div>
                </section>
              </>
            )}
            {threadId && computerTurn && (
              <LocalComputerStatus
                key={computerTurn.id}
                threadId={threadId}
                threadKey={threadKey}
                turn={computerTurn}
                codex={codex}
              />
            )}
            {error && (
              <StatusBanner variant="error">
                {t(`desktopWorkbench.${error}`)}
              </StatusBanner>
            )}
            {preference.isError && (
              <ErrorState
                message={t("desktopWorkbench.modelsFailed")}
                onRetry={() => void preference.refetch()}
              />
            )}
            {threadId && thread.data && activeTurn && (
              <LocalTaskApprovals
                key={`approvals:${activeTurn.id}`}
                threadId={threadId}
                threadKey={threadKey}
                turnId={activeTurn.id}
                codex={codex}
                login={login}
              />
            )}
            <form
              data-slot="desktop-local-composer"
              aria-label={t("conversation.messageInput")}
              className={cn(
                "grid min-w-0 gap-2.5 rounded-[1.65rem] border border-(--app-workbench-composer-border) bg-(--app-composer) p-3 shadow-[var(--app-workbench-composer-shadow)] transition-[border-color,box-shadow] duration-150 ease-out has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:ring-2 has-[textarea:focus-visible]:ring-ring/20 has-[textarea[aria-invalid=true]]:border-destructive has-[textarea:focus-visible]:forced-colors:outline",
                threadId &&
                  "[@media(max-height:42rem)]:gap-1 [@media(max-height:42rem)]:p-2"
              )}
              onSubmit={submit}
            >
              <Textarea
                ref={composerInput}
                rows={threadId ? 1 : 2}
                className={cn(
                  "max-h-[min(10rem,30svh)] min-h-14 border-0 bg-transparent px-1.5 py-1 text-sm leading-relaxed shadow-none focus-visible:bg-transparent focus-visible:ring-0",
                  threadId
                    ? "[@media(max-height:42rem)]:max-h-[12svh] [@media(max-height:42rem)]:min-h-8"
                    : "min-h-20"
                )}
                aria-label={t("conversation.messageInput")}
                aria-invalid={oversized || undefined}
                placeholder={
                  threadId
                    ? t("conversation.followUpPlaceholder")
                    : t("conversation.placeholder", { productName })
                }
                value={draft}
                disabled={codex.submitting}
                onChange={(event) => setDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    (event.metaKey || event.ctrlKey) &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault()
                    event.currentTarget.form?.requestSubmit()
                  }
                }}
              />
              {oversized && (
                <p className="px-1 text-xs text-destructive-text" role="alert">
                  {t("desktopWorkbench.promptTooLong")}
                </p>
              )}
              {modelUnavailable && preference.isSuccess && !busy && (
                <p className="px-1 text-xs text-muted-foreground" role="status">
                  {t("desktopWorkbench.modelUnavailable")}
                </p>
              )}
              <div
                data-slot="desktop-local-composer-toolbar"
                className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 px-0.5"
              >
                <div className="flex max-w-full min-w-0 flex-wrap items-center gap-0.5">
                  <span className="inline-flex min-h-9 min-w-0 items-center gap-1.5 rounded-full bg-(--app-active) px-3 text-xs font-medium text-link-foreground">
                    <LaptopIcon
                      className="size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="truncate">
                      {t("desktopWorkbench.local")}
                    </span>
                  </span>
                  {!threadId ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className={cn(
                        "h-9 max-w-52 min-w-0 shrink rounded-full px-3 text-xs font-normal motion-reduce:transition-none",
                        workspace
                          ? "bg-(--app-workbench-context-surface) text-foreground"
                          : "text-link-foreground hover:text-link-foreground"
                      )}
                      title={workspaceLabel}
                      disabled={pickerPending || busy}
                      aria-busy={pickerPending || undefined}
                      onClick={() => void pickWorkspace()}
                    >
                      {pickerPending ? (
                        <Spinner
                          data-icon="inline-start"
                          className="motion-reduce:animate-none"
                        />
                      ) : (
                        <FolderOpenIcon
                          data-icon="inline-start"
                          aria-hidden="true"
                        />
                      )}
                      <span className="truncate">
                        {workspaceLabel ??
                          t("desktopWorkbench.chooseWorkspace")}
                      </span>
                      <ChevronDownIcon
                        data-icon="inline-end"
                        className="size-3 text-muted-foreground"
                        aria-hidden="true"
                      />
                    </Button>
                  ) : cwd ? (
                    <span
                      className="inline-flex min-h-9 max-w-52 min-w-0 items-center gap-1.5 rounded-full bg-(--app-workbench-context-surface) px-3 text-xs text-muted-foreground"
                      title={cwd}
                    >
                      <FolderOpenIcon
                        className="size-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span className="truncate">{workspaceLabel}</span>
                    </span>
                  ) : null}
                  <Popover>
                    <PopoverTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-9 max-w-full min-w-0 shrink rounded-full px-3 text-xs font-normal text-muted-foreground hover:bg-(--app-workbench-context-surface) motion-reduce:transition-none"
                        />
                      }
                    >
                      <ShieldCheckIcon
                        data-icon="inline-start"
                        aria-hidden="true"
                      />
                      <span className="truncate">
                        {t("desktopWorkbench.approvalPolicyLabel")}
                      </span>
                      <ChevronDownIcon
                        data-icon="inline-end"
                        className="size-3"
                        aria-hidden="true"
                      />
                    </PopoverTrigger>
                    <PopoverContent
                      side="top"
                      align="start"
                      sideOffset={8}
                      className="w-72 max-w-[calc(100vw-2rem)] gap-1.5 rounded-xl motion-reduce:animate-none"
                    >
                      <PopoverTitle className="text-sm font-semibold">
                        {t("desktopWorkbench.approvalPolicyLabel")}
                      </PopoverTitle>
                      <PopoverDescription className="text-xs leading-relaxed">
                        {t("desktopWorkbench.approvalPolicyDescription")}
                      </PopoverDescription>
                    </PopoverContent>
                  </Popover>
                </div>
                <div className="ms-auto flex max-w-full min-w-0 items-center justify-end gap-1.5">
                  {preference.isPending ? (
                    <span
                      className="text-xs text-muted-foreground"
                      role="status"
                    >
                      {t("common.loading")}
                    </span>
                  ) : modelPreference && !preference.isError ? (
                    !modelId &&
                    modelPreference.configured &&
                    modelPreference.models.length > 0 ? (
                      <Select
                        items={modelPreference.models.map((model) => ({
                          value: model.id,
                          label: model.display_name,
                        }))}
                        value={null}
                        disabled={preference.isFetching || codex.submitting}
                        onValueChange={(value) => {
                          const model = modelPreference.models.find(
                            (option) => option.id === value
                          )
                          if (model)
                            selectModel(
                              model.id,
                              model.default_reasoning_effort
                            )
                        }}
                      >
                        <SelectTrigger
                          aria-label={t("conversation.modelSelector")}
                          size="sm"
                          className="max-w-full shrink rounded-full bg-(--app-workbench-context-surface) text-xs shadow-none"
                        >
                          <SelectValue
                            placeholder={t("conversation.chooseReasoningModel")}
                          />
                        </SelectTrigger>
                        <SelectContent
                          side="top"
                          className="w-max min-w-(--anchor-width)"
                        >
                          {modelPreference.models.map((model) => (
                            <SelectItem value={model.id} key={model.id}>
                              {model.display_name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <ConversationModelSelector
                        preference={modelPreference}
                        pending={codex.submitting || preference.isFetching}
                        onChange={selectModel}
                      />
                    )
                  ) : null}
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("desktopWorkbench.settings.refreshModels")}
                    title={t("desktopWorkbench.settings.refreshModels")}
                    className="size-9 rounded-full"
                    aria-disabled={preference.isFetching || undefined}
                    onClick={() => {
                      if (!preference.isFetching) void preference.refetch()
                    }}
                  >
                    <RefreshCwIcon aria-hidden="true" />
                  </Button>
                  {activeTurn ? (
                    <Button
                      type="button"
                      data-action="stop-turn"
                      variant="outline"
                      size="icon-lg"
                      className="size-10 rounded-full border-(--app-workbench-composer-border) bg-(--app-workbench-context-surface) shadow-none motion-reduce:transition-none"
                      aria-label={t(
                        stoppedTurnId === activeTurn.id
                          ? "conversation.interrupting"
                          : "conversation.stop"
                      )}
                      title={t(
                        stoppedTurnId === activeTurn.id
                          ? "conversation.interrupting"
                          : "conversation.stop"
                      )}
                      disabled={stoppedTurnId === activeTurn.id}
                      onClick={() => void stop()}
                    >
                      {stoppedTurnId === activeTurn.id ? (
                        <Spinner className="motion-reduce:animate-none" />
                      ) : (
                        <SquareIcon
                          className="size-3.5 fill-current"
                          aria-hidden="true"
                        />
                      )}
                    </Button>
                  ) : (
                    <Button
                      type="submit"
                      size="icon-lg"
                      className="size-10 rounded-full shadow-none motion-reduce:transition-none"
                      aria-label={t("conversation.send")}
                      title={t("conversation.send")}
                      aria-busy={codex.submitting || undefined}
                      disabled={!canSubmit}
                    >
                      {codex.submitting ? (
                        <Spinner className="motion-reduce:animate-none" />
                      ) : (
                        <ArrowUpIcon aria-hidden="true" />
                      )}
                    </Button>
                  )}
                </div>
              </div>
            </form>
            <p className="px-1 text-center text-xs leading-relaxed text-pretty text-muted-foreground">
              {t("desktopWorkbench.localInferenceNotice")}
            </p>
          </div>
        </div>
      )}
    </>
  )
  return (
    <div
      ref={viewport}
      data-slot="desktop-local-task"
      className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
    >
      <div className="@container/local-task flex min-h-0 min-w-0 flex-1 flex-col">
        {content}
      </div>
      {artifact && thread.data && (
        <LocalArtifactPreview
          key={artifact.path}
          target={artifact}
          thread={thread.data}
          threadKey={threadKey}
          inRuntime={inRuntime}
          viewport={viewport}
          transcript={scroll}
          onReveal={() => void revealArtifact(artifact.path)}
          onDismiss={() => setArtifact(undefined)}
        />
      )}
    </div>
  )
}

const LocalTranscript = memo(function LocalTranscript({
  turns,
}: {
  turns: readonly LocalCodexTurn[]
}) {
  return turns.map((turn) => <LocalTurn key={turn.id} turn={turn} />)
})

const LocalTurn = memo(function LocalTurn({ turn }: { turn: LocalCodexTurn }) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col gap-3">
      {turn.items.map((item) => {
        if (item.kind === "user" || item.kind === "assistant") {
          return (
            <WorkbenchMessage
              key={item.id}
              label={t(`desktopWorkbench.role.${item.kind}`)}
              fromUser={item.kind === "user"}
              markdown={
                item.kind === "assistant" && turn.status !== "inProgress"
              }
              text={item.text ?? ""}
            />
          )
        }
        if (item.kind !== "command") return null
        const status = item.status === "inProgress" ? "running" : item.status
        return (
          <Collapsible
            key={item.id}
            className="min-w-0 rounded-lg border border-divider bg-(--app-activity-surface) text-xs"
          >
            <CollapsibleTrigger
              render={<Button variant="ghost" size="sm" />}
              className="group flex h-8 w-full min-w-0 justify-start gap-2 px-2.5 text-xs font-normal text-muted-foreground motion-reduce:transition-none"
            >
              <TerminalIcon className="size-3.5" aria-hidden="true" />
              <span className="truncate">{t("desktopWorkbench.command")}</span>
              {status && (
                <span
                  className={cn(
                    "ms-auto truncate",
                    status === "failed" && "text-destructive-text"
                  )}
                >
                  {t(`statuses.${status}`)}
                </span>
              )}
              <ChevronDownIcon
                className={cn(
                  "size-3.5 transition-transform group-data-panel-open:rotate-180 motion-reduce:transition-none",
                  !status && "ms-auto"
                )}
                aria-hidden="true"
              />
            </CollapsibleTrigger>
            <CollapsibleContent>
              <pre className="max-h-64 overflow-auto border-t border-divider px-3 py-2.5 wrap-anywhere whitespace-pre-wrap">
                {[item.text, item.output].filter(Boolean).join("\n\n")}
              </pre>
            </CollapsibleContent>
          </Collapsible>
        )
      })}
      {(turn.status === "failed" || turn.status === "interrupted") && (
        <p role="status" className="text-xs text-muted-foreground">
          {t(`desktopWorkbench.turnStatus.${turn.status}`)}
        </p>
      )}
    </div>
  )
})
