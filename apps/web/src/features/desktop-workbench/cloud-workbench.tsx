import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from "react"
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowLeftIcon,
  ArchiveIcon,
  CloudIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FilesIcon,
  LaptopIcon,
  ShieldCheckIcon,
  XIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"

import {
  getPublicAppOrigin,
  openDesktopExternal,
  saveDesktopCloudArtifact,
} from "@/adapters/desktop/desktop-adapter"
import { ApiError, downloadApiFile } from "@/api/client"
import {
  getNativeCodexPayload,
  type Conversation,
  type ConversationFile,
} from "@/api/contracts"
import { isLoginSessionCurrent, type LoginSessionBoundary } from "@/api/session"
import { ErrorState, LoadingState } from "@/components/feedback/page-state"
import { notify } from "@/components/feedback/notification"
import { FileTypeIcon } from "@/components/media/file-type-icon"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog"
import { isPreviewableConversationFile } from "@/features/conversations/conversation-file-preview"
import { getConversationMessageDisplayText } from "@/features/conversations/conversation-message-display"
import { conversationPath } from "@/features/conversations/conversation-navigation"
import { getConversationFiles } from "@/features/conversations/conversation-office-preview-update"
import { getConversationEventQueryRefreshScope } from "@/features/conversations/conversation-refresh-policy"
import { openHtmlPreview } from "@/features/conversations/html-preview-api"
import { useConversationEvents } from "@/features/conversations/use-conversation-events"
import { getTaskArtifactPreviewLink } from "@/features/task-artifacts/task-artifact-api"
import {
  createArtifactFinderOffer,
  notifyArtifactSaved,
} from "@/features/task-artifacts/task-artifact-download"
import { normalizeLanguage } from "@/i18n"
import { formatFileSize } from "@/i18n/date"
import { cn } from "@/lib/utils"

import {
  desktopCloudConversationIdSchema,
  listDesktopCloudConversations,
  readDesktopCloudConversation,
} from "./cloud-conversations"
import { desktopCloudPath } from "./paths"
import {
  WorkbenchHistoryLink,
  WorkbenchLoadMore,
  WorkbenchMessage,
} from "./workbench-parts"
import { forWorkbenchLogin } from "./workbench-session"

const cloudSearchDebounceMs = 300
const cloudEventRefreshDelayMs = 180
const artifactRailQuery = "(min-width: 1184px)"
const ConversationFilePreview = lazy(() =>
  import("@/features/conversations/conversation-office-preview").then(
    ({ ConversationFilePreview: Preview }) => ({ default: Preview })
  )
)

type CloudSaveReceipt = NonNullable<
  Awaited<ReturnType<typeof saveDesktopCloudArtifact>>
>

function subscribeToArtifactRail(listener: () => void) {
  const media = window.matchMedia(artifactRailQuery)
  media.addEventListener("change", listener)
  return () => media.removeEventListener("change", listener)
}

function artifactRailMatches() {
  return window.matchMedia(artifactRailQuery).matches
}

function cloudQueryKey(login: LoginSessionBoundary, ownerId: string) {
  return ["desktop-workbench", login, ownerId, "cloud"] as const
}

