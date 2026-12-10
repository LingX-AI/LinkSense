import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type ReactNode,
  type Ref,
} from "react"
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual"
import {
  ArrowDownIcon,
  PlusIcon,
  ScanSearchIcon,
  ArrowUpIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleDotIcon,
  CircleIcon,
  Code2Icon,
  ChevronDownIcon,
  FileTextIcon,
  FilesIcon,
  FolderOpenIcon,
  FolderSearchIcon,
  FolderTreeIcon,
  PaperclipIcon,
  LaptopIcon,
  ShieldCheckIcon,
  SquareIcon,
  TerminalIcon,
  XIcon,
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { HeaderIcon } from "@/components/ui/header-icon-button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import {
  ActionTooltipContent,
  Tooltip,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { ConversationModelSelector } from "@/features/conversations/conversation-model-selector"
import type { ConversationThreadNavigation } from "@/features/conversations/conversation-message-list"
import { useConversationScroll } from "@/features/conversations/use-conversation-scroll"
import {
  composerSendShortcuts,
  matchesComposerSendShortcut,
} from "@/lib/composer-send-shortcut"
import { createRandomUuid } from "@/lib/random-uuid"
import { cn } from "@/lib/utils"
import { normalizeLanguage } from "@/i18n"
import { formatFileSize } from "@/i18n/date"

import {
  LocalArtifactPreview,
  localArtifactDockWidth,
  type LocalArtifactPreviewActions,
  type LocalArtifactTarget,
} from "./local-artifact-preview"
import {
  localCodex,
  localCodexApprovalPolicySchema,
  localImageMimeTypes,
  maxLocalImageBytes,
  maxLocalImagesTotalBytes,
  type LocalCodexFileChange,
  type LocalCodexImage,
  type LocalCodexPendingSubmission,
  type LocalCodexPlan,
  type LocalCodexTurn,
  type LocalWorkspace,
} from "./local-codex-bridge"
import { LocalComputerStatus } from "./local-computer-status"
import { recordDesktopTranscriptItemCount } from "./desktop-performance"
import { LocalFileChangeReview, LocalUnifiedDiff } from "./local-diff"
import { localFileLabel } from "./local-file-label"
import { LocalFileBrowser, type FileSearchMode } from "./local-file-browser"
import { hasLocalFileDiff } from "./local-file-change"
import { LocalTaskApprovals, LocalTaskQuestions } from "./local-task-actions"
import { LocalRecentFiles, LocalTaskFolder } from "./local-task-folder"
import { LocalTaskOverview } from "./local-task-overview"
import { visibleLocalTurns } from "./local-live-turns"
import { desktopLocalPath } from "./paths"
import { useDesktopModelPreference } from "./use-desktop-model-preference"
import type { LocalCodexWorkbench } from "./use-local-codex"
import { WorkbenchLoadMore, WorkbenchMessage } from "./workbench-parts"
import { useDesktopTaskSession } from "./workbench-session"

const maxPromptBytes = 128 * 1024
const maxLocalImages = 4
const maxRecentTaskFiles = 8
const localTranscriptVirtualizationThreshold = 30
const localTranscriptItemsPerRow = 8
const localTranscriptStaticItemLimit = 64
const localTaskOverviewQuery = "(min-width: 1120px)"
const approvalModeCopy = {
  "on-request": {
    label: "desktopWorkbench.approvalPolicyLabel",
    description: "desktopWorkbench.approvalPolicyDescription",
  },
  never: {
    label: "desktopWorkbench.approvalSandboxLabel",
    description: "desktopWorkbench.approvalSandboxDescription",
  },
} as const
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

function taskOverviewMatches() {
  return window.matchMedia(localTaskOverviewQuery).matches
}

type Selection = { model: string; effort: ReasoningEffort }
type LocalImageDraft = LocalCodexImage & { previewUrl: string }
type RecentTaskFile = Pick<LocalArtifactTarget, "path" | "change">

function taskFileKey(path: string, cwd: string) {
  // Browsing produces relative paths. Codex changes can use absolute paths.
  const root = cwd.replaceAll("\\", "/").replace(/\/+$/u, "")
  const normalized = path.replaceAll("\\", "/")
  return normalized.startsWith(`${root}/`)
    ? normalized.slice(root.length + 1)
    : normalized
}

export function LocalTask({
  threadId,
  codex,
  login,
  readOnly,
  settingsOpen,
  executionPicker,
  draft,
  onDraftChange,
  submission,
  onSubmissionUncertain,
  onSubmissionResolved,
}: {
  threadId: string | undefined
  codex: LocalCodexWorkbench
  login: LoginSessionBoundary
  readOnly: boolean
  settingsOpen: boolean
  executionPicker?: ReactNode
  draft: string
  onDraftChange: (value: string) => void
  submission?: LocalCodexPendingSubmission
  onSubmissionUncertain: (submission: LocalCodexPendingSubmission) => void
  onSubmissionResolved: () => void
}) {
  const { t, i18n } = useTranslation()
  const productName = useProductName()
  const { user } = useAuth()
  const navigate = useNavigate()
  const cache = useQueryClient()
  const { approvalPolicies, setApprovalPolicies, sendShortcut, artifactRecovery } =
    useDesktopTaskSession()
  const shortcut = sendShortcut ?? "modifier-enter"
  const approvalModeId = useId()
  const approvalKey = threadId ?? "new"
  const approvalPolicy = approvalPolicies[approvalKey] ?? "on-request"
  const approvalLabel = t(approvalModeCopy[approvalPolicy].label)
  const { inRuntime } = codex
  const inRuntimeRef = useRef(inRuntime)
  const mounted = useRef(false)
  const scroll = useRef<HTMLDivElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const overviewPanel = useRef<HTMLElement>(null)
  const overviewHeading = useRef<HTMLHeadingElement>(null)
  const overviewToggle = useRef<HTMLButtonElement>(null)
  const filesToggle = useRef<HTMLButtonElement>(null)
  const folderToggle = useRef<HTMLButtonElement>(null)
  const previewFolderToggle = useRef<HTMLButtonElement>(null)
  const focusTaskFolder = useRef(false)
  const fileBrowserReturnFocus = useRef<HTMLElement | null>(null)
  const artifactPreview = useRef<LocalArtifactPreviewActions>(null)
  const artifactOpenId = useRef(0)
  const pickingArtifact = useRef(false)
  const focusOverview = useRef(false)
  const composerInput = useRef<HTMLTextAreaElement>(null)
  const lastStarter = useRef<string>(undefined)
  const imageInput = useRef<HTMLInputElement>(null)
  const imagesRef = useRef<LocalImageDraft[]>([])
  const importingImages = useRef(false)
  const dragDepth = useRef(0)
  const transcriptNavigation = useRef<ConversationThreadNavigation>(null)
  const {
    scrollContainerRef,
    contentRef,
    showScrollToBottom,
    scrollToBottom,
    scrollToElement,
    pauseAutoFollow,
  } = useConversationScroll(threadId ?? "", {
    navigationRef: transcriptNavigation,
  })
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
  const reviewing = useRef(false)
  const reconciling = useRef(false)
  const lastAutomaticReconciliation = useRef<string | undefined>(undefined)
  const resolvedSubmission = useRef<string | undefined>(undefined)
  const [workspace, setWorkspace] = useState<LocalWorkspace>()
  const [selection, setSelection] = useState<Selection>()
  const [error, setError] = useState<
    | "submitFailed"
    | "steerFailed"
    | "workspaceFailed"
    | "stopFailed"
    | "submitRetrySafe"
    | "imageFailed"
    | LocalImageError
    | "imageModelUnsupported"
    | "reviewFailed"
  >()
  const [pickerPending, setPickerPending] = useState(false)
  const [imagesPending, setImagesPending] = useState(false)
  const [images, setImages] = useState<LocalImageDraft[]>([])
  const [draggingImages, setDraggingImages] = useState(false)
  const [reviewPending, setReviewPending] = useState(false)
  const [checkingSubmission, setCheckingSubmission] = useState(false)
  const [stoppedTurnId, setStoppedTurnId] = useState<string>()
  const [artifact, setArtifact] = useState<LocalArtifactTarget | undefined>(
    () => {
      if (readOnly) return
      const recovered = artifactRecovery.get()
      if (!recovered || recovered.threadId !== threadId) return
      return {
        openId: 0,
        path: recovered.path,
        change: recovered.change,
        trigger: null,
        docked: false,
      }
    }
  )
  const [recentFiles, setRecentFiles] = useState<RecentTaskFile[]>(() =>
    artifact ? [{ path: artifact.path, change: artifact.change }] : []
  )
  const [folderOpen, setFolderOpen] = useState(false)
  const [folderDirectory, setFolderDirectory] = useState("")
  const onTaskFolderMount = useCallback((heading: HTMLHeadingElement) => {
    if (!focusTaskFolder.current) return
    focusTaskFolder.current = false
    heading.focus({ preventScroll: true })
  }, [])
  const [artifactPickerPending, setArtifactPickerPending] = useState(false)
  const [fileSearchMode, setFileSearchMode] = useState<FileSearchMode>()
  const [overviewOpen, setOverviewOpen] = useState(false)
  const subscribeToTaskOverview = useCallback((listener: () => void) => {
    const media = window.matchMedia(localTaskOverviewQuery)
    const onChange = () => {
      focusOverview.current ||= Boolean(
        overviewPanel.current?.contains(document.activeElement)
      )
      listener()
    }
    media.addEventListener("change", onChange)
    return () => media.removeEventListener("change", onChange)
  }, [])
  const taskOverviewWide = useSyncExternalStore(
    subscribeToTaskOverview,
    taskOverviewMatches,
    () => false
  )
  const overviewExpanded = overviewOpen && !(taskOverviewWide && artifact)
  useLayoutEffect(() => {
    if (!focusOverview.current) return
    focusOverview.current = false
    const heading = overviewHeading.current
    if (!heading) {
      overviewToggle.current?.focus({ preventScroll: true })
      return
    }
    if (!taskOverviewWide) scrollToElement(heading)
    heading.focus({ preventScroll: true })
  }, [overviewExpanded, taskOverviewWide, scrollToElement])
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      for (const image of imagesRef.current) {
        revokeLocalImagePreview(image.previewUrl)
        void inRuntimeRef
          .current(() => localCodex.removeImage(image.id))
          .catch(() => undefined)
      }
      imagesRef.current = []
    }
  }, [])
  useEffect(() => {
    inRuntimeRef.current = inRuntime
  }, [inRuntime])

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
  const cwd = thread.data?.cwd
  const activeFileKey = cwd && artifact ? taskFileKey(artifact.path, cwd) : undefined
  const openArtifact = useCallback(
    (path: string, trigger: HTMLElement | null, change?: LocalCodexFileChange, line?: number) => {
      if (!cwd) return
      const fileKey = taskFileKey(path, cwd)
      if (!change && fileKey === activeFileKey) {
        if (line !== undefined) artifactPreview.current?.showLine(line)
        return
      }
      if (change && fileKey === activeFileKey) {
        artifactPreview.current?.showDiff()
        return
      }
      const open = () => {
        if (!mounted.current || !isLoginSessionCurrent(login)) return
        const fromDockedOverview = taskOverviewWide && overviewPanel.current?.contains(trigger)
        const knownChange = change ?? recentFiles.find((file) => taskFileKey(file.path, cwd) === fileKey)?.change
        if (taskOverviewWide) setOverviewOpen(false)
        setRecentFiles((files) => [
          { path, change: knownChange },
          ...files.filter((file) => taskFileKey(file.path, cwd) !== fileKey),
        ].slice(0, maxRecentTaskFiles))
        setArtifact({
          openId: ++artifactOpenId.current,
          path,
          trigger: fromDockedOverview ? (overviewToggle.current ?? trigger) : trigger,
          docked: (viewport.current?.clientWidth ?? 0) >= localArtifactDockWidth,
          change: knownChange,
          preferFile: change === undefined,
          line,
        })
      }
      const preview = artifactPreview.current
      if (preview) preview.guardTransition(open)
      else open()
    },
    [activeFileKey, cwd, login, recentFiles, taskOverviewWide]
  )
  const openFileBrowser = (
    trigger: HTMLElement | null,
    mode: FileSearchMode = "name"
  ) => {
    if (fileSearchMode) return
    fileBrowserReturnFocus.current = trigger ?? filesToggle.current
    setFileSearchMode(mode)
  }
  const onOpenFilesShortcut = useEffectEvent((mode: FileSearchMode) => {
    const active = document.activeElement
    const modal = active?.closest('[role="dialog"], [role="alertdialog"]')
    if (fileSearchMode) return true
    if (modal && modal.getAttribute("data-slot") !== "desktop-local-artifact-preview")
      return false
    openFileBrowser(
      active instanceof HTMLElement && active !== document.body ? active : null,
      mode
    )
    return true
  })
  const canBrowseFiles = Boolean(thread.data && !settingsOpen)
  useEffect(() => {
    if (!canBrowseFiles) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.altKey ||
        event.metaKey === event.ctrlKey
      ) return
      const key = event.key.toLowerCase()
      if (event.shiftKey ? key !== "f" : key !== "p") return
      if (onOpenFilesShortcut(event.shiftKey ? "contents" : "name"))
        event.preventDefault()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [canBrowseFiles])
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
  const pickArtifact = async (trigger: HTMLButtonElement) => {
    if (!thread.data || pickingArtifact.current) return
    pickingArtifact.current = true
    setArtifactPickerPending(true)
    try {
      const path = await inRuntime(() => localCodex.pickArtifact(thread.data.id))
      if (path && mounted.current && isLoginSessionCurrent(login)) openArtifact(path, trigger)
    } catch {
      if (mounted.current && isLoginSessionCurrent(login))
        notify.error(t("desktopWorkbench.editor.openFailed"))
    } finally {
      pickingArtifact.current = false
      if (mounted.current) setArtifactPickerPending(false)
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
  useEffect(() => {
    recordDesktopTranscriptItemCount(
      turns.reduce((count, turn) => count + turn.items.length, 0)
    )
  }, [turns])
  const livePlans = useMemo(
    () =>
      new Map(
        codex.live
          .filter((entry) => entry.threadId === threadId && entry.plan)
          .map((entry) => [entry.turn.id, entry.plan] as const)
      ),
    [codex.live, threadId]
  )
  const completedChanges = useMemo(() => {
    const changes = new Map<string, LocalCodexFileChange>()
    for (const turn of turns) {
      for (const item of turn.items) {
        if (item.kind !== "fileChange" || item.status !== "completed") continue
        const projected =
          item.changes ??
          (item.paths ?? []).map((path): LocalCodexFileChange => ({
            path,
            kind: "update",
          }))
        for (const change of projected)
          changes.set(change.movePath ?? change.path, change)
      }
    }
    return [...changes.values()]
  }, [turns])
  const changesTruncated = turns.some((turn) =>
    turn.items.some(
      (item) =>
        item.kind === "fileChange" &&
        item.status === "completed" &&
        item.truncated
    )
  )
  const activeTurn = useMemo(
    () => turns.findLast((turn) => turn.status === "inProgress"),
    [turns]
  )
  const latest = turns.at(-1)
  const submissionObserved = Boolean(
    submission &&
    turns.some((turn) =>
      turn.items.some(
        (item) =>
          item.kind === "user" &&
          item.clientUserMessageId === submission.clientUserMessageId
      )
    )
  )
  const composerError = submission ? "submitUncertain" : error
  const computerTurn = activeTurn ?? latest
  const tokenUsage = codex.live.findLast(
    (entry) => entry.threadId === threadId && entry.tokenUsage
  )?.tokenUsage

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
  const selectedModel = modelPreference?.models.find(
    (model) => model.id === modelId
  )
  const imageModelUnsupported =
    images.length > 0 && selectedModel?.supports_image_input !== true
  const modelUnavailable =
    Boolean(previousModel) && modelPreference !== undefined && !modelId
  const selectModel = useCallback((model: string, effort: ReasoningEffort) => {
    setSelection({ model, effort })
  }, [])
  const busy =
    codex.submitting ||
    Boolean(submission) ||
    (!activeTurn && thread.data?.status === "active") ||
    pickerPending ||
    imagesPending ||
    reviewPending
  const approvalModeDisabled = busy || Boolean(activeTurn)
  const oversized = new TextEncoder().encode(draft).length > maxPromptBytes
  const hasInput = Boolean(draft.trim() || images.length > 0)
  const canSteer = Boolean(
    !readOnly &&
    threadId &&
    activeTurn &&
    hasInput &&
    !oversized &&
    !imageModelUnsupported &&
    !codex.submitting &&
    !imagesPending &&
    !submission
  )
  const canStartTurn = Boolean(
    !readOnly &&
    modelPreference?.configured &&
    !preference.isError &&
    !preference.isFetching &&
    modelId &&
    effort &&
    hasInput &&
    !oversized &&
    !imageModelUnsupported &&
    !busy &&
    (threadId ? thread.isSuccess && history.isSuccess : workspace)
  )
  const canSubmit = activeTurn ? canSteer : canStartTurn
  const hasReviewableChanges =
    completedChanges.length > 0 || thread.data?.gitDirty === true
  const canReview = Boolean(
    threadId &&
    thread.data &&
    hasReviewableChanges &&
    modelId &&
    !readOnly &&
    !activeTurn &&
    !busy
  )
  const imageInputDisabled =
    readOnly ||
    codex.submitting ||
    imagesPending ||
    images.length >= maxLocalImages ||
    selectedModel?.supports_image_input !== true

  const reconcileSubmission = useCallback(async () => {
    if (!submission || reconciling.current) return
    const { threadId: submittedThreadId, clientUserMessageId } = submission
    reconciling.current = true
    setCheckingSubmission(true)
    try {
      const result = await inRuntime(() =>
        localCodex.reconcileSubmission(submittedThreadId, clientUserMessageId)
      )
      if (
        !mounted.current ||
        !isLoginSessionCurrent(login) ||
        resolvedSubmission.current === clientUserMessageId
      )
        return
      if (result.state === "accepted") {
        resolvedSubmission.current = clientUserMessageId
        onSubmissionResolved()
        onDraftChange("")
        setError(undefined)
        if (!threadId) {
          setApprovalPolicies((current) => {
            if (!("new" in current)) return current
            const next = { ...current }
            delete next.new
            return next
          })
          await navigate(`${desktopLocalPath}/${submittedThreadId}`)
          return
        }
        await Promise.all([
          cache.invalidateQueries({ queryKey: threadKey }),
          cache.invalidateQueries({
            queryKey: [...codex.activeKey, "list"],
          }),
        ])
        scrollToBottom()
      } else if (result.state === "notFound") {
        resolvedSubmission.current = clientUserMessageId
        onSubmissionResolved()
        setError("submitRetrySafe")
      }
    } catch {
      // A failed history check leaves the submission unresolved.
    } finally {
      reconciling.current = false
      if (mounted.current) setCheckingSubmission(false)
    }
  }, [
    cache,
    codex.activeKey,
    inRuntime,
    login,
    navigate,
    onDraftChange,
    onSubmissionResolved,
    scrollToBottom,
    setApprovalPolicies,
    submission,
    threadId,
    threadKey,
  ])

  useEffect(() => {
    if (
      !submission ||
      resolvedSubmission.current === submission.clientUserMessageId
    )
      return
    if (submissionObserved) {
      resolvedSubmission.current = submission.clientUserMessageId
      onSubmissionResolved()
      onDraftChange("")
      void cache.invalidateQueries({ queryKey: threadKey }).finally(() => {
        if (mounted.current && isLoginSessionCurrent(login)) setError(undefined)
      })
      return
    }
    const key = `${codex.runtimeId ?? ""}:${submission.clientUserMessageId}`
    if (
      !codex.runtimeId ||
      checkingSubmission ||
      lastAutomaticReconciliation.current === key
    )
      return
    lastAutomaticReconciliation.current = key
    void reconcileSubmission()
  }, [
    cache,
    checkingSubmission,
    codex.runtimeId,
    login,
    onDraftChange,
    onSubmissionResolved,
    reconcileSubmission,
    submission,
    submissionObserved,
    threadKey,
  ])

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
  const releaseImages = (removeNative: boolean) => {
    const current = imagesRef.current
    imagesRef.current = []
    setImages([])
    for (const image of current) {
      revokeLocalImagePreview(image.previewUrl)
      if (removeNative)
        void inRuntime(() => localCodex.removeImage(image.id)).catch(
          () => undefined
        )
    }
  }
  const addImages = async (files: readonly File[]) => {
    if (
      readOnly ||
      codex.submitting ||
      importingImages.current ||
      files.length === 0
    )
      return
    if (selectedModel?.supports_image_input !== true) {
      setError("imageModelUnsupported")
      return
    }
    if (imagesRef.current.length + files.length > maxLocalImages) {
      setError("imageLimit")
      return
    }
    if (
      files.some(
        (file) =>
          file.size === 0 ||
          file.size > maxLocalImageBytes ||
          (file.type !== "" &&
            !localImageMimeTypes.includes(
              file.type as (typeof localImageMimeTypes)[number]
            ))
      )
    ) {
      setError(
        files.some((file) => file.size > maxLocalImageBytes)
          ? "imageTooLarge"
          : "imageInvalid"
      )
      return
    }
    let totalBytes = imagesRef.current.reduce(
      (sum, image) => sum + image.size,
      0
    )
    const sourceBytes = files.reduce(
      (sum, file) =>
        // Native import can change the size of GIFs and files with an unknown format.
        file.type === "image/gif" || !file.type ? sum : sum + file.size,
      0
    )
    if (totalBytes + sourceBytes > maxLocalImagesTotalBytes) {
      setError("imagesTooLarge")
      return
    }
    importingImages.current = true
    setImagesPending(true)
    setError(undefined)
    const imported: LocalImageDraft[] = []
    try {
      for (const file of files) {
        const { base64, previewUrl } = await readLocalImage(file)
        try {
          const image = await inRuntime(() =>
            localCodex.importImage(file.name, file.type, base64)
          )
          totalBytes += image.size
          if (totalBytes > maxLocalImagesTotalBytes) {
            revokeLocalImagePreview(previewUrl)
            await inRuntime(() => localCodex.removeImage(image.id)).catch(
              () => undefined
            )
            if (mounted.current) setError("imagesTooLarge")
            break
          }
          imported.push({ ...image, previewUrl })
        } catch (error) {
          revokeLocalImagePreview(previewUrl)
          throw error
        }
      }
    } catch (error) {
      if (mounted.current) setError(localImageError(error) ?? "imageFailed")
    } finally {
      importingImages.current = false
      if (mounted.current) {
        imagesRef.current = [...imagesRef.current, ...imported]
        setImages(imagesRef.current)
        setImagesPending(false)
      } else {
        for (const image of imported) {
          revokeLocalImagePreview(image.previewUrl)
          void inRuntime(() => localCodex.removeImage(image.id)).catch(
            () => undefined
          )
        }
      }
    }
  }
  const removeImage = (image: LocalImageDraft) => {
    imagesRef.current = imagesRef.current.filter(
      (candidate) => candidate.id !== image.id
    )
    setImages(imagesRef.current)
    if (error === "imagesTooLarge") setError(undefined)
    revokeLocalImagePreview(image.previewUrl)
    void inRuntime(() => localCodex.removeImage(image.id)).catch(() => {
      if (mounted.current && isLoginSessionCurrent(login))
        setError("imageFailed")
    })
  }
  const droppedImages = (event: DragEvent<HTMLFormElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return
    event.preventDefault()
    event.stopPropagation()
    dragDepth.current = 0
    setDraggingImages(false)
    void addImages(Array.from(event.dataTransfer.files))
  }
  const pastedImages = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.files).filter((file) =>
      file.type.startsWith("image/")
    )
    if (files.length === 0) return
    event.preventDefault()
    void addImages(files)
  }
  const reviewChanges = () => {
    if (!threadId || !modelId || !canReview || reviewing.current) return
    reviewing.current = true
    setReviewPending(true)
    setError(undefined)
    void codex.submit(async () => {
      try {
        const turn = await inRuntime(() => localCodex.review(threadId, modelId))
        codex.turnAccepted(threadId, turn)
        if (mounted.current) scrollToBottom()
      } catch {
        if (mounted.current && isLoginSessionCurrent(login))
          setError("reviewFailed")
      } finally {
        reviewing.current = false
        if (mounted.current) setReviewPending(false)
      }
    })
  }
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit || importingImages.current) return
    const prompt = draft.trim()
    const imageIds = imagesRef.current.map((image) => image.id)
    setError(undefined)
    void codex.submit(async () => {
      try {
        const clientUserMessageId = createRandomUuid()
        if (threadId && activeTurn) {
          const result = await codex.submitInRuntime(() =>
            localCodex.steer(
              threadId,
              activeTurn.id,
              prompt,
              clientUserMessageId,
              imageIds
            )
          )
          if (result.state === "uncertain") onSubmissionUncertain(result)
          else onDraftChange("")
          if (mounted.current) {
            if (result.state === "accepted") scrollToBottom()
            releaseImages(false)
          }
        } else if (threadId && modelId && effort) {
          const result = await codex.submitInRuntime(() =>
            localCodex.continue(
              threadId,
              modelId,
              effort,
              prompt,
              clientUserMessageId,
              imageIds,
              approvalPolicy
            )
          )
          if (result.state === "uncertain") onSubmissionUncertain(result)
          else {
            if (!result.turn) throw new Error("LOCAL_CODEX_TURN_MISSING")
            codex.turnAccepted(threadId, result.turn)
            onDraftChange("")
          }
          if (mounted.current) {
            if (result.state === "accepted") scrollToBottom()
            releaseImages(false)
          }
        } else if (workspace && modelId && effort) {
          const result = await codex.submitInRuntime(() =>
            localCodex.start(
              workspace.id,
              modelId,
              effort,
              prompt,
              clientUserMessageId,
              imageIds,
              approvalPolicy
            )
          )
          setApprovalPolicies((current) => {
            const next = { ...current, [result.threadId]: approvalPolicy }
            if (result.state === "accepted") delete next.new
            return next
          })
          if (result.state === "uncertain") {
            onSubmissionUncertain(result)
            if (mounted.current) releaseImages(false)
            return
          }
          const { thread: resultThread, turn } = result
          if (!resultThread || !turn)
            throw new Error("LOCAL_CODEX_TURN_MISSING")
          cache.setQueryData(
            [...codex.activeKey, "thread", resultThread.id],
            resultThread
          )
          codex.turnAccepted(resultThread.id, turn, true)
          onDraftChange("")
          if (mounted.current && isLoginSessionCurrent(login)) {
            releaseImages(false)
            await navigate(`${desktopLocalPath}/${resultThread.id}`)
          } else {
            void cache.invalidateQueries({
              queryKey: [...codex.activeKey, "list"],
            })
          }
        }
      } catch (error) {
        if (mounted.current && isLoginSessionCurrent(login)) {
          void cache.invalidateQueries({
            queryKey: [...codex.activeKey, "list"],
          })
          if (threadId) void cache.invalidateQueries({ queryKey: threadKey })
          setError(
            localImageError(error) ??
              (activeTurn ? "steerFailed" : "submitFailed")
          )
        }
      }
    })
  }
  const stop = useCallback(async () => {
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
  }, [activeTurn, inRuntime, login, stoppedTurnId, threadId])
  useEffect(() => {
    if (!activeTurn || readOnly || settingsOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key !== "."
      )
        return
      event.preventDefault()
      void stop()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [activeTurn, readOnly, settingsOpen, stop])

  const title = thread.data?.title || t("conversation.untitled")
  const workspaceLabel = cwd ? localFileLabel(cwd) : workspace?.name
  const collapseTaskFolder = (trigger = previewFolderToggle.current ?? folderToggle.current) => {
    setFolderOpen(false)
    trigger?.focus({ preventScroll: true })
  }
  const toggleTaskFolder = (trigger: HTMLButtonElement) => {
    if (folderOpen) collapseTaskFolder(trigger)
    else {
      focusTaskFolder.current = true
      setFolderOpen(true)
    }
  }
  const folderToggleButton = (inPreview: boolean) => (
    <Button
      ref={inPreview ? previewFolderToggle : folderToggle}
      type="button"
      variant="ghost"
      size="icon-sm"
      data-slot="desktop-workbench-task-folder-toggle"
      aria-label={t("desktopWorkbench.files.explorer")}
      aria-controls={folderOpen ? "desktop-local-task-folder" : undefined}
      aria-expanded={folderOpen}
      title={t("desktopWorkbench.files.explorer")}
      className={inPreview ? "motion-reduce:transition-none" : "size-9 motion-reduce:transition-none"}
      onClick={(event) => toggleTaskFolder(event.currentTarget)}
    >
      <FolderTreeIcon className="size-4" aria-hidden="true" />
    </Button>
  )
  const taskFolder = folderOpen && thread.data && (
    <LocalTaskFolder
      threadId={thread.data.id}
      runtimeKey={codex.activeKey}
      folderName={workspaceLabel ?? thread.data.cwd}
      directory={folderDirectory}
      activePath={activeFileKey}
      inRuntime={inRuntime}
      onMount={onTaskFolderMount}
      onDirectoryChange={setFolderDirectory}
      onOpenFile={(path, trigger) => {
        // The row can move into the preview or be replaced on a file switch.
        openArtifact(path, folderToggle.current ?? artifact?.trigger ?? trigger)
      }}
      onClose={collapseTaskFolder}
    />
  )
  const recentFileSwitcher = cwd && recentFiles.length > (artifact ? 1 : 0) && (
    <LocalRecentFiles
      files={recentFiles.map(({ path }) => ({ path, label: taskFileKey(path, cwd) }))}
      activePath={artifact?.path}
      onOpen={(path, trigger) => {
        const file = recentFiles.find((file) => file.path === path)
        if (file) openArtifact(file.path, artifact?.trigger ?? trigger, file.change)
      }}
    />
  )
  const fileBrowser = fileSearchMode && thread.data && (
    <LocalFileBrowser
      threadId={thread.data.id}
      threadKey={threadKey}
      folderName={workspaceLabel ?? thread.data.cwd}
      initialMode={fileSearchMode}
      returnFocus={fileBrowserReturnFocus}
      inRuntime={inRuntime}
      onClose={(selection) => {
        setFileSearchMode(undefined)
        if (!selection) return
        const { path, line } = selection
        const opener = fileBrowserReturnFocus.current
        const trigger = opener?.closest('[data-slot="desktop-local-artifact-preview"]')
          ? artifact?.trigger ?? filesToggle.current
          : opener
        openArtifact(path, trigger, undefined, line)
      }}
    />
  )
  const runtime =
    codex.status.data?.state === "ready" ? codex.status.data : undefined
  const turnStatus = !readOnly
    ? activeTurn
      ? "running"
      : latest?.status
    : undefined
  const revealHistoryError = Boolean(
    threadId &&
    (thread.isError ||
      (!firstTurnInProgress &&
        history.isError &&
        !history.isFetchNextPageError))
  )

  const overviewTurn = activeTurn ?? latest
  const overviewDiff = overviewTurn?.diff
  // A saved turn can omit the aggregate. Its newest patch item still has the native bounds.
  const overviewPatch =
    overviewDiff === undefined
      ? overviewTurn?.items.findLast(
          (item) =>
            item.kind === "fileChange" &&
            item.status === "completed" &&
            item.changes?.some(hasLocalFileDiff)
        )
      : undefined
  const showOverview = Boolean(
    threadId &&
    (overviewExpanded ||
      (!taskOverviewWide &&
        thread.data &&
        (hasReviewableChanges || overviewDiff)))
  )
  const closeOverview = () => {
    setOverviewOpen(false)
    overviewToggle.current?.focus({ preventScroll: true })
  }
  const overview = showOverview && (
    <LocalTaskOverview
      docked={taskOverviewWide}
      expanded={overviewExpanded}
      panelRef={overviewPanel}
      headingRef={overviewHeading}
      thread={thread.data}
      runtime={runtime}
      plan={overviewTurn && livePlans.get(overviewTurn.id)}
      tokenUsage={tokenUsage}
      hasReviewableChanges={hasReviewableChanges}
      changes={completedChanges}
      patchChanges={overviewPatch?.changes}
      truncated={changesTruncated}
      diff={overviewDiff}
      diffTruncated={overviewTurn?.truncated}
      reviewDisabled={!canReview}
      reviewPending={reviewPending}
      artifactPickerPending={artifactPickerPending}
      onReview={reviewChanges}
      onPreview={openArtifact}
      onPick={(trigger) => void pickArtifact(trigger)}
      onReveal={(path) => void revealArtifact(path)}
      onClose={closeOverview}
    />
  )

  const content = (
    <>
      {threadId && (
        <>
          <header
            data-slot="desktop-workbench-task-titlebar"
            className="flex min-h-14 shrink-0 items-center border-b border-(--app-workbench-divider) bg-(--app-workbench-canvas) px-4 sm:px-6"
          >
            <div className="mx-auto grid w-full max-w-(--app-reading-width) grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 @min-[34rem]/local-task:grid-cols-[minmax(0,1fr)_minmax(0,3fr)_minmax(max-content,1fr)]">
              <div className="min-w-0 text-start @min-[34rem]/local-task:col-start-2 @min-[34rem]/local-task:text-center">
                <h1
                  className="truncate text-sm leading-4 font-semibold"
                  title={title}
                >
                  {title}
                </h1>
                {turnStatus && (
                  <div
                    role="status"
                    className={cn(
                      "mt-0.5 inline-flex min-w-0 items-center gap-1.5 text-xs leading-3 text-muted-foreground",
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
                  </div>
                )}
              </div>
              <div className="flex min-w-0 items-center justify-self-end gap-0.5 @min-[34rem]/local-task:col-start-3 @min-[34rem]/local-task:row-start-1">
                {thread.data && folderToggleButton(false)}
                {!artifact && recentFileSwitcher}
                {thread.data && (
                  <Button
                    ref={filesToggle}
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    data-slot="desktop-workbench-file-browser-toggle"
                    aria-label={t("desktopWorkbench.files.title")}
                    aria-haspopup="dialog"
                    aria-keyshortcuts="Meta+P Control+P"
                    title={t("desktopWorkbench.files.title")}
                    className="size-9 motion-reduce:transition-none"
                    onClick={(event) => openFileBrowser(event.currentTarget)}
                  >
                    <ScanSearchIcon className="size-4" aria-hidden="true" />
                  </Button>
                )}
                <Button
                ref={overviewToggle}
                type="button"
                variant="ghost"
                size="sm"
                data-slot="desktop-local-task-overview-toggle"
                aria-controls={
                  showOverview ? "desktop-local-task-overview" : undefined
                }
                aria-expanded={overviewExpanded}
                aria-label={t("desktopWorkbench.overview.title")}
                title={t("desktopWorkbench.overview.title")}
                className="size-9 max-w-full min-w-0 px-0 motion-reduce:transition-none @min-[38rem]/local-task:w-auto @min-[38rem]/local-task:px-2.5"
                onClick={() => {
                  if (overviewExpanded) closeOverview()
                  else {
                    const open = () => {
                      if (taskOverviewWide) setArtifact(undefined)
                      focusOverview.current = true
                      setOverviewOpen(true)
                    }
                    const preview = taskOverviewWide && artifactPreview.current
                    if (preview) preview.guardTransition(open)
                    else open()
                  }
                }}
              >
                <HeaderIcon name="overview" className="size-4" />
                <span className="hidden @min-[38rem]/local-task:inline">
                  {t("desktopWorkbench.overview.title")}
                </span>
              </Button>
              </div>
            </div>
          </header>
          {!artifact && taskFolder}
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
                <LocalTranscript
                  turns={turns}
                  plans={livePlans}
                  navigationRef={transcriptNavigation}
                  onOpenArtifact={thread.data ? openArtifact : undefined}
                />
                {!readOnly && threadId && (
                  <LocalTaskQuestions
                    threadId={threadId}
                    threadKey={threadKey}
                    codex={codex}
                    login={login}
                  />
                )}
                {!taskOverviewWide && overview}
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
              : "flex flex-1 flex-col overflow-auto overscroll-contain px-5 py-4 sm:px-8 [@media(min-height:42rem)]:py-8"
          )}
        >
          <div
            className={cn(
              "mx-auto grid w-full gap-3",
              threadId
                ? "max-w-(--app-reading-width) [@media(max-height:42rem)]:gap-1.5"
                : "my-auto max-w-[52rem] gap-4 @min-[42rem]/local-task:gap-5"
            )}
          >
            {!threadId && (
              <header className="mx-auto grid max-w-[36rem] justify-items-center gap-2 text-center">
                <span className="grid size-8 place-items-center rounded-xl bg-(--app-workbench-icon-surface) text-link-foreground @min-[42rem]/local-task:size-11">
                  <LaptopIcon
                    className="size-4.5 @min-[42rem]/local-task:size-5.5"
                    aria-hidden="true"
                  />
                </span>
                <h1 className="text-3xl leading-tight font-semibold tracking-tight text-balance @min-[42rem]/local-task:text-4xl">
                  {t("desktopWorkbench.homeTitle")}
                </h1>
                <p className="text-sm leading-relaxed text-pretty text-muted-foreground">
                  {t("desktopWorkbench.homeDescription")}
                </p>
              </header>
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
            {composerError && (
              <StatusBanner
                variant={
                  composerError === "submitUncertain"
                    ? "warning"
                    : composerError === "submitRetrySafe"
                      ? "info"
                      : "error"
                }
                actions={
                  composerError === "submitUncertain" &&
                  submission && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={checkingSubmission}
                      onClick={() => void reconcileSubmission()}
                    >
                      {checkingSubmission && (
                        <Spinner
                          data-icon="inline-start"
                          className="motion-reduce:animate-none"
                        />
                      )}
                      {t("desktopWorkbench.checkSubmission")}
                    </Button>
                  )
                }
              >
                {t(`desktopWorkbench.${composerError}`)}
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
              data-drag-active={draggingImages || undefined}
              aria-label={t("conversation.messageInput")}
              className={cn(
                "@container/local-composer grid min-w-0 gap-2.5 rounded-[1.65rem] border border-(--app-workbench-composer-border) bg-(--app-composer) p-3 shadow-[var(--app-workbench-composer-shadow)] transition-[border-color,box-shadow] duration-150 ease-out has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:ring-2 has-[textarea:focus-visible]:ring-ring/20 has-[textarea[aria-invalid=true]]:border-destructive motion-reduce:transition-none has-[textarea:focus-visible]:forced-colors:outline",
                threadId &&
                  "[@media(max-height:42rem)]:gap-1 [@media(max-height:42rem)]:p-2"
              )}
              onDragEnter={(event) => {
                if (!event.dataTransfer.types.includes("Files")) return
                event.preventDefault()
                dragDepth.current += 1
                setDraggingImages(true)
              }}
              onDragOver={(event) => {
                if (!event.dataTransfer.types.includes("Files")) return
                event.preventDefault()
                event.dataTransfer.dropEffect = "copy"
              }}
              onDragLeave={(event) => {
                if (!event.dataTransfer.types.includes("Files")) return
                event.preventDefault()
                dragDepth.current = Math.max(0, dragDepth.current - 1)
                if (dragDepth.current === 0) setDraggingImages(false)
              }}
              onDrop={droppedImages}
              onSubmit={submit}
            >
              {draggingImages && (
                <div
                  className="grid min-h-16 place-items-center rounded-2xl border border-dashed border-link-foreground bg-(--app-workbench-selected) px-4 text-center text-xs font-medium text-link-foreground"
                  role="status"
                >
                  {t("desktopWorkbench.images.drop")}
                </div>
              )}
              {images.length > 0 && (
                <ul
                  className="flex min-w-0 flex-wrap gap-2"
                  aria-label={t("desktopWorkbench.images.attached")}
                >
                  {images.map((image) => (
                    <li
                      key={image.id}
                      className="flex max-w-60 min-w-0 items-center gap-2 rounded-xl border border-divider bg-(--app-workbench-context-surface) p-1.5 pe-1"
                    >
                      <img
                        src={image.previewUrl}
                        alt=""
                        width={40}
                        height={40}
                        className="size-10 shrink-0 rounded-lg object-cover"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium">
                          {image.name}
                        </span>
                        <span className="block text-[11px] text-muted-foreground tabular-nums">
                          {formatFileSize(
                            image.size,
                            normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"
                          )}
                        </span>
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="size-8 shrink-0"
                        aria-label={t("desktopWorkbench.images.remove", {
                          name: image.name,
                        })}
                        disabled={codex.submitting || imagesPending}
                        onClick={() => removeImage(image)}
                      >
                        <XIcon aria-hidden="true" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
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
                readOnly={Boolean(submission)}
                onChange={(event) => {
                  lastStarter.current = undefined
                  onDraftChange(event.currentTarget.value)
                }}
                onPaste={pastedImages}
                onKeyDown={(event) => {
                  if (
                    matchesComposerSendShortcut(event.nativeEvent, shortcut)
                  ) {
                    event.preventDefault()
                    if (!event.repeat) event.currentTarget.form?.requestSubmit()
                  }
                }}
              />
              {oversized && (
                <p className="px-1 text-xs text-destructive-text" role="alert">
                  {t("desktopWorkbench.promptTooLong")}
                </p>
              )}
              {imageModelUnsupported && (
                <p className="px-1 text-xs text-destructive-text" role="alert">
                  {t("desktopWorkbench.imageModelUnsupported")}
                </p>
              )}
              {images.length > 0 && !imageModelUnsupported && (
                <p className="px-1 text-xs text-muted-foreground">
                  {t("desktopWorkbench.images.remoteNotice")}
                </p>
              )}
              {modelUnavailable &&
                preference.isSuccess &&
                !activeTurn &&
                !busy && (
                  <p
                    className="px-1 text-xs text-muted-foreground"
                    role="status"
                  >
                    {t("desktopWorkbench.modelUnavailable")}
                  </p>
                )}
              <div
                data-slot="desktop-local-composer-toolbar"
                className={cn(
                  "flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 px-0.5",
                  threadId &&
                    selectedModel &&
                    "@min-[23rem]/local-composer:flex-nowrap"
                )}
              >
                <div className="flex max-w-full min-w-0 flex-wrap items-center gap-0.5 @min-[23rem]/local-composer:flex-nowrap">
                  {executionPicker}
                  <Input
                    ref={imageInput}
                    type="file"
                    hidden
                    accept={localImageMimeTypes.join(",")}
                    multiple
                    disabled={imageInputDisabled}
                    aria-label={t("desktopWorkbench.images.add")}
                    onChange={(event) => {
                      void addImages(
                        Array.from(event.currentTarget.files ?? [])
                      )
                      event.currentTarget.value = ""
                    }}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="size-9 rounded-full motion-reduce:transition-none"
                    aria-label={t("desktopWorkbench.images.add")}
                    title={t(
                      selectedModel?.supports_image_input === true
                        ? "desktopWorkbench.images.add"
                        : "desktopWorkbench.imageModelUnsupported"
                    )}
                    disabled={imageInputDisabled}
                    aria-busy={imagesPending || undefined}
                    onClick={() => imageInput.current?.click()}
                  >
                    {imagesPending ? (
                      <Spinner className="motion-reduce:animate-none" />
                    ) : (
                      <PaperclipIcon aria-hidden="true" />
                    )}
                  </Button>
                  {!threadId ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className={cn(
                        "h-9 max-w-52 min-w-16 shrink rounded-full px-3 text-xs font-normal motion-reduce:transition-none",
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
                      data-slot="desktop-local-composer-folder"
                      className="inline-flex min-h-9 max-w-52 min-w-13 items-center gap-1.5 rounded-full bg-(--app-workbench-context-surface) px-3 text-xs text-muted-foreground"
                      title={cwd}
                    >
                      <FolderOpenIcon
                        className="size-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span className="truncate">{workspaceLabel}</span>
                    </span>
                  ) : null}
                  <DropdownMenu>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <DropdownMenuTrigger
                            render={
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                data-slot="desktop-local-approval-mode"
                                className="h-9 max-w-full min-w-9 shrink rounded-full px-3 text-xs font-normal motion-reduce:transition-none @max-[27rem]/local-composer:w-9 @max-[27rem]/local-composer:shrink-0 @max-[27rem]/local-composer:px-0"
                                aria-label={t(
                                  "desktopWorkbench.approvalPolicyControl",
                                  { mode: approvalLabel }
                                )}
                              />
                            }
                          />
                        }
                      >
                        <ShieldCheckIcon
                          data-icon="inline-start"
                          className="size-3.5"
                          aria-hidden="true"
                        />
                        <span className="truncate @max-[27rem]/local-composer:hidden">
                          {approvalLabel}
                        </span>
                        <ChevronDownIcon
                          data-icon="inline-end"
                          className="size-3 text-muted-foreground @max-[27rem]/local-composer:hidden"
                          aria-hidden="true"
                        />
                      </TooltipTrigger>
                      <ActionTooltipContent className="motion-reduce:animate-none">
                        {approvalLabel}
                      </ActionTooltipContent>
                    </Tooltip>
                    <DropdownMenuContent
                      side="top"
                      className="w-72 motion-reduce:animate-none"
                      aria-labelledby={`${approvalModeId}-label`}
                      aria-describedby={
                        approvalModeDisabled
                          ? `${approvalModeId}-locked`
                          : undefined
                      }
                    >
                      <DropdownMenuGroup>
                        <DropdownMenuLabel id={`${approvalModeId}-label`}>
                          {t("desktopWorkbench.approvalMode")}
                        </DropdownMenuLabel>
                        <DropdownMenuRadioGroup
                          value={approvalPolicy}
                          disabled={approvalModeDisabled}
                          onValueChange={(value: unknown) => {
                            const policy =
                              localCodexApprovalPolicySchema.safeParse(value)
                            if (!policy.success || approvalModeDisabled) return
                            setApprovalPolicies((current) => ({
                              ...current,
                              [approvalKey]: policy.data,
                            }))
                          }}
                        >
                          {localCodexApprovalPolicySchema.options.map(
                            (policy) => {
                              const label = t(approvalModeCopy[policy].label)
                              const descriptionId = `${approvalModeId}-${policy}`
                              return (
                                <DropdownMenuRadioItem
                                  key={policy}
                                  value={policy}
                                  label={label}
                                  aria-label={label}
                                  aria-describedby={descriptionId}
                                  closeOnClick
                                  className="min-h-10 items-start py-2"
                                >
                                  <span className="grid min-w-0 gap-0.5">
                                    <span>{label}</span>
                                    <span
                                      id={descriptionId}
                                      className="text-xs font-normal text-muted-foreground"
                                    >
                                      {t(approvalModeCopy[policy].description)}
                                    </span>
                                  </span>
                                </DropdownMenuRadioItem>
                              )
                            }
                          )}
                        </DropdownMenuRadioGroup>
                      </DropdownMenuGroup>
                      {approvalModeDisabled && (
                        <p
                          id={`${approvalModeId}-locked`}
                          className="px-2 py-1.5 text-xs text-muted-foreground"
                        >
                          {t("desktopWorkbench.approvalModeLocked")}
                        </p>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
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
                          title={t("conversation.chooseReasoningModel")}
                          size="sm"
                          className="max-w-full min-w-20 shrink rounded-full bg-(--app-workbench-context-surface) text-xs shadow-none motion-reduce:transition-none"
                        >
                          <SelectValue
                            className="min-w-0"
                            placeholder={
                              <span className="truncate">
                                {t("conversation.chooseReasoningModel")}
                              </span>
                            }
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
                        triggerTitle={selectedModel?.display_name}
                      />
                    )
                  ) : null}
                  {activeTurn && (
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
                      aria-keyshortcuts="Meta+. Control+."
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
                  )}
                  <Button
                    type="submit"
                    size="icon-lg"
                    className="size-10 rounded-full shadow-none motion-reduce:transition-none"
                    aria-label={t(
                      activeTurn
                        ? "desktopWorkbench.sendSteer"
                        : "conversation.send"
                    )}
                    aria-keyshortcuts={composerSendShortcuts[shortcut]}
                    title={t(
                      activeTurn
                        ? "desktopWorkbench.sendSteer"
                        : "conversation.send"
                    )}
                    aria-busy={codex.submitting || undefined}
                    disabled={!canSubmit}
                  >
                    {codex.submitting ? (
                      <Spinner className="motion-reduce:animate-none" />
                    ) : (
                      <ArrowUpIcon aria-hidden="true" />
                    )}
                  </Button>
                </div>
              </div>
            </form>
            {!threadId && (
              <p className="px-1 text-center text-xs leading-relaxed text-pretty text-muted-foreground">
                {t("desktopWorkbench.localInferenceNotice")}
              </p>
            )}
            {!threadId && (
              <section
                data-slot="desktop-local-starters"
                aria-labelledby="desktop-local-starters-heading"
                className="grid gap-2.5"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-0.5">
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
                      className="grid h-auto min-h-12 w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-2 rounded-xl border border-(--app-workbench-starter-border) bg-card px-3 py-2 text-start whitespace-normal hover:border-(--app-workbench-selected-border) hover:bg-(--app-workbench-hover) active:translate-y-0 active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 @min-[42rem]/local-task:min-h-28 @min-[42rem]/local-task:grid-cols-[1fr_auto] @min-[42rem]/local-task:content-start @min-[42rem]/local-task:gap-y-3 @min-[42rem]/local-task:p-3.5"
                      disabled={Boolean(submission) || codex.submitting}
                      onClick={() => {
                        const prompt = t(
                          `desktopWorkbench.starters.${key}.prompt`
                        )
                        if (!draft.trim() || draft === lastStarter.current) {
                          onDraftChange(prompt)
                        } else if (!draft.includes(prompt)) {
                          onDraftChange(`${draft}\n\n${prompt}`)
                        }
                        lastStarter.current = prompt
                        composerInput.current?.focus()
                      }}
                    >
                      <span
                        className={cn(
                          "grid size-8 place-items-center rounded-lg text-(--app-text) @min-[42rem]/local-task:size-9",
                          surface
                        )}
                      >
                        <Icon className="size-4" aria-hidden="true" />
                      </span>
                      <span className="grid min-w-0 gap-0.5 @min-[42rem]/local-task:col-span-2 @min-[42rem]/local-task:row-start-2">
                        <span className="text-sm font-semibold">
                          {t(`desktopWorkbench.starters.${key}.title`)}
                        </span>
                        <span className="text-xs leading-snug text-muted-foreground">
                          {t(`desktopWorkbench.starters.${key}.description`)}
                        </span>
                      </span>
                      <PlusIcon
                        className="size-4 text-muted-foreground @min-[42rem]/local-task:col-start-2 @min-[42rem]/local-task:row-start-1"
                        aria-hidden="true"
                      />
                    </Button>
                  ))}
                </div>
              </section>
            )}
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
      {taskOverviewWide && overview}
      {!artifact && fileBrowser}
      {artifact && thread.data && (
        <LocalArtifactPreview
          key={artifact.openId}
          ref={artifactPreview}
          target={artifact}
          thread={thread.data}
          login={login}
          threadKey={threadKey}
          inRuntime={inRuntime}
          viewport={viewport}
          transcript={scroll}
          readOnly={readOnly}
          fileBrowser={fileBrowser}
          taskFolder={taskFolder}
          fileNavigation={
            <>
              {folderToggleButton(true)}
              {recentFileSwitcher}
            </>
          }
          onBrowseFiles={openFileBrowser}
          onInsertPath={readOnly || submission || codex.submitting ? undefined : (path) => {
            const input = composerInput.current
            if (!input || input.disabled || input.readOnly) return null
            const prefix = input.value && !/\s$/u.test(input.value) ? " " : ""
            lastStarter.current = undefined
            onDraftChange(`${input.value}${prefix}${JSON.stringify(path)} `)
            return input
          }}
          onReveal={() => void revealArtifact(artifact.path)}
          onDismiss={() => setArtifact(undefined)}
        />
      )}
    </div>
  )
}

const LocalTranscript = memo(function LocalTranscript({
  turns,
  plans,
  navigationRef,
  onOpenArtifact,
}: {
  turns: readonly LocalCodexTurn[]
  plans: ReadonlyMap<string, LocalCodexPlan | undefined>
  navigationRef: Ref<ConversationThreadNavigation>
  onOpenArtifact?: (path: string, trigger: HTMLButtonElement, change?: LocalCodexFileChange) => void
}) {
  return turns.length > localTranscriptVirtualizationThreshold ||
    turns.reduce((count, turn) => count + turn.items.length, 0) >
      localTranscriptStaticItemLimit ||
    turns.some((turn) => turn.items.length > localTranscriptItemsPerRow) ? (
    <VirtualLocalTranscript
      turns={turns}
      plans={plans}
      navigationRef={navigationRef}
      onOpenArtifact={onOpenArtifact}
    />
  ) : (
    <StaticLocalTranscript
      turns={turns}
      plans={plans}
      navigationRef={navigationRef}
      onOpenArtifact={onOpenArtifact}
    />
  )
})

function StaticLocalTranscript({
  turns,
  plans,
  navigationRef,
  onOpenArtifact,
}: {
  turns: readonly LocalCodexTurn[]
  plans: ReadonlyMap<string, LocalCodexPlan | undefined>
  navigationRef: Ref<ConversationThreadNavigation>
  onOpenArtifact?: (path: string, trigger: HTMLButtonElement, change?: LocalCodexFileChange) => void
}) {
  useImperativeHandle(
    navigationRef,
    () => ({
      scrollToMessage: () => false,
      scrollToLatest: () => false,
      cancelScroll: () => {},
    }),
    []
  )
  return turns.map((turn) => (
    <LocalTurn key={turn.id} turn={turn} plan={plans.get(turn.id)} onOpenArtifact={onOpenArtifact} />
  ))
}

function VirtualLocalTranscript({
  turns,
  plans,
  navigationRef,
  onOpenArtifact,
}: {
  turns: readonly LocalCodexTurn[]
  plans: ReadonlyMap<string, LocalCodexPlan | undefined>
  navigationRef: Ref<ConversationThreadNavigation>
  onOpenArtifact?: (path: string, trigger: HTMLButtonElement, change?: LocalCodexFileChange) => void
}) {
  "use no memo"
  const host = useRef<HTMLDivElement>(null)
  const navigationRequest = useRef<
    { kind: "message" } | { kind: "latest"; behavior: ScrollBehavior } | null
  >(null)
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null)
  const [scrollMargin, setScrollMargin] = useState(0)
  const [retainedRowKey, setRetainedRowKey] = useState<string>()
  const rows = useMemo(
    () =>
      turns.flatMap((turn) => {
        const count = Math.max(
          1,
          Math.ceil(turn.items.length / localTranscriptItemsPerRow)
        )
        return Array.from({ length: count }, (_, index) => {
          const start = index * localTranscriptItemsPerRow
          return {
            key: JSON.stringify([turn.id, start ? turn.items[start].id : null]),
            turn,
            start,
            end: Math.min(
              start + localTranscriptItemsPerRow,
              turn.items.length
            ),
          }
        })
      }),
    [turns]
  )
  const retainedIndex = rows.findIndex((row) => row.key === retainedRowKey)
  const getItemKey = useCallback((index: number) => rows[index].key, [rows])
  const lastRowKey = rows.at(-1)?.key
  const virtualizer = useVirtualizer<HTMLElement, HTMLDivElement>({
    count: rows.length,
    getScrollElement: () => scrollElement,
    estimateSize: () => 280,
    getItemKey,
    overscan: 3,
    anchorTo: "end",
    scrollEndThreshold: -1,
    scrollMargin,
    directDomUpdates: true,
    directDomUpdatesMode: "position",
    useFlushSync: false,
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range)
      return retainedIndex < 0
        ? indexes
        : [...new Set([...indexes, retainedIndex])].sort((a, b) => a - b)
    },
  })
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (
    item,
    _delta,
    instance
  ) => item.end <= (instance.scrollOffset ?? 0)

  useLayoutEffect(() => {
    setScrollElement(
      host.current?.closest<HTMLElement>(
        '[data-slot="desktop-local-transcript"]'
      ) ?? null
    )
  }, [])
  useLayoutEffect(() => {
    const element = host.current
    if (!element || !scrollElement) return
    const updateMargin = () =>
      setScrollMargin(
        element.getBoundingClientRect().top -
          scrollElement.getBoundingClientRect().top +
          scrollElement.scrollTop
      )
    updateMargin()
    const observer = new ResizeObserver(updateMargin)
    observer.observe(scrollElement)
    if (scrollElement.firstElementChild)
      observer.observe(scrollElement.firstElementChild)
    return () => observer.disconnect()
  }, [scrollElement])
  useLayoutEffect(() => {
    if (
      !scrollElement ||
      !lastRowKey ||
      navigationRequest.current?.kind !== "latest"
    )
      return
    virtualizer.scrollToEnd({
      behavior: navigationRequest.current.behavior,
    })
    scrollElement.scrollTo({
      top: scrollElement.scrollHeight,
      behavior: navigationRequest.current.behavior,
    })
  }, [lastRowKey, scrollElement, rows.length, virtualizer])
  useImperativeHandle(
    navigationRef,
    () => ({
      scrollToMessage: (itemId) => {
        const index = rows.findIndex(({ turn, start, end }) =>
          turn.items.slice(start, end).some((item) => item.id === itemId)
        )
        if (index < 0) return false
        navigationRequest.current = { kind: "message" }
        virtualizer.scrollToIndex(index, {
          align: "start",
          behavior: "auto",
        })
        return true
      },
      scrollToLatest: (behavior) => {
        if (!scrollElement || rows.length === 0) return false
        navigationRequest.current = { kind: "latest", behavior }
        virtualizer.scrollToEnd({ behavior })
        scrollElement.scrollTo({ top: scrollElement.scrollHeight, behavior })
        return true
      },
      cancelScroll: () => {
        if (!scrollElement || !navigationRequest.current) return
        navigationRequest.current = null
        virtualizer.scrollToOffset(scrollElement.scrollTop, {
          behavior: "auto",
        })
      },
    }),
    [scrollElement, rows, virtualizer]
  )

  return (
    <div
      ref={host}
      data-slot="desktop-local-virtual-transcript"
      data-testid="desktop-local-virtual-transcript"
      className="relative w-full"
    >
      <div ref={virtualizer.containerRef} className="relative w-full">
        {virtualizer.getVirtualItems().map((virtualItem) => {
          const { key, turn, start, end } = rows[virtualItem.index]
          return (
            <div
              key={virtualItem.key}
              ref={virtualizer.measureElement}
              data-index={virtualItem.index}
              data-turn-id={turn.id}
              className={cn(
                "absolute top-0 left-0 w-full",
                end < turn.items.length
                  ? "pb-3"
                  : virtualItem.index < rows.length - 1 &&
                      "pb-7 [@media(max-height:42rem)]:pb-4"
              )}
              onFocusCapture={() => setRetainedRowKey(key)}
              onPointerDownCapture={() => setRetainedRowKey(key)}
            >
              <LocalTurn
                turn={turn}
                plan={start === 0 ? plans.get(turn.id) : undefined}
                onOpenArtifact={onOpenArtifact}
                start={start}
                end={end}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}

const LocalTurn = memo(function LocalTurn({
  turn,
  plan,
  start = 0,
  end = turn.items.length,
  onOpenArtifact,
}: {
  turn: LocalCodexTurn
  plan?: LocalCodexPlan
  start?: number
  end?: number
  onOpenArtifact?: (path: string, trigger: HTMLButtonElement, change?: LocalCodexFileChange) => void
}) {
  const { t } = useTranslation()
  const completedReview = turn.items.findLast(
    (item) => item.kind === "review" && item.status === "completed"
  )
  return (
    <div className="flex flex-col gap-3">
      {plan && (
        <LocalTurnPlan plan={plan} active={turn.status === "inProgress"} />
      )}
      {turn.items.slice(start, end).map((item) => {
        if (item.kind === "user" || item.kind === "assistant") {
          if (
            item.kind === "assistant" &&
            completedReview?.text &&
            item.text === completedReview.text
          )
            return null
          const text =
            item.kind === "user" && item.imageCount
              ? [
                  item.text,
                  t("desktopWorkbench.images.message", {
                    count: item.imageCount,
                  }),
                ]
                  .filter(Boolean)
                  .join("\n\n")
              : (item.text ?? "")
          return (
            <WorkbenchMessage
              key={item.id}
              label={t(`desktopWorkbench.role.${item.kind}`)}
              fromUser={item.kind === "user"}
              markdown={
                item.kind === "assistant" && turn.status !== "inProgress"
              }
              text={text}
            />
          )
        }
        if (item.kind === "review") {
          if (item.status === "completed") {
            return (
              <WorkbenchMessage
                key={item.id}
                label={t("desktopWorkbench.review.title")}
                markdown
                text={item.text || t("desktopWorkbench.review.completed")}
              />
            )
          }
          if (turn.status !== "inProgress" || completedReview) return null
          return (
            <div
              key={item.id}
              role="status"
              className="flex items-center gap-2 rounded-lg border border-divider bg-(--app-activity-surface) px-3 py-2.5 text-xs text-muted-foreground"
            >
              <Spinner className="size-3.5 motion-reduce:animate-none" />
              <ScanSearchIcon className="size-3.5" aria-hidden="true" />
              <span>{t("desktopWorkbench.review.running")}</span>
            </div>
          )
        }
        if (item.kind === "fileChange") {
          const status = item.status === "inProgress" ? "running" : item.status
          return (
            <Collapsible
              key={item.id}
              data-slot="desktop-local-file-change"
              className="min-w-0 rounded-lg border border-divider bg-(--app-activity-surface) text-xs"
            >
              <CollapsibleTrigger
                render={<Button variant="ghost" size="sm" />}
                className="group flex h-8 w-full min-w-0 justify-start gap-2 px-2.5 text-xs font-normal text-muted-foreground motion-reduce:transition-none"
              >
                <FilesIcon className="size-3.5" aria-hidden="true" />
                <span className="truncate">
                  {t("desktopWorkbench.fileChanges")}
                </span>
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
              {((item.changes?.length ?? 0) > 0 ||
                (item.paths?.length ?? 0) > 0) && (
                <CollapsibleContent keepMounted={false}>
                  <div className="border-t border-divider p-2.5">
                    {(item.changes?.length ?? 0) > 0 ? (
                      <LocalFileChangeReview
                        changes={item.changes ?? []}
                        truncated={item.truncated}
                        onOpenArtifact={item.status === "completed" ? onOpenArtifact : undefined}
                      />
                    ) : (
                      <ul className="grid gap-1 font-mono wrap-anywhere">
                        {item.paths?.map((path) => (
                          <li key={path}>{localFileLabel(path)}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </CollapsibleContent>
              )}
            </Collapsible>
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
            <CollapsibleContent keepMounted={false}>
              <pre className="max-h-64 overflow-auto border-t border-divider px-3 py-2.5 wrap-anywhere whitespace-pre-wrap">
                {[item.text, item.output].filter(Boolean).join("\n\n")}
              </pre>
              {item.truncated && (
                <p className="border-t border-divider px-3 py-2 text-xs text-muted-foreground">
                  {t("desktopWorkbench.commandOutputTruncated")}
                </p>
              )}
            </CollapsibleContent>
          </Collapsible>
        )
      })}
      {end === turn.items.length &&
        turn.diff &&
        !turn.items.some(
          (item) =>
            item.kind === "fileChange" && (item.changes?.length ?? 0) > 0
        ) && <LocalUnifiedDiff diff={turn.diff} truncated={turn.truncated} />}
      {end !== turn.items.length ? null : turn.status === "failed" &&
        turn.errorCode ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2.5 text-xs leading-relaxed text-destructive-text"
        >
          <CircleAlertIcon
            className="mt-0.5 size-3.5 shrink-0"
            aria-hidden="true"
          />
          <p>{t(`desktopWorkbench.turnError.${turn.errorCode}`)}</p>
        </div>
      ) : (
        (turn.status === "failed" || turn.status === "interrupted") && (
          <p role="status" className="text-xs text-muted-foreground">
            {t(`desktopWorkbench.turnStatus.${turn.status}`)}
          </p>
        )
      )}
    </div>
  )
})

function LocalTurnPlan({
  plan,
  active,
}: {
  plan: LocalCodexPlan
  active: boolean
}) {
  const { t } = useTranslation()
  if (plan.steps.length === 0 && !plan.explanation) return null
  const completed = plan.steps.filter(
    (step) => step.status === "completed"
  ).length
  const summary = t("desktopWorkbench.plan.summary", {
    completed,
    total: plan.steps.length,
  })
  const body = (
    <div className="grid gap-2 border-t border-divider px-3 py-2.5">
      {plan.explanation && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          {plan.explanation}
        </p>
      )}
      {plan.steps.length > 0 && (
        <ol className="grid gap-1.5">
          {plan.steps.map((step, index) => {
            const Icon =
              step.status === "completed"
                ? CheckIcon
                : step.status === "inProgress"
                  ? CircleDotIcon
                  : CircleIcon
            return (
              <li
                key={`${index}:${step.step}`}
                className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2 text-xs"
              >
                <Icon
                  className="mt-0.5 size-3.5 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="wrap-anywhere">{step.step}</span>
                <span className="text-[11px] text-muted-foreground">
                  {t(`desktopWorkbench.plan.status.${step.status}`)}
                </span>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
  if (active) {
    return (
      <section
        data-slot="desktop-local-plan"
        data-state="active"
        aria-label={t("desktopWorkbench.plan.title")}
        className="min-w-0 rounded-xl border border-divider bg-(--app-activity-surface)"
      >
        <div className="flex min-h-9 min-w-0 items-center gap-2 px-3 text-xs">
          <CircleDotIcon
            className="size-3.5 shrink-0 text-link-foreground"
            aria-hidden="true"
          />
          <span className="font-medium">
            {t("desktopWorkbench.plan.title")}
          </span>
          <span className="ms-auto text-muted-foreground">{summary}</span>
        </div>
        {body}
      </section>
    )
  }
  return (
    <Collapsible
      data-slot="desktop-local-plan"
      data-state="completed"
      className="min-w-0 rounded-xl border border-divider bg-(--app-activity-surface)"
    >
      <CollapsibleTrigger
        render={<Button variant="ghost" size="sm" />}
        className="group flex h-9 w-full min-w-0 justify-start gap-2 px-3 text-xs font-normal motion-reduce:transition-none"
      >
        <CheckIcon
          className="size-3.5 shrink-0 text-success"
          aria-hidden="true"
        />
        <span className="font-medium">{t("desktopWorkbench.plan.title")}</span>
        <span className="ms-auto text-muted-foreground">{summary}</span>
        <ChevronDownIcon
          className="size-3.5 text-muted-foreground transition-transform group-data-panel-open:rotate-180 motion-reduce:transition-none"
          aria-hidden="true"
        />
      </CollapsibleTrigger>
      <CollapsibleContent keepMounted={false}>{body}</CollapsibleContent>
    </Collapsible>
  )
}

function readLocalImage(
  file: File
): Promise<{ base64: string; previewUrl: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener("error", () =>
      reject(reader.error ?? new Error("LOCAL_IMAGE_READ_FAILED"))
    )
    reader.addEventListener("load", () => {
      if (typeof reader.result !== "string") {
        reject(new Error("LOCAL_IMAGE_READ_FAILED"))
        return
      }
      const separator = reader.result.indexOf(",")
      if (separator < 0) {
        reject(new Error("LOCAL_IMAGE_READ_FAILED"))
        return
      }
      const previewUrl =
        typeof URL.createObjectURL === "function"
          ? URL.createObjectURL(file)
          : reader.result
      resolve({
        base64: reader.result.slice(separator + 1),
        previewUrl,
      })
    })
    reader.readAsDataURL(file)
  })
}

function revokeLocalImagePreview(previewUrl: string) {
  if (
    previewUrl.startsWith("blob:") &&
    typeof URL.revokeObjectURL === "function"
  )
    URL.revokeObjectURL(previewUrl)
}

type LocalImageError =
  | "imageInvalid"
  | "imageTooLarge"
  | "imageDimensions"
  | "imageLimit"
  | "imagesTooLarge"

function localImageError(error: unknown): LocalImageError | undefined {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes("DESKTOP_CODEX_IMAGES_TOO_LARGE"))
    return "imagesTooLarge"
  if (message.includes("DESKTOP_CODEX_IMAGE_TOO_LARGE")) return "imageTooLarge"
  if (message.includes("DESKTOP_CODEX_IMAGE_DIMENSIONS"))
    return "imageDimensions"
  if (message.includes("DESKTOP_CODEX_IMAGE_LIMIT")) return "imageLimit"
  if (message.includes("DESKTOP_CODEX_IMAGE_INVALID")) return "imageInvalid"
}