export function CloudHistory({
  ownerId,
  login,
  archived,
  search,
}: {
  ownerId: string
  login: LoginSessionBoundary
  archived: boolean
  search: string
}) {
  const { t } = useTranslation()
  const [settledSearch, setSettledSearch] = useState({ archived, text: "" })
  const searchPending =
    search !== "" &&
    (settledSearch.archived !== archived || settledSearch.text !== search)
  const queryText = searchPending ? "" : search

  useEffect(() => {
    if (!search) return
    const timer = window.setTimeout(
      () => setSettledSearch({ archived, text: search }),
      cloudSearchDebounceMs
    )
    return () => window.clearTimeout(timer)
  }, [archived, search])

  const conversations = useInfiniteQuery({
    queryKey: [...cloudQueryKey(login, ownerId), "list", archived, queryText],
    enabled: !searchPending,
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) =>
      forWorkbenchLogin(login, () =>
        listDesktopCloudConversations({
          archived,
          cursor: pageParam || undefined,
          search: queryText,
          signal,
          loginSessionBoundary: login,
        })
      ),
    getNextPageParam: (page, _pages, _lastPageParam, pageParams) =>
      page.next_cursor && !pageParams.includes(page.next_cursor)
        ? page.next_cursor
        : undefined,
  })
  const loading = searchPending || conversations.isPending
  const failed = conversations.isError && !conversations.isFetchNextPageError
  const listed = new Map<string, Conversation>()
  for (const page of loading || failed
    ? []
    : (conversations.data?.pages ?? [])) {
    for (const conversation of page.items) {
      if (
        !listed.has(conversation.id) &&
        desktopCloudConversationIdSchema.safeParse(conversation.id).success
      ) {
        listed.set(conversation.id, conversation)
      }
    }
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-1 pt-2">
        <h2 className="px-2 pb-0.5 text-[11px] font-medium text-muted-foreground">
          {t("desktopWorkbench.cloudHistory")}
        </h2>
        <Link
          to={archived ? desktopCloudPath : `${desktopCloudPath}?archived=true`}
          className={cn(
            buttonVariants({ size: "xs", variant: "ghost" }),
            "h-auto min-h-8 max-w-full whitespace-normal text-muted-foreground"
          )}
        >
          <ArchiveIcon data-icon="inline-start" aria-hidden="true" />
          {archived ? t("desktopWorkbench.cloudActive") : t("nav.archived")}
        </Link>
      </div>
      {loading && <LoadingState />}
      {!loading && failed && (
        <ErrorState
          message={t("desktopWorkbench.cloudLoadFailed")}
          onRetry={() => void conversations.refetch()}
        />
      )}
      {!loading &&
        !failed &&
        conversations.hasNextPage === false &&
        listed.size === 0 && (
          <p role="status" className="px-2 text-sm text-muted-foreground">
            {t(
              queryText
                ? "conversation.searchEmpty"
                : "desktopWorkbench.noCloudConversations"
            )}
          </p>
        )}
      <ul className="grid gap-0.5">
        {[...listed.values()].map((conversation) => (
          <WorkbenchHistoryLink
            key={conversation.id}
            to={`${desktopCloudPath}/${conversation.id}${archived ? "?archived=true" : ""}`}
            icon={<CloudIcon aria-hidden="true" />}
            title={conversation.title || t("conversation.untitled")}
          />
        ))}
      </ul>
      {!loading && !failed && conversations.hasNextPage && (
        <WorkbenchLoadMore
          pending={conversations.isFetching}
          failed={conversations.isFetchNextPageError}
          onClick={() =>
            void conversations.fetchNextPage({ cancelRefetch: false })
          }
        />
      )}
    </>
  )
}

export function CloudWorkbench({
  conversationId,
  ownerId,
  login,
}: {
  conversationId: string | undefined
  ownerId: string
  login: LoginSessionBoundary
}) {
  const { t } = useTranslation()
  if (conversationId) {
    if (!desktopCloudConversationIdSchema.safeParse(conversationId).success)
      return <ErrorState message={t("desktopWorkbench.cloudUnavailable")} />

    const id = conversationId.toLowerCase()
    return (
      <CloudConversation key={id} id={id} ownerId={ownerId} login={login} />
    )
  }
  return <CloudHome />
}

function CloudHome() {
  const { t } = useTranslation()
  const openWeb = async () => {
    try {
      await openDesktopExternal(
        new URL("/conversations/new", getPublicAppOrigin()).href
      )
    } catch {
      notify.error(t("desktopWorkbench.openFailed"))
    }
  }

  return (
    <div
      data-slot="desktop-cloud-home"
      className="flex min-h-0 flex-1 overflow-auto bg-(--app-workbench-canvas) px-5 py-10 sm:px-8"
    >
      <div className="m-auto grid w-full max-w-[44rem] gap-7">
        <header className="grid justify-items-center gap-3 text-center">
          <span className="grid size-12 place-items-center rounded-2xl bg-(--app-workbench-selected) text-link-foreground">
            <CloudIcon className="size-6" aria-hidden="true" />
          </span>
          <h1 className="text-3xl leading-tight font-semibold tracking-[-0.025em] text-balance">
            {t("desktopWorkbench.cloudHomeTitle")}
          </h1>
          <p className="max-w-[34rem] text-sm leading-relaxed text-pretty text-muted-foreground">
            {t("desktopWorkbench.cloudHomeDescription")}
          </p>
        </header>
        <section
          aria-label={t("desktopWorkbench.cloudHomeTitle")}
          className="overflow-hidden rounded-2xl border border-(--app-workbench-divider) bg-(--app-composer)"
        >
          {[
            {
              icon: CloudIcon,
              title: t("desktopWorkbench.cloudHomeReadTitle"),
              description: t("desktopWorkbench.cloudHomeReadDescription"),
            },
            {
              icon: ExternalLinkIcon,
              title: t("desktopWorkbench.cloudHomeContinueTitle"),
              description: t("desktopWorkbench.cloudHomeContinueDescription"),
            },
            {
              icon: LaptopIcon,
              title: t("desktopWorkbench.cloudHomeIsolationTitle"),
              description: t("desktopWorkbench.cloudHomeIsolationDescription"),
            },
          ].map(({ icon: Icon, title, description }) => (
            <div
              key={title}
              className="grid grid-cols-[2rem_minmax(0,1fr)] gap-3 border-b border-(--app-workbench-divider) px-4 py-4 last:border-b-0 sm:px-5"
            >
              <span className="grid size-8 place-items-center rounded-xl bg-(--app-workbench-context-surface) text-muted-foreground">
                <Icon className="size-4" aria-hidden="true" />
              </span>
              <span className="grid min-w-0 gap-0.5">
                <span className="text-sm font-medium">{title}</span>
                <span className="text-xs leading-relaxed text-muted-foreground">
                  {description}
                </span>
              </span>
            </div>
          ))}
        </section>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Button type="button" onClick={() => void openWeb()}>
            <ExternalLinkIcon data-icon="inline-start" aria-hidden="true" />
            {t("desktopWorkbench.openWebApp")}
          </Button>
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <ShieldCheckIcon className="size-3.5" aria-hidden="true" />
            {t("desktopWorkbench.cloudReadOnlyShort")}
          </span>
        </div>
      </div>
    </div>
  )
}

function CloudConversation({
  id,
  ownerId,
  login,
}: {
  id: string
  ownerId: string
  login: LoginSessionBoundary
}) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const wide = useSyncExternalStore(
    subscribeToArtifactRail,
    artifactRailMatches,
    () => false
  )
  const [railOpen, setRailOpen] = useState(false)
  const [previewTarget, setPreviewTarget] = useState<{
    id: string
    trigger: HTMLButtonElement
    fromRail: boolean
    open: boolean
  } | null>(null)
  const [streamAccessDenied, setStreamAccessDenied] = useState(false)
  const artifactHeading = useRef<HTMLHeadingElement>(null)
  const artifactEntry = useRef<HTMLButtonElement>(null)
  const railHeading = useRef<HTMLHeadingElement>(null)
  const rail = useRef<HTMLElement>(null)
  const previousRailView = useRef<"closed" | "list" | "preview">("closed")
  const openWebButton = useRef<HTMLButtonElement>(null)
  const focusAfterPanelChange = useRef<(() => HTMLElement | null) | null>(null)
  const saving = useRef(false)
  const refresh = useRef({ timer: 0, list: false })
  const [savePending, setSavePending] = useState(false)
  const cloudKey = cloudQueryKey(login, ownerId)
  const detailKey = [...cloudKey, "conversation", id] as const
  const history = useInfiniteQuery({
    queryKey: detailKey,
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      forWorkbenchLogin(login, () =>
        readDesktopCloudConversation(id, pageParam || undefined, signal, login)
      ),
    getNextPageParam: (_last, pages, _lastPageParam, params) => {
      const latest = pages[0]?.history
      if (!latest) return undefined
      const loadedIds = new Set(
        pages
          .filter((page) => page.history?.scope_id === latest.scope_id)
          .flatMap((page) => page.history?.turn_ids ?? [])
      )
      return latest.index.findLast(
        (entry) =>
          !loadedIds.has(entry.turn_id) && !params.includes(entry.sequence_no)
      )?.sequence_no
    },
    refetchOnMount: "always",
    retry: false,
  })
  const latest = history.data?.pages[0]
  const noAccess =
    history.error instanceof ApiError &&
    [401, 403, 404].includes(history.error.status)
  const detailUnavailable =
    noAccess ||
    streamAccessDenied ||
    (history.isError && !history.isFetchNextPageError)
  const canSubscribe = Boolean(
    latest && history.isFetchedAfterMount && !detailUnavailable
  )

  useEffect(
    () => () => {
      window.clearTimeout(refresh.current.timer)
      refresh.current = { timer: 0, list: false }
    },
    [canSubscribe]
  )

  const { reconnectingWarningVisible } = useConversationEvents(
    canSubscribe ? id : undefined,
    (event) => {
      if (!isLoginSessionCurrent(login)) return
      const scope = getConversationEventQueryRefreshScope(event)
      if (scope === "none") {
        if (event.type !== "item/completed") return
        const native = getNativeCodexPayload(event)
        if (native?.method !== "item/completed" || !native.local?.message_id)
          return
      }
      refresh.current.list ||= scope === "detail-and-list"
      if (refresh.current.timer) return
      refresh.current.timer = window.setTimeout(() => {
        const refreshList = refresh.current.list
        refresh.current = { timer: 0, list: false }
        if (!isLoginSessionCurrent(login)) return
        void queryClient.invalidateQueries({ queryKey: detailKey, exact: true })
        if (refreshList) {
          void queryClient.invalidateQueries({
            queryKey: [...cloudKey, "list"],
          })
        }
      }, cloudEventRefreshDelayMs)
    },
    latest?.last_event_id,
    undefined,
    {
      executionTarget: "cloud",
      onAccessDenied: () => {
        window.clearTimeout(refresh.current.timer)
        refresh.current = { timer: 0, list: false }
        setPreviewTarget(null)
        setRailOpen(false)
        setStreamAccessDenied(true)
      },
    }
  )

  const files = useMemo(
    () =>
      (latest?.files ?? (latest ? getConversationFiles(latest) : [])).filter(
        (file) =>
          file.kind === "artifact" &&
          file.download_available &&
          desktopCloudConversationIdSchema.safeParse(file.id).success
      ),
    [latest]
  )
  const pages = history.data?.pages
  const ordered = useMemo(() => {
    const messages = new Map<
      string,
      NonNullable<Conversation["messages"]>[number]
    >()
    const currentScope = pages?.[0]?.history?.scope_id
    for (const page of pages?.toReversed() ?? []) {
      if (page.history?.scope_id !== currentScope) continue
      for (const message of page.messages ?? [])
        messages.set(message.id, message)
    }
    return [...messages.values()].sort(
      (a, b) =>
        (a.sequence_no ?? Number.MAX_SAFE_INTEGER) -
        (b.sequence_no ?? Number.MAX_SAFE_INTEGER)
    )
  }, [pages])
  const preview = previewTarget
    ? files.find(
        (file) =>
          file.id === previewTarget.id && isPreviewableConversationFile(file)
      )
    : undefined
  const previewInRail =
    wide && previewTarget?.open === true && preview !== undefined
  const railVisible = wide && files.length > 0 && (railOpen || previewInRail)
  const railView = previewInRail ? "preview" : railVisible ? "list" : "closed"
  const focusFallback = useCallback(
    () => artifactEntry.current ?? openWebButton.current,
    []
  )

  // When a refresh removes a file, leave the modal mounted for focus
  // restoration. The inline viewer restores focus before the next paint.
  if (previewTarget?.open && !preview) {
    setPreviewTarget(wide ? null : { ...previewTarget, open: false })
  }

  useLayoutEffect(() => {
    const resolveFocus = focusAfterPanelChange.current
    focusAfterPanelChange.current = null
    const active = document.activeElement
    const hidFocusedRail =
      previousRailView.current !== "closed" &&
      railView === "closed" &&
      !previewTarget?.open &&
      (active === document.body || rail.current?.contains(active))
    const lostInlinePreview =
      previousRailView.current === "preview" && wide && !preview
    if (resolveFocus) {
      resolveFocus()?.focus()
    } else if (lostInlinePreview || hidFocusedRail) {
      focusFallback()?.focus()
    }
    previousRailView.current = railView
  }, [focusFallback, preview, previewTarget, railView, wide])

  const openArtifactPreview = (
    file: ConversationFile,
    event: MouseEvent<HTMLButtonElement>,
    fromRail: boolean
  ) => {
    if (wide) setRailOpen(true)
    setPreviewTarget({
      id: file.id,
      trigger: event.currentTarget,
      fromRail,
      open: true,
    })
  }
  const closeRail = () => {
    const target = previewTarget
    focusAfterPanelChange.current = () =>
      target && !target.fromRail && target.trigger.isConnected
        ? target.trigger
        : focusFallback()
    setPreviewTarget(null)
    setRailOpen(false)
  }
  const backToRail = () => {
    const target = previewTarget
    focusAfterPanelChange.current = () => {
      if (!target?.fromRail) return railHeading.current
      return (
        rail.current?.querySelector<HTMLButtonElement>(
          `button[data-artifact-preview-id="${target.id}"]`
        ) ?? railHeading.current
      )
    }
    setPreviewTarget(null)
    setRailOpen(true)
  }
  const save = async (
    file: ConversationFile
  ): Promise<CloudSaveReceipt | null> => {
    if (saving.current || !isLoginSessionCurrent(login)) return null
    saving.current = true
    setSavePending(true)
    try {
      return await saveDesktopCloudArtifact(id, file.id, file.name)
    } catch {
      if (isLoginSessionCurrent(login))
        notify.error(t("desktopWorkbench.saveFailed"))
      return null
    } finally {
      saving.current = false
      setSavePending(false)
    }
  }
  const notifySaved = (saved: CloudSaveReceipt) =>
    notifyArtifactSaved(
      <span className="wrap-anywhere">
        {t("taskArtifacts.saved", { name: saved.name })}
      </span>,
      saved.handle,
      login
    )
  const saveFromList = async (file: ConversationFile) => {
    const saved = await save(file)
    if (saved) notifySaved(saved)
  }
  const openInWeb = async () => {
    if (!latest || !isLoginSessionCurrent(login)) return
    try {
      const application = desktopCloudConversationIdSchema.safeParse(
        latest.application?.id
      ).success
        ? latest.application
        : undefined
      await openDesktopExternal(
        new URL(conversationPath({ id, application }), getPublicAppOrigin())
          .href
      )
    } catch {
      if (isLoginSessionCurrent(login))
        notify.error(t("desktopWorkbench.openFailed"))
    }
  }

  if (history.isPending || (latest && !history.isFetchedAfterMount))
    return <LoadingState fill />
  if (!latest || detailUnavailable) {
    return (
      <div className="p-4">
        <ErrorState
          message={t("desktopWorkbench.cloudUnavailable")}
          onRetry={() =>
            void history.refetch().then((result) => {
              if (result.isSuccess && isLoginSessionCurrent(login))
                setStreamAccessDenied(false)
            })
          }
        />
      </div>
    )
  }

  return (
    <>
      <header
        data-slot="desktop-workbench-task-titlebar"
        className="shrink-0 border-b border-(--app-workbench-divider) bg-(--app-workbench-canvas)"
      >
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 flex-[1_1_12rem] flex-col gap-1">
            <h1
              title={latest.title}
              className="line-clamp-2 max-w-full text-base leading-snug font-semibold tracking-[-0.01em] wrap-anywhere"
            >
              {latest.title}
            </h1>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <CloudIcon className="size-3.5 shrink-0" aria-hidden="true" />
                {t("desktopWorkbench.cloud")}
              </span>
              {latest.execution_status && (
                <Badge variant="secondary" role="status">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-1.5 rounded-full bg-muted-foreground",
                      latest.execution_status === "running" &&
                        "bg-link-foreground",
                      latest.execution_status === "completed" && "bg-success",
                      latest.execution_status === "failed" && "bg-destructive"
                    )}
                  />
                  {t(`statuses.${latest.execution_status}`)}
                </Badge>
              )}
            </div>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {files.length > 0 && (
              <Button
                ref={artifactEntry}
                type="button"
                variant="ghost"
                size="sm"
                className="h-auto min-h-8 max-w-full whitespace-normal"
                aria-controls={
                  wide
                    ? "desktop-cloud-artifact-rail"
                    : "desktop-cloud-artifacts"
                }
                aria-expanded={wide ? railVisible : undefined}
                onClick={() => {
                  if (wide) {
                    if (railVisible) closeRail()
                    else {
                      focusAfterPanelChange.current = () => railHeading.current
                      setRailOpen(true)
                    }
                    return
                  }
                  const heading = artifactHeading.current
                  heading?.scrollIntoView({
                    behavior: "instant",
                    block: "start",
                  })
                  heading?.focus({ preventScroll: true })
                }}
              >
                <FilesIcon data-icon="inline-start" aria-hidden="true" />
                {t("desktopWorkbench.artifacts")}
                <span
                  aria-hidden="true"
                  className="rounded-md bg-(--app-control-surface) px-1.5 text-xs text-muted-foreground tabular-nums"
                >
                  {files.length.toLocaleString(i18n.resolvedLanguage)}
                </span>
              </Button>
            )}
            <Button
              ref={openWebButton}
              type="button"
              data-slot="desktop-workbench-open-web"
              variant="outline"
              size="sm"
              className="h-auto min-h-8 max-w-full whitespace-normal"
              onClick={() => void openInWeb()}
            >
              <ExternalLinkIcon data-icon="inline-start" aria-hidden="true" />
              {t("desktopWorkbench.openInWeb")}
            </Button>
          </div>
        </div>
      </header>
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col">
          <div
            data-slot="desktop-cloud-transcript"
            className="min-h-0 flex-1 overflow-auto overscroll-contain"
          >
            <div className="mx-auto flex w-full max-w-[calc(var(--app-reading-width)+4rem)] flex-col gap-7 px-5 py-8 sm:px-7 lg:px-8">
              {history.hasNextPage && (
                <WorkbenchLoadMore
                  pending={history.isFetching}
                  failed={history.isFetchNextPageError}
                  onClick={() =>
                    void history.fetchNextPage({ cancelRefetch: false })
                  }
                />
              )}
              {ordered.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {t("desktopWorkbench.noMessages")}
                </p>
              )}
              {ordered.map((message) => (
                <WorkbenchMessage
                  key={message.id}
                  label={t(`desktopWorkbench.role.${message.role}`)}
                  text={getConversationMessageDisplayText(message)}
                  fromUser={message.role === "user"}
                />
              ))}
              {files.length > 0 && (
                <section
                  id="desktop-cloud-artifacts"
                  data-slot="desktop-cloud-artifacts"
                  className="grid gap-3 border-t border-(--app-divider) pt-5"
                  aria-labelledby="desktop-cloud-artifacts-heading"
                >
                  <h2
                    ref={artifactHeading}
                    id="desktop-cloud-artifacts-heading"
                    tabIndex={-1}
                    className="w-fit scroll-mt-4 rounded-sm text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
                  >
                    {t("desktopWorkbench.artifacts")}
                  </h2>
                  <CloudArtifactList
                    files={files}
                    opensDialog={!wide}
                    savePending={savePending}
                    onPreview={(file, event) =>
                      openArtifactPreview(file, event, false)
                    }
                    onSave={(file) => void saveFromList(file)}
                  />
                </section>
              )}
            </div>
          </div>
          <footer
            data-slot="desktop-cloud-footer"
            className="h-14 shrink-0 border-t border-(--app-workbench-divider) bg-(--app-workbench-canvas) text-xs text-muted-foreground"
          >
            <div className="mx-auto flex h-full w-full max-w-[calc(var(--app-reading-width)+4rem)] items-center gap-x-3 px-5 sm:px-7 lg:px-8">
              <p className="line-clamp-2 min-w-0 flex-1">
                {t("desktopWorkbench.cloudReadOnly")}
              </p>
              {reconnectingWarningVisible && (
                <p role="status" className="shrink-0">
                  {t("conversation.reconnecting")}
                </p>
              )}
            </div>
          </footer>
        </div>
        <section
          ref={rail}
          id="desktop-cloud-artifact-rail"
          data-slot="desktop-cloud-artifact-rail"
          aria-label={t("desktopWorkbench.artifacts")}
          className={cn(
            "min-h-0 min-w-0 shrink-0 flex-col border-s border-(--app-workbench-divider) bg-(--app-workbench-sidebar)",
            railVisible ? "flex" : "hidden",
            previewInRail ? "w-[min(51%,44rem)]" : "w-[min(36%,22rem)]"
          )}
          hidden={!railVisible}
        >
          {railVisible && (
            <div
              className={cn(
                "min-h-0 flex-1 flex-col",
                previewInRail ? "hidden" : "flex"
              )}
              hidden={previewInRail}
            >
              <div className="flex min-h-14 shrink-0 items-center gap-2 border-b border-(--app-workbench-divider) px-3.5">
                <h2
                  ref={railHeading}
                  tabIndex={-1}
                  className="min-w-0 flex-1 rounded-sm font-semibold wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
                >
                  {t("desktopWorkbench.artifacts")}
                </h2>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("desktopWorkbench.closeArtifacts")}
                  title={t("desktopWorkbench.closeArtifacts")}
                  onClick={closeRail}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              </div>
              <div className="min-h-0 flex-1 overflow-auto overscroll-contain p-3">
                <CloudArtifactList
                  files={files}
                  savePending={savePending}
                  onPreview={(file, event) =>
                    openArtifactPreview(file, event, true)
                  }
                  onSave={(file) => void saveFromList(file)}
                />
              </div>
            </div>
          )}
          {previewTarget && (previewInRail || !wide) && (
            <CloudArtifactPreview
              key={previewTarget.id}
              id={id}
              file={preview}
              login={login}
              inline={previewInRail}
              open={previewTarget.open}
              onBack={backToRail}
              onClose={
                previewInRail
                  ? closeRail
                  : () => setPreviewTarget({ ...previewTarget, open: false })
              }
              onClosed={() =>
                setPreviewTarget((current) => (current?.open ? current : null))
              }
              finalFocus={() =>
                !previewTarget.fromRail && previewTarget.trigger.isConnected
                  ? previewTarget.trigger
                  : (focusFallback() ?? false)
              }
              save={save}
              savePending={savePending}
              notifySaved={notifySaved}
            />
          )}
        </section>
      </div>
    </>
  )
}

function CloudArtifactList({
  files,
  opensDialog,
  savePending,
  onPreview,
  onSave,
}: {
  files: readonly ConversationFile[]
  opensDialog?: boolean
  savePending: boolean
  onPreview: (
    file: ConversationFile,
    event: MouseEvent<HTMLButtonElement>
  ) => void
  onSave: (file: ConversationFile) => void
}) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"
  return (
    <ul className="grid gap-1.5">
      {files.map((file) => {
        const details = (
          <>
            <span className="grid size-8 shrink-0 place-items-center rounded-md bg-(--app-control-surface)">
              <FileTypeIcon
                filename={file.name}
                mimeType={file.mime_type}
                className="size-5"
              />
            </span>
            <span className="min-w-0 leading-snug">
              <span className="block truncate font-medium">{file.name}</span>
              {file.size != null && (
                <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                  {formatFileSize(file.size, language)}
                </span>
              )}
            </span>
          </>
        )
        const saveLabel = t("desktopWorkbench.saveFile", { name: file.name })
        return (
          <li
            key={file.id}
            className="flex min-w-0 items-center gap-1 rounded-lg border border-(--app-divider) bg-card py-0.5 pe-1.5"
          >
            {isPreviewableConversationFile(file) ? (
              <Button
                type="button"
                variant="ghost"
                className="h-auto min-h-11 min-w-0 flex-1 justify-start gap-2.5 px-2 text-start"
                aria-haspopup={opensDialog ? "dialog" : undefined}
                aria-label={t("desktopWorkbench.previewFile", {
                  name: file.name,
                })}
                data-artifact-preview-id={file.id}
                title={file.name}
                onClick={(event) => onPreview(file, event)}
              >
                {details}
              </Button>
            ) : (
              <div
                className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 px-2"
                title={file.name}
              >
                {details}
              </div>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={saveLabel}
              title={saveLabel}
              disabled={savePending}
              onClick={() => onSave(file)}
            >
              <DownloadIcon aria-hidden="true" />
            </Button>
          </li>
        )
      })}
    </ul>
  )
}

class CloudPreviewBoundary extends Component<
  { children: ReactNode; fallback: ReactNode },
  { failed: boolean }
> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

function CloudArtifactPreview({
  id,
  file,
  login,
  inline,
  open,
  onBack,
  onClose,
  onClosed,
  finalFocus,
  save,
  savePending,
  notifySaved,
}: {
  id: string
  file: ConversationFile | undefined
  login: LoginSessionBoundary
  inline: boolean
  open: boolean
  onBack: () => void
  onClose: () => void
  onClosed: () => void
  finalFocus: () => HTMLButtonElement | false
  save: (file: ConversationFile) => Promise<CloudSaveReceipt | null>
  savePending: boolean
  notifySaved: (saved: CloudSaveReceipt) => void
}) {
  const { t } = useTranslation()
  const popup = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const saveButton = useRef<HTMLButtonElement>(null)
  const [feedback, setFeedback] = useState<{
    saved: CloudSaveReceipt
    offer?: ReturnType<typeof createArtifactFinderOffer>
    revealFailed?: boolean
  } | null>(null)
  const offer = feedback?.offer
  useEffect(() => () => offer?.release(), [open, offer])
  useLayoutEffect(() => {
    if (inline) backButton.current?.focus()
  }, [inline])
  const saveFromPreview = async (file: ConversationFile) => {
    const saved = await save(file)
    if (!saved) return
    if (
      !popup.current?.hasAttribute("data-open") ||
      !isLoginSessionCurrent(login)
    ) {
      notifySaved(saved)
      return
    }
    const nextOffer = saved.handle
      ? createArtifactFinderOffer(
          saved.handle,
          login,
          () =>
            setFeedback((current) =>
              current?.saved === saved ? { saved } : current
            ),
          () => {
            if (popup.current?.hasAttribute("data-open"))
              setFeedback((current) =>
                current?.saved === saved
                  ? { saved, revealFailed: true }
                  : current
              )
          }
        )
      : undefined
    offer?.release()
    setFeedback({ saved, offer: nextOffer })
  }
  const loadContent = useCallback(
    (candidate: ConversationFile, signal: AbortSignal) =>
      forWorkbenchLogin(login, async () => {
        const blob = await downloadApiFile(
          `/conversations/${id}/files/${candidate.id}/content`,
          { execution_target: "cloud" },
          signal
        )
        return new Uint8Array(await blob.arrayBuffer())
      }),
    [id, login]
  )
  const loadSource = useCallback(
    (candidate: ConversationFile, signal: AbortSignal) =>
      forWorkbenchLogin(login, async () => {
        const source = await getTaskArtifactPreviewLink(
          { id: candidate.id, conversation_id: id },
          signal,
          { executionTarget: "cloud", loginSessionBoundary: login }
        )
        return { url: source.url, expiresAt: source.expires_at }
      }),
    [id, login]
  )
  const loadHtml = useCallback(
    (candidate: ConversationFile, signal: AbortSignal, sessionId?: string) =>
      forWorkbenchLogin(login, () =>
        openHtmlPreview(id, candidate.id, signal, sessionId, {
          executionTarget: "cloud",
          loginSessionBoundary: login,
        })
      ),
    [id, login]
  )
  const previewStatus = (content: ReactNode) => (
    <div className="flex min-h-0 flex-col">
      {!inline && (
        <div className="truncate border-b border-border px-4 py-3 font-medium">
          {file?.name}
        </div>
      )}
      <div className="grid min-h-0 flex-1 place-items-center p-4">
        {content}
      </div>
    </div>
  )
  const viewer = (
    <div
      className={cn(
        "relative isolate grid min-h-0 min-w-0 [&_.office-preview-pane]:min-w-0! [&_.office-preview-pane]:border-s-0!",
        inline &&
          "[&_.office-preview-file-tab]:hidden [&_.office-preview-header]:justify-end"
      )}
    >
      {file && (
        <CloudPreviewBoundary
          fallback={previewStatus(
            <ErrorState message={t("filePreview.contentUnavailable")} />
          )}
        >
          <Suspense
            fallback={previewStatus(
              <LoadingState label={t("officePreview.loading")} />
            )}
          >
            <ConversationFilePreview
              file={file}
              animateEntrance={false}
              loadContent={loadContent}
              loadPreviewSource={loadSource}
              loadHtmlPreview={loadHtml}
            />
          </Suspense>
        </CloudPreviewBoundary>
      )}
    </div>
  )
  const saveButtonElement = file && (
    <Button
      ref={saveButton}
      type="button"
      variant="outline"
      size="sm"
      disabled={savePending}
      onClick={() => void saveFromPreview(file)}
    >
      {t("desktopWorkbench.saveAs")}
    </Button>
  )
  const saveFeedback = (
    <div className="me-auto flex min-w-0 flex-wrap items-center gap-2">
      <p role="status" className="min-w-0 text-sm wrap-anywhere">
        {feedback &&
          (feedback.revealFailed
            ? t("taskArtifacts.revealFailed")
            : t("taskArtifacts.saved", { name: feedback.saved.name }))}
      </p>
      {offer && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={savePending}
          onClick={() => {
            saveButton.current?.focus()
            offer.reveal()
          }}
        >
          {t("taskArtifacts.showInFinder")}
        </Button>
      )}
    </div>
  )

  if (inline) {
    return (
      <div
        ref={popup}
        data-open=""
        data-slot="desktop-cloud-inline-preview"
        className="grid min-h-0 min-w-0 flex-1 grid-rows-[auto_minmax(0,1fr)] bg-(--app-canvas)"
        onKeyDown={(event) => {
          if (
            event.key === "Escape" &&
            !event.defaultPrevented &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault()
            onBack()
          }
        }}
      >
        <header className="flex min-w-0 flex-wrap items-center gap-1.5 border-b border-(--app-divider) px-3 py-2">
          <Button
            ref={backButton}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("desktopWorkbench.backToArtifacts")}
            title={t("desktopWorkbench.backToArtifacts")}
            onClick={onBack}
          >
            <ArrowLeftIcon aria-hidden="true" />
          </Button>
          <h2
            className="min-w-0 flex-[1_1_7rem] truncate text-sm font-semibold"
            title={file?.name}
          >
            {file?.name}
          </h2>
          {saveButtonElement}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("officePreview.close")}
            title={t("officePreview.close")}
            onClick={onClose}
          >
            <XIcon aria-hidden="true" />
          </Button>
          <div className="basis-full" hidden={!feedback}>
            {saveFeedback}
          </div>
        </header>
        {viewer}
      </div>
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose()
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) onClosed()
      }}
    >
      <DialogContent
        ref={popup}
        showCloseButton={false}
        initialFocus={closeButton}
        // After a resize, the inline preview already owns focus.
        finalFocus={() =>
          open && artifactRailMatches() ? false : finalFocus()
        }
        className="h-[calc(100dvh-2rem)] grid-rows-[minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-[min(64rem,calc(100%-2rem))]"
      >
        <DialogTitle className="sr-only">
          {file?.name ?? t("filePreview.contentUnavailable")}
        </DialogTitle>
        {viewer}
        <div className="flex flex-wrap justify-end gap-2 border-t border-border bg-card px-4 py-2.5">
          {saveFeedback}
          {saveButtonElement}
          <DialogClose
            ref={closeButton}
            aria-label={t("officePreview.close")}
            render={<Button type="button" variant="ghost" size="sm" />}
          >
            {t("common.close")}
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  )
}
