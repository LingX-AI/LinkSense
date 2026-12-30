import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react"
import {
  ChevronRightIcon,
  CircleAlertIcon,
  BookOpenIcon,
  FileIcon,
  FileInputIcon,
  GoalIcon,
  Link2Icon,
  LightbulbIcon,
  LoaderCircleIcon,
  PaperclipIcon,
  SquareIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"

import type {
  Application,
  CapabilitySummary,
  ConversationFile,
} from "@/api/contracts"
import { useProductName } from "@/app/product-branding"
import { StatusBanner } from "@/components/feedback/status-banner"
import {
  isVoiceInputDemoEnabled,
  useVoiceInputDemo,
} from "@/features/conversations/use-voice-input-demo"
import { VoiceNotConfiguredHint } from "@/features/conversations/voice-not-configured-hint"
import {
  isMeaninglessTemporaryUploadPath,
  maximumConversationReferences,
  type ModelPreference,
  type ReasoningEffort,
} from "@linksense/shared"
import { CapabilityIcon } from "@/components/capabilities/capability-icon"
import { FileTypeIcon } from "@/components/media/file-type-icon"
import { Button } from "@/components/ui/button"
import { DesignIcon } from "@/components/ui/design-icon"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command"
import { Input } from "@/components/ui/input"
import { FieldDescription } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import { ConversationComposerInput } from "@/features/conversations/conversation-composer-input"
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card"
import {
  ActionTooltipContent,
  Tooltip,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { ConversationAttachmentPreviews } from "@/features/conversations/conversation-attachment-previews"
import { ConversationAttachmentUploadPreview } from "@/features/conversations/conversation-attachment-upload-preview"
import { ConversationAttachmentOverflow } from "@/features/conversations/conversation-attachment-overflow"
import { ReferenceFilePopover } from "@/features/conversations/reference-file-popover"
import {
  TaskReferencePicker,
  type TaskReference,
} from "./task-reference-picker"
import type { ReferenceableFile } from "@/features/conversations/reference-file-api"
import { capabilityPresentation } from "@/features/capabilities/built-in-presentation"
import {
  canSelectConversationCapability,
  withRequiredConversationCapabilities,
  orderConversationSkills,
} from "@/features/conversations/conversation-capability-selection"
import { ConversationModelSelector } from "@/features/conversations/conversation-model-selector"
import type {
  ConversationContextBreakdown,
  ConversationModelContextUsage,
} from "@/features/conversations/conversation-context-usage"
import {
  ConversationSkillCommandMenu,
  ConversationTaskReferenceCommandMenu,
  ConversationSlashCommandMenu,
  type ConversationSlashCommandPanel,
} from "@/features/conversations/conversation-slash-command-menu"
import {
  findConversationSkillCommandTrigger,
  findConversationTaskReferenceTrigger,
  findConversationSlashCommandTrigger,
  isConversationContextCompactionCommand,
  isConversationContextCompactionPrefix,
  matchesSlashCommand,
  removeConversationSkillCommandTrigger,
  removeConversationTaskReferenceTrigger,
  removeConversationSlashCommandTrigger,
  taskSlashCommands,
} from "@/features/conversations/conversation-slash-command"
import { ConversationComposerUrlHighlightLayer } from "@/features/conversations/conversation-composer-url-highlight-layer"
import {
  getConversationComposerInputSegments,
  getConversationComposerPastedUrlLocks,
  insertSpaceAfterPastedUrl,
  limitConversationComposerUrlSegments,
  shiftConversationComposerUrlLocks,
  type ConversationComposerUrlLock,
} from "@/features/conversations/conversation-composer-url-highlighting"
import {
  isPreviewableConversationImage,
  isPreviewableImageMimeType,
} from "@/features/conversations/conversation-attachment-preview-utils"
import type {
  KnowledgeBase,
  KnowledgeSearchCapability,
} from "@/features/knowledge-bases/knowledge-base-contracts"
import { isKnowledgeBaseAvailableForTurn } from "@/features/knowledge-bases/knowledge-base-utils"
import { getKnowledgeSearchUnavailableDescriptionKey } from "@/features/knowledge-bases/knowledge-search-status"
import {
  createPastedTextAttachment,
  shouldConvertPastedTextToAttachment,
} from "@/features/conversations/pasted-text-file"
import {
  useVoiceTranscription,
  type VoiceInputFailure,
  type VoiceTranscriptionRequester,
} from "@/features/conversations/use-voice-transcription"
import type { VoiceTranscriptionAvailabilityState } from "@/features/conversations/use-voice-transcription-availability"
import {
  appendVoiceTranscript,
  getVoiceInputFailureMessage,
} from "@/features/conversations/voice-input-utils"
import type { VoiceWaveformHistorySample } from "@/features/conversations/voice-waveform"
import { normalizeLanguage } from "@/i18n"
import { formatFileSize } from "@/i18n/date"
import { cn } from "@/lib/utils"
import {
  composerSendShortcuts,
  matchesComposerSendShortcut,
  type ComposerSendShortcut,
} from "@/lib/composer-send-shortcut"

const voiceWaveHeightClasses = [
  "h-1",
  "h-1.5",
  "h-2",
  "h-2.5",
  "h-3",
  "h-4",
  "h-5",
  "h-6",
] as const

function CapabilityMenuGlyph({ children }: { children: ReactNode }) {
  return (
    <span className="grid size-3.5 shrink-0 place-items-center rounded-[3px] bg-[#f5effe] text-[#7039d8]">
      {children}
    </span>
  )
}

function ConversationCapabilityMenuIcon({
  capability,
}: {
  capability: CapabilitySummary
}): ReactNode {
  if (capability.is_builtin && !capability.logo_url?.trim()) {
    switch (capability.builtin_key) {
      case "linksense-document-reader":
        return <FileTypeIcon filename="document.docx" className="size-3.5" />
      case "linksense-knowledge-base":
        return (
          <CapabilityMenuGlyph>
            <DesignIcon name="knowledge" className="size-3" />
          </CapabilityMenuGlyph>
        )
      case "linksense-image-generation":
        return (
          <CapabilityMenuGlyph>
            <DesignIcon name="image-generation" className="size-3" />
          </CapabilityMenuGlyph>
        )
    }
  }
  return <CapabilityIcon type={capability.type} logoUrl={capability.logo_url} />
}

function formatVoiceDuration(seconds: number) {
  const safeSeconds = Math.max(0, Math.floor(seconds))
  const minutes = Math.floor(safeSeconds / 60)
  return `${minutes}:${String(safeSeconds % 60).padStart(2, "0")}`
}

function waveformHeightClass(level: number) {
  const normalizedLevel = Math.min(1, Math.max(0, level))
  const heightIndex = Math.min(
    voiceWaveHeightClasses.length - 1,
    Math.max(0, Math.round(normalizedLevel * 7))
  )
  return voiceWaveHeightClasses[heightIndex]
}

function getTransferredFiles(dataTransfer: DataTransfer): File[] {
  const itemFiles = Array.from(dataTransfer.items)
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null)
  const transferFiles = Array.from(dataTransfer.files)

  return transferFiles.length >= itemFiles.length ? transferFiles : itemFiles
}

function hasTransferredFiles(dataTransfer: DataTransfer): boolean {
  return Array.from(dataTransfer.types).includes("Files")
}

function getTransferredEntries(dataTransfer: DataTransfer): FileSystemEntry[] {
  return Array.from(dataTransfer.items)
    .filter((item) => item.kind === "file")
    .map((item) => item.webkitGetAsEntry?.() ?? null)
    .filter((entry): entry is FileSystemEntry => entry !== null)
}

// Dropped folders surface as unreadable pseudo-files. Expand directory
// entries recursively so a dropped folder uploads its contents instead of
// failing as a network error. `isFile`/`isDirectory` narrow the entry before
// the casts because lib.dom has no discriminated union for the two kinds.
function readEntryFiles(
  entry: FileSystemEntry,
  parentPath = ""
): Promise<File[]> {
  const entryPath = parentPath ? `${parentPath}/${entry.name}` : entry.name
  if (entry.isFile) {
    // FileSystemFileEntry.file() leaves webkitRelativePath empty; the picker
    // relies on it for junk-directory filtering, so attach the walked path.
    return new Promise((resolve, reject) => {
      ;(entry as FileSystemFileEntry).file(
        (file) => {
          Object.defineProperty(file, "webkitRelativePath", {
            configurable: true,
            value: entryPath,
          })
          resolve([file])
        },
        (error) => reject(error)
      )
    })
  }
  if (!entry.isDirectory) return Promise.resolve([])
  const reader = (entry as FileSystemDirectoryEntry).createReader()
  return new Promise((resolve, reject) => {
    const children: FileSystemEntry[] = []
    const readNextBatch = () => {
      reader.readEntries((batch) => {
        if (batch.length === 0) {
          const visibleChildren = children.filter(
            (child) =>
              !isMeaninglessTemporaryUploadPath(`${entryPath}/${child.name}`)
          )
          void Promise.all(
            visibleChildren.map((child) => readEntryFiles(child, entryPath))
          ).then((nested) => resolve(nested.flat()), reject)
          return
        }
        children.push(...batch)
        readNextBatch()
      }, reject)
    }
    readNextBatch()
  })
}

function isCapabilityMenuShortcutInsertion(
  previousValue: string,
  nextValue: string,
  selectionStart: number | null
): boolean {
  if (selectionStart === null || nextValue.length !== previousValue.length + 1)
    return false

  const insertionIndex = selectionStart - 1
  if (
    insertionIndex < 0 ||
    nextValue[insertionIndex] !== "@" ||
    `${nextValue.slice(0, insertionIndex)}${nextValue.slice(insertionIndex + 1)}` !==
      previousValue
  ) {
    return false
  }

  return (
    insertionIndex === 0 || /\s/u.test(previousValue[insertionIndex - 1] ?? "")
  )
}

type PendingPastedTextAttachment = Readonly<{
  name: string
  characterCount: number
  size: number
  content: string
}>

export type PendingAttachmentUpload = Readonly<{
  id: string
  name: string
  size: number
  mimeType?: string
  previewFile?: File
}>

type ComposerAttachmentDisplayItem =
  | Readonly<{
      key: string
      status: "uploaded"
      name: string
      size?: number
      mimeType?: string | null
      file: ConversationFile
    }>
  | Readonly<{
      key: string
      status: "uploading"
      name: string
      size: number
      mimeType?: string | null
      pastedText?: PendingPastedTextAttachment
      previewFile?: File
    }>

const maxVisibleComposerAttachments = 2

function PastedTextAttachmentHover({
  name,
  mimeType,
  content,
  ariaLabel,
  meta,
  trailing,
}: Readonly<{
  name: string
  mimeType?: string | null
  content: string
  ariaLabel: string
  meta?: ReactNode
  trailing?: ReactNode
}>) {
  return (
    <span className="composer-context-chip attachment-chip pasted-text-attachment-chip">
      <HoverCard>
        <HoverCardTrigger
          type="button"
          className="pasted-text-attachment-trigger"
          aria-label={ariaLabel}
        >
          <FileTypeIcon filename={name} mimeType={mimeType ?? "text/plain"} />
          <span className="composer-chip-label min-w-0 truncate">{name}</span>
          {meta}
        </HoverCardTrigger>
        <HoverCardContent
          side="top"
          align="start"
          sideOffset={10}
          aria-label={ariaLabel}
          className="pasted-text-attachment-hover-content"
        >
          <div className="pasted-text-attachment-hover-header">
            <FileTypeIcon filename={name} mimeType={mimeType ?? "text/plain"} />
            <span className="pasted-text-attachment-hover-title">{name}</span>
          </div>
          <pre className="pasted-text-attachment-hover-body">{content}</pre>
        </HoverCardContent>
      </HoverCard>
      {trailing}
    </span>
  )
}

function restorePastedTextAtSelection(
  value: string,
  pastedText: string,
  selectionStart: number,
  selectionEnd: number
): string {
  const start = Math.min(Math.max(selectionStart, 0), value.length)
  const end = Math.min(Math.max(selectionEnd, start), value.length)
  return `${value.slice(0, start)}${pastedText}${value.slice(end)}`
}

function VoiceRecordingControls({
  elapsedSeconds,
  waveform,
  isProcessing,
  onWaveformTrackResize,
  onStop,
}: {
  elapsedSeconds: number
  waveform: readonly VoiceWaveformHistorySample[]
  isProcessing: boolean
  onWaveformTrackResize: (trackWidth: number) => void
  onStop: () => void
}) {
  const { t } = useTranslation()
  const waveformTrackRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const track = waveformTrackRef.current
    if (!track) return

    const updateWaveformCapacity = () =>
      onWaveformTrackResize(track.clientWidth)

    updateWaveformCapacity()
    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(updateWaveformCapacity)
    resizeObserver?.observe(track)
    window.addEventListener("resize", updateWaveformCapacity)
    return () => {
      resizeObserver?.disconnect()
      window.removeEventListener("resize", updateWaveformCapacity)
    }
  }, [onWaveformTrackResize])

  return (
    <div
      className="flex min-w-0 flex-1 items-center gap-2"
      role="status"
      aria-live="polite"
      aria-label={
        isProcessing ? t("conversation.voiceTranscribing") : undefined
      }
      data-testid="voice-recording-panel"
    >
      {!isProcessing && (
        <span className="sr-only">{t("conversation.voiceRecording")}</span>
      )}
      <div
        ref={waveformTrackRef}
        className="relative flex h-8 min-w-12 flex-1 items-center overflow-hidden"
        aria-hidden="true"
        data-testid="voice-waveform"
      >
        <span className="absolute inset-x-0 top-1/2 border-t border-dashed border-[var(--app-border)]" />
        <span className="relative ml-auto flex h-full max-w-full min-w-[min(20rem,100%)] items-center justify-end gap-[3px]">
          {waveform.map((sample) => (
            <span
              key={sample.id}
              data-waveform-sample={sample.id}
              data-waveform-level={sample.level}
              className={cn(
                "w-0.5 shrink-0 rounded-full bg-[var(--app-text)] opacity-80 transition-[height,opacity] duration-75 motion-reduce:transition-none",
                waveformHeightClass(sample.level),
                sample.level < 0.05 && "opacity-30"
              )}
            />
          ))}
        </span>
      </div>
      <span
        className="min-w-9 text-right text-sm font-semibold text-[var(--app-muted)] tabular-nums"
        aria-label={t("conversation.voiceDuration")}
      >
        {formatVoiceDuration(elapsedSeconds)}
      </span>
      <Button
        type="button"
        variant="secondary"
        size="icon"
        className="size-8 shrink-0 rounded-full disabled:opacity-100"
        aria-label={t(
          isProcessing
            ? "conversation.voiceTranscribing"
            : "conversation.voiceStop"
        )}
        aria-busy={isProcessing || undefined}
        disabled={isProcessing}
        onClick={onStop}
      >
        {isProcessing ? (
          <Spinner data-testid="voice-transcription-spinner" />
        ) : (
          <SquareIcon className="size-3 fill-current" aria-hidden="true" />
        )}
      </Button>
    </div>
  )
}

export type ConversationComposerHandle = Readonly<{
  focus: () => void
  /** Runs the ordinary send path only when the composer can send right now. */
  trySubmit: (input: string) => boolean
}>

export type KnowledgeBaseSelectionStatus =
  "available" | "loading" | "unavailable" | "verification_failed"

const noRequiredCapabilityIds: readonly string[] = []

type ConversationComposerProps = Readonly<{
  textOnly?: boolean
  sendShortcut?: ComposerSendShortcut
  /** Public Q&A permits typed text only, without file uploads or the add menu. */
  addContentAvailable?: boolean
  /** Task creation is independent of the plugin and Skill pickers. */
  taskCommandsAvailable?: boolean
  capabilitiesAvailable?: boolean
  maxLength?: number
  value: string
  onValueChange: (value: string) => void
  capabilities: CapabilitySummary[]
  capabilitiesLoading?: boolean
  capabilitiesError?: boolean
  onRetryCapabilities?: () => void
  selectedIds: string[]
  requiredIds?: readonly string[]
  onSelectedIdsChange: (ids: string[]) => void
  showKnowledgeBaseButton?: boolean
  projectPicker?: ReactNode
  toolbarStart?: ReactNode
  knowledgeBases?: KnowledgeBase[]
  knowledgeBasesLoading?: boolean
  knowledgeBasesError?: boolean
  knowledgeBasesUnsupported?: boolean
  knowledgeSearchCapability?: KnowledgeSearchCapability
  onRetryKnowledgeBases?: () => void
  selectedKnowledgeBaseIds?: string[]
  knowledgeBaseSelectionStatusById?: Readonly<
    Record<string, KnowledgeBaseSelectionStatus>
  >
  onSelectedKnowledgeBaseIdsChange?: (ids: string[]) => void
  hasMoreKnowledgeBases?: boolean
  loadingMoreKnowledgeBases?: boolean
  onLoadMoreKnowledgeBases?: () => void
  attachments: ConversationFile[]
  pendingAttachmentUploads?: readonly PendingAttachmentUpload[]
  attachmentPreviewEnabled?: boolean
  isRunning: boolean
  interrupting: boolean
  submitting: boolean
  uploading: boolean
  attachmentOperationPending?: boolean
  goalMode?: boolean
  planMode?: boolean
  planModeAvailable?: boolean
  goalModeAvailable?: boolean
  planModeDisabled?: boolean
  unavailableMessage?: string
  interactionBlocked?: boolean
  localModelControl?: ReactNode
  modelPreference?: ModelPreference
  modelPreferencePending?: boolean
  modelContextUsage?: ConversationModelContextUsage | null
  modelContextBreakdown?: ConversationContextBreakdown | null
  managedApplicationName?: string
  allowManagedApplicationModelSelection?: boolean
  onModelPreferenceChange?: (
    model: string,
    reasoningEffort: ReasoningEffort
  ) => void
  onSubmit: (value: string) => void
  taskReferences?: TaskReference[]
  onTaskReferencesChange?: (references: TaskReference[]) => void
  onCompact?: (commandValue: string) => void
  compactSupported?: boolean
  compactAvailable?: boolean
  compacting?: boolean
  taskStartDisabled?: boolean
  /**
   * Narrow submission-only restriction for a create that cannot reach any run
   * target. Editing, attachments and the slash application picker stay usable.
   */
  submissionBlocked?: boolean
  /** Blocks quote submission without changing the standalone compact action. */
  quoteSubmissionBlocked?: boolean
  submissionBlockedMessage?: string
  onGoalModeChange?: (enabled: boolean) => void
  onPlanModeChange?: (enabled: boolean) => void
  onStartNewTask: () => void
  onStartApplication: (application: Application) => void
  startingApplicationId?: string
  onInterrupt: () => void
  onAttach: (files: File[]) => Promise<unknown> | boolean | void
  currentConversationId?: string
  onReferenceFile?: (file: ReferenceableFile) => Promise<boolean>
  loadAttachmentPreview: (
    file: ConversationFile,
    signal: AbortSignal
  ) => Promise<Blob>
  onRemoveAttachment: (file: ConversationFile) => void
  onClearAttachments: (
    files: readonly ConversationFile[]
  ) => Promise<unknown> | void
  onError: (message: string | null) => void
  requestVoiceTranscription?: VoiceTranscriptionRequester
  voiceTranscriptionAvailability?: VoiceTranscriptionAvailabilityState
}>

export const ConversationComposer = forwardRef<
  ConversationComposerHandle,
  ConversationComposerProps
>(function ConversationComposer(
  {
    textOnly = false,
    sendShortcut,
    taskCommandsAvailable = !textOnly,
    addContentAvailable = true,
    capabilitiesAvailable = true,
    maxLength,
    value,
    onValueChange,
    capabilities,
    capabilitiesLoading,
    capabilitiesError,
    onRetryCapabilities,
    selectedIds: optionalSelectedIds,
    requiredIds = noRequiredCapabilityIds,
    onSelectedIdsChange,
    showKnowledgeBaseButton = true,
    projectPicker,
    toolbarStart,
    knowledgeBases = [],
    knowledgeBasesLoading,
    knowledgeBasesError,
    knowledgeBasesUnsupported = false,
    knowledgeSearchCapability,
    onRetryKnowledgeBases,
    selectedKnowledgeBaseIds = [],
    knowledgeBaseSelectionStatusById,
    onSelectedKnowledgeBaseIdsChange,
    hasMoreKnowledgeBases,
    loadingMoreKnowledgeBases,
    onLoadMoreKnowledgeBases,
    attachments,
    pendingAttachmentUploads = [],
    attachmentPreviewEnabled = true,
    isRunning,
    interrupting,
    submitting,
    uploading,
    attachmentOperationPending = false,
    goalMode = false,
    planMode = false,
    planModeAvailable = true,
    goalModeAvailable = true,
    planModeDisabled = false,
    interactionBlocked = false,
    unavailableMessage,
    localModelControl,
    modelPreference,
    modelPreferencePending = false,
    modelContextUsage,
    modelContextBreakdown,
    managedApplicationName,
    allowManagedApplicationModelSelection = false,
    onModelPreferenceChange,
    onSubmit,
    taskReferences = [],
    onTaskReferencesChange,
    onCompact = () => undefined,
    compactSupported = !textOnly,
    compactAvailable = false,
    compacting = false,
    taskStartDisabled = false,
    submissionBlocked = false,
    quoteSubmissionBlocked = false,
    submissionBlockedMessage,
    onGoalModeChange,
    onPlanModeChange,
    onStartNewTask,
    onStartApplication,
    startingApplicationId,
    onInterrupt,
    onAttach,
    currentConversationId,
    onReferenceFile,
    loadAttachmentPreview,
    onRemoveAttachment,
    onClearAttachments,
    onError,
    requestVoiceTranscription,
    voiceTranscriptionAvailability = "available",
  }: ConversationComposerProps,
  ref
) {
  const { t, i18n } = useTranslation()
  const productName = useProductName()
  const language = normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"
  const [menuOpen, setMenuOpen] = useState(false)
  const [capabilityPanelOpen, setCapabilityPanelOpen] = useState(false)
  const [referenceFileOpen, setReferenceFileOpen] = useState(false)
  const [taskReferenceOpen, setTaskReferenceOpen] = useState(false)
  const [taskReferenceCaret, setTaskReferenceCaret] = useState<number | null>(
    null
  )
  const [hasComposerInputSelection, setHasComposerInputSelection] =
    useState(false)
  const [composerUrlLocks, setComposerUrlLocks] = useState<{
    value: string
    locks: readonly ConversationComposerUrlLock[]
  }>(() => ({ value, locks: [] }))
  const [dismissedTaskReferenceValue, setDismissedTaskReferenceValue] =
    useState<string | null>(null)
  const taskReferenceMenuId = useId()
  const submissionBlockedMessageId = useId()
  const [knowledgeMenuOpen, setKnowledgeMenuOpen] = useState(false)
  const addMenuListRef = useRef<HTMLDivElement>(null)
  const skillsRowRef = useRef<HTMLDivElement>(null)
  const knowledgeRowRef = useRef<HTMLDivElement>(null)
  const [slashPanel, setSlashPanel] =
    useState<ConversationSlashCommandPanel | null>(null)
  const [dismissedSlashValue, setDismissedSlashValue] = useState<string | null>(
    null
  )
  const [dismissedSkillValue, setDismissedSkillValue] = useState<string | null>(
    null
  )
  const [pendingPastedTextAttachment, setPendingPastedTextAttachment] =
    useState<PendingPastedTextAttachment | null>(null)
  const [isDraggingFiles, setIsDraggingFiles] = useState(false)
  const [pastedTextAttachmentNames, setPastedTextAttachmentNames] = useState<
    string[]
  >([])
  const [pastedTextAttachmentContents, setPastedTextAttachmentContents] =
    useState<Record<string, string>>({})
  const latestValueRef = useRef(value)
  const trySubmitRef = useRef<(input: string) => boolean>(() => false)
  const voiceBaseValueRef = useRef(value)
  const voiceLastAppliedValueRef = useRef(value)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const directoryInputRef = useRef<HTMLInputElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const pendingComposerSelectionRef = useRef<{
    value: string
    caret: number
  } | null>(null)
  const composerInputHighlightRef = useRef<HTMLDivElement | null>(null)
  const composerShellRef = useRef<HTMLFormElement | null>(null)
  const commandMenuRef = useRef<HTMLDivElement | null>(null)

  useImperativeHandle(
    ref,
    () => ({
      focus: () => textareaRef.current?.focus({ preventScroll: true }),
      trySubmit: (input) => trySubmitRef.current(input),
    }),
    []
  )

  useLayoutEffect(() => {
    const selection = pendingComposerSelectionRef.current
    if (!selection) return
    pendingComposerSelectionRef.current = null
    if (value !== selection.value) return
    // Restore the caret with the committed value, before typing can resume.
    textareaRef.current?.focus({ preventScroll: true })
    textareaRef.current?.setSelectionRange(selection.caret, selection.caret)
    setHasComposerInputSelection(false)
  }, [value])

  useEffect(() => {
    latestValueRef.current = value
  }, [value])

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    const nextHasSelection = textarea.selectionStart !== textarea.selectionEnd
    setHasComposerInputSelection((current) =>
      current === nextHasSelection ? current : nextHasSelection
    )
  }, [value])

  if (composerUrlLocks.value !== value) {
    const locks = shiftConversationComposerUrlLocks(
      composerUrlLocks.locks,
      composerUrlLocks.value,
      value
    )
    if (locks.length > 0 || composerUrlLocks.locks.length > 0) {
      setComposerUrlLocks({ value, locks })
    }
  }

  const activeComposerUrlLocks = useMemo(
    () =>
      composerUrlLocks.value === value
        ? composerUrlLocks.locks
        : shiftConversationComposerUrlLocks(
            composerUrlLocks.locks,
            composerUrlLocks.value,
            value
          ),
    [composerUrlLocks, value]
  )
  const composerInputSegments = useMemo(
    () =>
      limitConversationComposerUrlSegments(
        value,
        getConversationComposerInputSegments(value),
        activeComposerUrlLocks
      ),
    [value, activeComposerUrlLocks]
  )
  const hasComposerInputUrl = composerInputSegments.some(
    (segment) => segment.kind === "url"
  )
  const hasLeadingComposerInputUrl = composerInputSegments[0]?.kind === "url"
  const nativeSelectionVisible =
    hasComposerInputUrl && hasComposerInputSelection

  useEffect(() => {
    const highlight = composerInputHighlightRef.current
    const textarea = textareaRef.current
    if (highlight && textarea) highlight.scrollTop = textarea.scrollTop
  }, [value])

  useEffect(() => {
    directoryInputRef.current?.setAttribute("webkitdirectory", "")
  }, [])

  const slashTrigger = useMemo(
    () => findConversationSlashCommandTrigger(value),
    [value]
  )
  const fullSlashMenu = !textOnly
  const slashTaskStartDisabled = !taskCommandsAvailable || taskStartDisabled
  // Unmatched commands must still submit as ordinary text on other Agents.
  const taskSlashMenu =
    !fullSlashMenu &&
    taskCommandsAvailable &&
    (slashPanel === "applications" ||
      (slashTrigger !== null &&
        Object.values(taskSlashCommands(t)).some((command) =>
          matchesSlashCommand(command, slashTrigger.query, i18n.language)
        )))
  const slashRootOpen =
    slashPanel === null &&
    slashTrigger !== null &&
    dismissedSlashValue !== value &&
    (fullSlashMenu ||
      taskSlashMenu ||
      (compactSupported &&
        compactAvailable &&
        isConversationContextCompactionPrefix(value)))
  const slashMenuOpen =
    ((fullSlashMenu || taskSlashMenu) && slashPanel !== null) || slashRootOpen
  const skillTrigger = useMemo(
    () => findConversationSkillCommandTrigger(value),
    [value]
  )
  const skillMenuOpen =
    capabilitiesAvailable &&
    !managedApplicationName &&
    slashPanel === null &&
    skillTrigger !== null &&
    dismissedSkillValue !== value
  const taskReferenceTrigger = findConversationTaskReferenceTrigger(
    value,
    taskReferenceCaret ?? value.length
  )
  const taskReferenceMenuOpen = Boolean(
    onTaskReferencesChange &&
    taskReferenceTrigger &&
    dismissedTaskReferenceValue !== value &&
    !slashMenuOpen &&
    !skillMenuOpen &&
    !menuOpen &&
    !taskReferenceOpen &&
    !interactionBlocked &&
    !submitting
  )
  const commandMenuOpen =
    slashMenuOpen || skillMenuOpen || taskReferenceMenuOpen
  const updateComposerInputSelection = useCallback(
    (textarea: HTMLTextAreaElement) => {
      setHasComposerInputSelection(
        textarea.selectionStart !== textarea.selectionEnd
      )
    },
    []
  )
  const handleInputSelection = useCallback(
    (event: SyntheticEvent<HTMLTextAreaElement>) => {
      const textarea = event.currentTarget
      setTaskReferenceCaret(textarea.selectionStart)
      updateComposerInputSelection(textarea)
    },
    [updateComposerInputSelection]
  )
  const handleInputSelectionState = useCallback(
    (event: SyntheticEvent<HTMLTextAreaElement>) => {
      updateComposerInputSelection(event.currentTarget)
    },
    [updateComposerInputSelection]
  )

  useEffect(() => {
    const handleDocumentSelectionChange = () => {
      const textarea = textareaRef.current
      if (!textarea || document.activeElement !== textarea) return
      updateComposerInputSelection(textarea)
    }
    document.addEventListener("selectionchange", handleDocumentSelectionChange)
    return () =>
      document.removeEventListener(
        "selectionchange",
        handleDocumentSelectionChange
      )
  }, [updateComposerInputSelection])

  const dismissSlashMenu = useCallback(() => {
    setSlashPanel(null)
    const currentValue = latestValueRef.current
    setDismissedSlashValue(
      findConversationSlashCommandTrigger(currentValue) ? currentValue : null
    )
  }, [setDismissedSlashValue, setSlashPanel])

  const dismissCommandMenu = useCallback(() => {
    dismissSlashMenu()
    const currentValue = latestValueRef.current
    setDismissedTaskReferenceValue(currentValue)
    setDismissedSkillValue(
      findConversationSkillCommandTrigger(currentValue) ? currentValue : null
    )
  }, [dismissSlashMenu])

  useEffect(() => {
    if (!interactionBlocked) return
    const timer = window.setTimeout(() => {
      setMenuOpen(false)
      setKnowledgeMenuOpen(false)
      dismissCommandMenu()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [dismissCommandMenu, interactionBlocked])

  useEffect(() => {
    if (!commandMenuOpen) return
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target
      if (
        target instanceof Node &&
        !composerShellRef.current?.contains(target)
      ) {
        dismissCommandMenu()
      }
    }
    document.addEventListener("pointerdown", handleOutsidePointerDown)
    return () =>
      document.removeEventListener("pointerdown", handleOutsidePointerDown)
  }, [commandMenuOpen, dismissCommandMenu])

  const applyTranscript = useCallback(
    (transcript: string) => {
      if (latestValueRef.current !== voiceLastAppliedValueRef.current) return
      const nextValue = appendVoiceTranscript(
        voiceBaseValueRef.current,
        transcript
      )
      latestValueRef.current = nextValue
      voiceLastAppliedValueRef.current = nextValue
      onValueChange(nextValue)
    },
    [onValueChange]
  )

  const reportVoiceFailure = useCallback(
    (failure: VoiceInputFailure) =>
      onError(getVoiceInputFailureMessage(failure, t)),
    [onError, t]
  )

  const [voiceDemoEnabled, setVoiceDemoEnabled] = useState(
    isVoiceInputDemoEnabled
  )
  const demoVoice = useVoiceInputDemo({
    transcript: t("conversation.voiceDemoTranscript"),
    onTranscriptPreview: applyTranscript,
    onTranscript: applyTranscript,
  })
  const realVoice = useVoiceTranscription({
    language,
    onTranscriptPreview: applyTranscript,
    onTranscript: applyTranscript,
    onError: reportVoiceFailure,
    request: requestVoiceTranscription,
  })
  const voice = voiceDemoEnabled ? demoVoice : realVoice
  const voiceBusy = voice.phase !== "idle"
  const voiceAvailable =
    voiceDemoEnabled || voiceTranscriptionAvailability === "available"
  const voiceNotConfigured =
    !voiceDemoEnabled && voiceTranscriptionAvailability === "not_configured"
  const voiceTooltipKey = voiceDemoEnabled
    ? "conversation.voiceDemoStart"
    : voiceTranscriptionAvailability === "not_configured"
      ? "conversation.voiceNotConfigured"
      : voiceTranscriptionAvailability === "checking"
        ? "conversation.voiceChecking"
        : voiceTranscriptionAvailability === "unavailable"
          ? "conversation.voiceServiceUnavailable"
          : "conversation.voice"
  const selectedIds = useMemo(
    () =>
      withRequiredConversationCapabilities(optionalSelectedIds, requiredIds),
    [optionalSelectedIds, requiredIds]
  )
  const selected = useMemo(
    () =>
      capabilities.filter((capability) => selectedIds.includes(capability.id)),
    [capabilities, selectedIds]
  )
  const capabilityGroups = useMemo(
    () =>
      (["plugin", "skill"] as const)
        .map((type) => {
          const items = capabilities.filter(
            (capability) =>
              capability.type === type &&
              capability.status === "active" &&
              !capability.personally_disabled
          )
          return {
            type,
            items: type === "skill" ? orderConversationSkills(items) : items,
          }
        })
        .filter((group) => group.items.length > 0),
    [capabilities]
  )
  const capabilityMenuLabel =
    capabilityGroups.length > 1
      ? t("capability.title")
      : capabilityGroups[0]?.type === "plugin"
        ? t("conversation.pluginGroup")
        : t("conversation.skillGroup")
  const knowledgeBasesById = useMemo(
    () =>
      new Map(
        knowledgeBases.map((knowledgeBase) => [knowledgeBase.id, knowledgeBase])
      ),
    [knowledgeBases]
  )
  const selectedKnowledgeBases = selectedKnowledgeBaseIds.map((id) => ({
    id,
    knowledgeBase: knowledgeBasesById.get(id),
  }))
  const fileAttachments = attachmentPreviewEnabled
    ? attachments.filter((file) => !isPreviewableConversationImage(file))
    : attachments
  const visiblePendingPastedTextAttachment =
    pendingPastedTextAttachment &&
    !fileAttachments.some(
      (file) => file.name === pendingPastedTextAttachment.name
    )
      ? pendingPastedTextAttachment
      : null
  const visiblePendingAttachmentUploads = pendingAttachmentUploads.filter(
    (upload) =>
      !pastedTextAttachmentNames.includes(upload.name) &&
      !attachments.some(
        (attachment) =>
          attachment.name === upload.name && attachment.size === upload.size
      )
  )
  const hasNonImageAttachments =
    fileAttachments.length > 0 ||
    visiblePendingAttachmentUploads.some(
      (upload) =>
        !attachmentPreviewEnabled ||
        !isPreviewableImageMimeType(upload.mimeType)
    ) ||
    visiblePendingPastedTextAttachment !== null
  const isPastedTextAttachmentPending = pendingPastedTextAttachment !== null
  const composerAttachmentItems: ComposerAttachmentDisplayItem[] = [
    ...attachments.map((file) => ({
      key: `uploaded-${file.id}`,
      status: "uploaded" as const,
      name: file.name,
      size: file.size,
      mimeType: file.mime_type,
      file,
    })),
    ...visiblePendingAttachmentUploads.map((file) => ({
      key: `uploading-${file.id}`,
      status: "uploading" as const,
      name: file.name,
      size: file.size,
      mimeType: file.mimeType,
      previewFile: file.previewFile,
    })),
    ...(visiblePendingPastedTextAttachment
      ? [
          {
            key: `uploading-pasted-${visiblePendingPastedTextAttachment.name}`,
            status: "uploading" as const,
            name: visiblePendingPastedTextAttachment.name,
            size: visiblePendingPastedTextAttachment.size,
            mimeType: "text/plain",
            pastedText: visiblePendingPastedTextAttachment,
          },
        ]
      : []),
  ]
  const visibleComposerAttachmentItems =
    composerAttachmentItems.length > maxVisibleComposerAttachments
      ? composerAttachmentItems.slice(0, maxVisibleComposerAttachments)
      : composerAttachmentItems
  const hiddenComposerAttachmentCount =
    composerAttachmentItems.length - visibleComposerAttachmentItems.length
  const visibleComposerImageAttachments = visibleComposerAttachmentItems
    .filter(
      (
        item
      ): item is Extract<
        ComposerAttachmentDisplayItem,
        { status: "uploaded" }
      > =>
        item.status === "uploaded" &&
        attachmentPreviewEnabled &&
        isPreviewableConversationImage(item.file)
    )
    .map((item) => item.file)
  const firstVisibleComposerImageIndex =
    visibleComposerAttachmentItems.findIndex(
      (item) =>
        item.status === "uploaded" &&
        attachmentPreviewEnabled &&
        isPreviewableConversationImage(item.file)
    )
  const hasAttachmentUploadsPending =
    uploading ||
    visiblePendingAttachmentUploads.length > 0 ||
    isPastedTextAttachmentPending
  const hasPastedTextAttachment =
    isPastedTextAttachmentPending ||
    fileAttachments.some((file) =>
      pastedTextAttachmentNames.includes(file.name)
    )
  const hasDraftContentForValue = (nextValue: string) =>
    Boolean(
      nextValue.trim() ||
      attachments.length ||
      visiblePendingAttachmentUploads.length ||
      isPastedTextAttachmentPending ||
      selectedIds.length ||
      selectedKnowledgeBaseIds.length
    )
  const hasTextContent = Boolean(value.trim())
  const canSubmitValue = (nextValue: string) =>
    goalMode ? Boolean(nextValue.trim()) : hasDraftContentForValue(nextValue)
  const modelReady =
    !modelPreferencePending &&
    (modelPreference === undefined ||
      (modelPreference !== undefined &&
        modelPreference.configured &&
        modelPreference.selected_model !== null &&
        modelPreference.selected_reasoning_effort !== null))
  const knowledgeBaseSelectionPending =
    selectedKnowledgeBaseIds.length > 0 &&
    (Boolean(knowledgeBasesLoading) ||
      selectedKnowledgeBaseIds.some((id) => {
        const status = knowledgeBaseSelectionStatusById?.[id]
        return status === "loading" || status === "verification_failed"
      }))
  const isCompactionValue = (nextValue: string) =>
    compactSupported && isConversationContextCompactionCommand(nextValue)
  const submissionHint =
    submissionBlockedMessage ??
    (textOnly && !compactAvailable && !compacting && isCompactionValue(value)
      ? t("conversation.compactRequiresSession")
      : undefined)
  const canSendValue = (nextValue: string) =>
    (isCompactionValue(nextValue)
      ? compactAvailable
      : !quoteSubmissionBlocked && canSubmitValue(nextValue)) &&
    !voiceBusy &&
    !submitting &&
    !attachmentOperationPending &&
    !compacting &&
    !hasAttachmentUploadsPending &&
    !interactionBlocked &&
    !taskStartDisabled &&
    !submissionBlocked &&
    modelReady &&
    !knowledgeBaseSelectionPending
  const canSend = canSendValue(value)
  const currentQuoteBlocked =
    quoteSubmissionBlocked && !isCompactionValue(value)
  const showSendButton =
    !isRunning ||
    (hasTextContent && !quoteSubmissionBlocked)
  const sendButtonDisabled =
    voiceBusy ||
    submitting ||
    attachmentOperationPending ||
    hasAttachmentUploadsPending ||
    interactionBlocked ||
    taskStartDisabled ||
    submissionBlocked ||
    currentQuoteBlocked ||
    !modelReady ||
    knowledgeBaseSelectionPending
  const attachmentActionUnavailable =
    !addContentAvailable ||
    submitting ||
    uploading ||
    attachmentOperationPending ||
    interactionBlocked ||
    isPastedTextAttachmentPending
  const attachmentActionDisabled =
    attachmentActionUnavailable || modelPreferencePending
  const modelPreferenceBlockingActions =
    modelPreferencePending && !attachmentActionUnavailable

  const removeComposerAttachment = (file: ConversationFile) => {
    setPastedTextAttachmentNames((current) =>
      current.filter((name) => name !== file.name)
    )
    setPastedTextAttachmentContents((current) => {
      if (!(file.name in current)) return current
      const next = { ...current }
      delete next[file.name]
      return next
    })
    onRemoveAttachment(file)
  }

  const clearComposerAttachments = (files: readonly ConversationFile[]) => {
    const removedNames = new Set(files.map((file) => file.name))
    setPastedTextAttachmentNames((current) =>
      current.filter((name) => !removedNames.has(name))
    )
    setPastedTextAttachmentContents((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([name]) => !removedNames.has(name))
      )
    )
    return onClearAttachments(files)
  }

  const toggleCapability = (id: string) => {
    if (requiredIds.includes(id)) return
    onSelectedIdsChange(
      selectedIds.includes(id)
        ? selectedIds.filter((value) => value !== id)
        : [...selectedIds, id]
    )
  }

  const handleCapabilitySelect = (id: string) => {
    toggleCapability(id)
    setCapabilityPanelOpen(false)
    setMenuOpen(false)
  }

  const toggleKnowledgeBase = (id: string) => {
    onSelectedKnowledgeBaseIdsChange?.(
      selectedKnowledgeBaseIds.includes(id)
        ? selectedKnowledgeBaseIds.filter((value) => value !== id)
        : [...selectedKnowledgeBaseIds, id]
    )
  }

  const consumeSlashTrigger = () => {
    const currentValue = latestValueRef.current
    const trigger = findConversationSlashCommandTrigger(currentValue)
    if (!trigger) return
    const nextValue = removeConversationSlashCommandTrigger(
      currentValue,
      trigger
    )
    latestValueRef.current = nextValue
    onValueChange(nextValue)
  }

  const consumeSkillTrigger = () => {
    const currentValue = latestValueRef.current
    const trigger = findConversationSkillCommandTrigger(currentValue)
    if (!trigger) return
    const nextValue = removeConversationSkillCommandTrigger(
      currentValue,
      trigger
    )
    latestValueRef.current = nextValue
    onValueChange(nextValue)
  }

  const selectTaskReference = (task: TaskReference) => {
    if (
      !onTaskReferencesChange ||
      taskReferences.length >= maximumConversationReferences ||
      taskReferences.some((source) => source.id === task.id)
    )
      return
    const currentValue = latestValueRef.current
    const trigger = findConversationTaskReferenceTrigger(
      currentValue,
      textareaRef.current?.selectionStart ?? currentValue.length
    )
    if (!trigger) return
    const nextValue = removeConversationTaskReferenceTrigger(
      currentValue,
      trigger
    )
    pendingComposerSelectionRef.current = {
      value: nextValue,
      caret: trigger.start,
    }
    onTaskReferencesChange([
      ...taskReferences,
      { id: task.id, title: task.title },
    ])
    latestValueRef.current = nextValue
    onValueChange(nextValue)
    setTaskReferenceCaret(trigger.start)
    setDismissedTaskReferenceValue(nextValue)
  }

  const openSlashPanel = (panel: ConversationSlashCommandPanel) => {
    const expanding = slashPanel !== panel
    setDismissedSlashValue(null)
    setSlashPanel(expanding ? panel : null)
    if (expanding && (panel === "plugins" || panel === "skills")) {
      onRetryCapabilities?.()
    }
    if (expanding && panel === "knowledge-bases") onRetryKnowledgeBases?.()
    window.setTimeout(
      () => textareaRef.current?.focus({ preventScroll: true }),
      0
    )
  }

  const selectSlashCapability = (id: string) => {
    consumeSlashTrigger()
    toggleCapability(id)
    dismissSlashMenu()
    window.setTimeout(
      () => textareaRef.current?.focus({ preventScroll: true }),
      0
    )
  }

  const selectSkillCapability = (id: string) => {
    consumeSkillTrigger()
    toggleCapability(id)
    dismissCommandMenu()
    window.setTimeout(
      () => textareaRef.current?.focus({ preventScroll: true }),
      0
    )
  }

  const selectSlashKnowledgeBase = (id: string) => {
    consumeSlashTrigger()
    toggleKnowledgeBase(id)
    dismissSlashMenu()
    window.setTimeout(
      () => textareaRef.current?.focus({ preventScroll: true }),
      0
    )
  }

  const startNewTaskFromSlash = () => {
    if (slashTaskStartDisabled || attachmentActionDisabled) return
    consumeSlashTrigger()
    dismissSlashMenu()
    onStartNewTask()
  }

  const compactFromSlash = () => {
    if (!compactAvailable || compacting || modelPreferencePending) return
    const current = latestValueRef.current
    const trigger = findConversationSlashCommandTrigger(current)
    if (!trigger || current.slice(0, trigger.start).trim()) return
    dismissSlashMenu()
    onCompact(current)
  }

  const startApplicationFromSlash = (application: Application) => {
    if (slashTaskStartDisabled || attachmentActionDisabled) return
    consumeSlashTrigger()
    dismissSlashMenu()
    onStartApplication(application)
  }

  // Enter and the imperative panel submit keep whatever control currently has
  // focus; only the form's own submit event returns focus to the textarea.
  const trySubmitValue = (nextValue: string, focusTextarea = false) => {
    if (!canSendValue(nextValue)) return false
    if (isCompactionValue(nextValue)) {
      onCompact(nextValue)
      return true
    }
    if (focusTextarea) textareaRef.current?.focus({ preventScroll: true })
    onSubmit(nextValue)
    return true
  }
  useLayoutEffect(() => {
    trySubmitRef.current = trySubmitValue
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    trySubmitValue(latestValueRef.current, true)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (commandMenuOpen && !event.nativeEvent.isComposing) {
      if (event.key === "Escape") {
        event.preventDefault()
        dismissCommandMenu()
        return
      }
      if (event.key === "Tab" && !event.shiftKey && !taskReferenceMenuOpen) {
        const item =
          commandMenuRef.current?.querySelector<HTMLElement>(
            '[data-slot="command-item"][aria-selected="true"]:not([aria-disabled="true"])'
          ) ??
          commandMenuRef.current?.querySelector<HTMLElement>(
            '[data-slot="command-item"]:not([aria-disabled="true"])'
          )
        if (item) {
          event.preventDefault()
          item.click()
          return
        }
      }
      if (
        event.key === "ArrowDown" ||
        event.key === "ArrowUp" ||
        event.key === "Home" ||
        event.key === "End" ||
        (event.key === "Enter" && !event.shiftKey)
      ) {
        event.preventDefault()
        const command = commandMenuRef.current?.querySelector<HTMLElement>(
          '[data-slot="command"]'
        )
        command?.dispatchEvent(
          new window.KeyboardEvent("keydown", {
            key: event.key,
            code: event.code,
            bubbles: true,
            cancelable: true,
          })
        )
        return
      }
    }
    if (sendShortcut) {
      if (matchesComposerSendShortcut(event.nativeEvent, sendShortcut)) {
        event.preventDefault()
        if (!event.repeat) trySubmitValue(latestValueRef.current)
      }
      return
    }
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault()
      trySubmitValue(latestValueRef.current)
    }
  }

  const queueAttachmentUpload = useCallback(
    (files: File[]) => {
      try {
        const operation = onAttach(files)
        if (operation === false) return false
        void Promise.resolve(operation).catch(() => undefined)
        return true
      } catch {
        // Parent mutations publish their own user-visible upload errors.
        return false
      }
    },
    [onAttach]
  )

  // Folder expansion is async, so the drop-time disabled check can go stale
  // before the upload runs; re-check against the latest render here.
  const attachmentActionDisabledRef = useRef(attachmentActionDisabled)
  useEffect(() => {
    attachmentActionDisabledRef.current = attachmentActionDisabled
  }, [attachmentActionDisabled])

  const uploadExpandedDrop = useCallback(
    (files: File[]) => {
      if (attachmentActionDisabledRef.current) {
        onError(t("errors.composer.dropBusy"))
        return
      }
      if (files.length === 0) {
        onError(t("errors.composer.dropEmpty"))
        return
      }
      // A busy parent (concurrent upload/submit) rejects without publishing
      // its own error, unlike a failed mutation; surface that rejection.
      if (!queueAttachmentUpload(files)) onError(t("errors.composer.dropBusy"))
    },
    [onError, queueAttachmentUpload, t]
  )

  const handleAttachmentInputChange = (
    event: ChangeEvent<HTMLInputElement>
  ) => {
    const files = Array.from(event.target.files ?? [])
    if (files.length) queueAttachmentUpload(files)
    event.target.value = ""
  }

  const handleDragEnter = (event: DragEvent<HTMLFormElement>) => {
    if (!hasTransferredFiles(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    if (!attachmentActionDisabled) setIsDraggingFiles(true)
  }

  const handleDragOver = (event: DragEvent<HTMLFormElement>) => {
    if (!hasTransferredFiles(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = attachmentActionDisabled ? "none" : "copy"
    if (!attachmentActionDisabled) setIsDraggingFiles(true)
  }

  const handleDragLeave = (event: DragEvent<HTMLFormElement>) => {
    if (!hasTransferredFiles(event.dataTransfer)) return
    const nextTarget = event.relatedTarget
    if (
      nextTarget instanceof Node &&
      event.currentTarget.contains(nextTarget)
    ) {
      return
    }
    setIsDraggingFiles(false)
  }

  const handleDrop = (event: DragEvent<HTMLFormElement>) => {
    if (!hasTransferredFiles(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    setIsDraggingFiles(false)

    if (attachmentActionDisabled) return
    const entries = getTransferredEntries(event.dataTransfer)
    if (entries.some((entry) => entry.isDirectory)) {
      void Promise.all(entries.map((entry) => readEntryFiles(entry)))
        .then((nested) => uploadExpandedDrop(nested.flat()))
        .catch(() => onError(t("errors.composer.dropReadFailed")))
      return
    }
    const files = getTransferredFiles(event.dataTransfer)
    if (files.length) queueAttachmentUpload(files)
  }

  const attachPastedText = useCallback(
    async (
      pastedText: string,
      valueAtPaste: string,
      selectionStart: number,
      selectionEnd: number
    ) => {
      const attachment = createPastedTextAttachment(pastedText, {
        filenamePrefix: t("conversation.pastedTextFilePrefix"),
      })
      const pendingAttachment = {
        name: attachment.file.name,
        characterCount: attachment.characterCount,
        size: attachment.file.size,
        content: pastedText,
      }
      setPendingPastedTextAttachment(pendingAttachment)
      setPastedTextAttachmentNames((current) =>
        current.includes(attachment.file.name)
          ? current
          : [...current, attachment.file.name]
      )
      setPastedTextAttachmentContents((current) => ({
        ...current,
        [attachment.file.name]: pastedText,
      }))

      try {
        const accepted = await onAttach([attachment.file])
        if (accepted === false) throw new Error("attachment operation busy")
      } catch {
        setPastedTextAttachmentNames((current) =>
          current.filter((name) => name !== attachment.file.name)
        )
        setPastedTextAttachmentContents((current) => {
          if (!(attachment.file.name in current)) return current
          const next = { ...current }
          delete next[attachment.file.name]
          return next
        })
        const restoredValue = restorePastedTextAtSelection(
          valueAtPaste,
          pastedText,
          selectionStart,
          selectionEnd
        )
        latestValueRef.current = restoredValue
        onValueChange(restoredValue)
      } finally {
        setPendingPastedTextAttachment((current) =>
          current?.name === pendingAttachment.name ? null : current
        )
      }
    },
    [onAttach, onValueChange, t]
  )

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (attachmentActionDisabled) return
    const files = getTransferredFiles(event.clipboardData)
    if (files.length > 0) {
      const hasPlainText =
        (event.clipboardData.getData?.("text/plain") ?? "").length > 0
      const accepted = queueAttachmentUpload(files)
      if (!hasPlainText && accepted) event.preventDefault()
      return
    }

    const pastedText = event.clipboardData.getData("text/plain")
    if (!shouldConvertPastedTextToAttachment(pastedText)) return

    event.preventDefault()
    const valueAtPaste = latestValueRef.current
    const selectionStart =
      event.currentTarget.selectionStart ?? valueAtPaste.length
    const selectionEnd = event.currentTarget.selectionEnd ?? selectionStart
    void attachPastedText(
      pastedText,
      valueAtPaste,
      selectionStart,
      selectionEnd
    )
  }

  const handleCapabilityMenuOpenChange = (open: boolean) => {
    setMenuOpen(open)
    setCapabilityPanelOpen(false)
    setKnowledgeMenuOpen(false)
    if (open && !managedApplicationName) {
      onRetryCapabilities?.()
    }
  }

  const openCapabilityFlyout = () => {
    setKnowledgeMenuOpen(false)
    setCapabilityPanelOpen(true)
  }

  const openKnowledgeFlyout = () => {
    if (!knowledgeMenuOpen) onRetryKnowledgeBases?.()
    setCapabilityPanelOpen(false)
    setKnowledgeMenuOpen(true)
  }

  const openAttachmentFilePicker = () => {
    setMenuOpen(false)
    fileInputRef.current?.click()
  }

  const openReferenceFilePicker = () => {
    setMenuOpen(false)
    setReferenceFileOpen(true)
  }

  const openAttachmentFolderPicker = () => {
    setMenuOpen(false)
    directoryInputRef.current?.click()
  }

  const enableGoalMode = () => {
    if (attachmentActionDisabled) return
    onGoalModeChange?.(true)
    setMenuOpen(false)
    window.setTimeout(
      () =>
        textareaRef.current?.focus({
          preventScroll: true,
        }),
      0
    )
  }

  const disableGoalMode = () => {
    if (attachmentActionDisabled) return
    onGoalModeChange?.(false)
    window.setTimeout(
      () =>
        textareaRef.current?.focus({
          preventScroll: true,
        }),
      0
    )
  }

  const togglePlanMode = () => {
    if (planModeDisabled || attachmentActionDisabled) return
    onPlanModeChange?.(!planMode)
    setMenuOpen(false)
    window.setTimeout(
      () =>
        textareaRef.current?.focus({
          preventScroll: true,
        }),
      0
    )
  }

  const knowledgeSearchUnavailable =
    knowledgeSearchCapability?.status === "unavailable"

  return (
    <form
      ref={composerShellRef}
      className="composer-shell"
      aria-label={t("conversation.messageInput")}
      data-slash-menu-open={commandMenuOpen || undefined}
      data-drag-active={isDraggingFiles || undefined}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onSubmit={submit}
    >
      {voiceDemoEnabled && (
        <StatusBanner
          className="mb-3"
          actions={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                demoVoice.cancel()
                setVoiceDemoEnabled(false)
              }}
            >
              {t("conversation.voiceDemoExit")}
            </Button>
          }
        >
          {t("conversation.voiceDemoNotice")}
        </StatusBanner>
      )}
      {isDraggingFiles && (
        <div
          className="composer-drop-target"
          role="status"
          aria-live="polite"
          data-testid="composer-drop-target"
        >
          <FileIcon aria-hidden="true" />
          <span>{t("conversation.dropFilesToAttach")}</span>
        </div>
      )}
      {onReferenceFile && referenceFileOpen && (
        <ReferenceFilePopover
          anchor={composerShellRef}
          open={referenceFileOpen}
          onOpenChange={setReferenceFileOpen}
          currentConversationId={currentConversationId}
          disabled={attachmentActionDisabled}
          onReference={onReferenceFile}
        />
      )}
      {onTaskReferencesChange && (
        <>
          {taskReferences.length > 0 && (
            <div
              className="flex min-w-0 flex-wrap gap-1.5 pb-1"
              aria-label={t("taskReferences.source")}
            >
              {taskReferences.map((source) => (
                <Button
                  key={source.id}
                  type="button"
                  variant="secondary"
                  size="xs"
                  disabled={submitting}
                  aria-label={t("taskReferences.remove", {
                    title: source.title,
                  })}
                  onClick={() =>
                    onTaskReferencesChange(
                      taskReferences.filter((item) => item.id !== source.id)
                    )
                  }
                >
                  <span className="max-w-48 truncate">{source.title}</span>
                  <XIcon aria-hidden="true" />
                </Button>
              ))}
            </div>
          )}
          {taskReferenceOpen && (
            <TaskReferencePicker
              anchor={composerShellRef}
              finalFocus={textareaRef}
              currentConversationId={currentConversationId}
              open={taskReferenceOpen}
              onOpenChange={setTaskReferenceOpen}
              selected={taskReferences}
              onChange={onTaskReferencesChange}
              disabled={submitting}
            />
          )}
        </>
      )}
      {skillMenuOpen && (
        <ConversationSkillCommandMenu
          ref={commandMenuRef}
          query={skillTrigger?.query ?? ""}
          capabilities={capabilities}
          capabilitiesLoading={capabilitiesLoading}
          capabilitiesError={capabilitiesError}
          selectedCapabilityIds={selectedIds}
          onRetryCapabilities={onRetryCapabilities}
          onSelectCapability={selectSkillCapability}
        />
      )}
      {taskReferenceMenuOpen && (
        <ConversationTaskReferenceCommandMenu
          ref={commandMenuRef}
          id={taskReferenceMenuId}
          query={taskReferenceTrigger?.query ?? ""}
          currentConversationId={currentConversationId}
          selected={taskReferences}
          onSelect={selectTaskReference}
        />
      )}
      {slashMenuOpen && !skillMenuOpen && (
        <ConversationSlashCommandMenu
          ref={commandMenuRef}
          scope={fullSlashMenu ? "all" : taskSlashMenu ? "tasks" : "compact"}
          capabilityScope={
            !capabilitiesAvailable ? "none" : planMode ? "skills" : "all"
          }
          panel={slashPanel ?? "root"}
          query={slashPanel === null ? (slashTrigger?.query ?? "") : ""}
          capabilities={capabilities}
          capabilitiesLoading={capabilitiesLoading}
          capabilitiesError={capabilitiesError}
          selectedCapabilityIds={selectedIds}
          onRetryCapabilities={onRetryCapabilities}
          onSelectCapability={selectSlashCapability}
          knowledgeBases={knowledgeBases}
          knowledgeBasesUnsupported={knowledgeBasesUnsupported}
          knowledgeBasesLoading={knowledgeBasesLoading}
          knowledgeBasesError={knowledgeBasesError}
          knowledgeSearchCapability={knowledgeSearchCapability}
          selectedKnowledgeBaseIds={selectedKnowledgeBaseIds}
          hasMoreKnowledgeBases={hasMoreKnowledgeBases}
          loadingMoreKnowledgeBases={loadingMoreKnowledgeBases}
          onRetryKnowledgeBases={onRetryKnowledgeBases}
          onLoadMoreKnowledgeBases={onLoadMoreKnowledgeBases}
          onSelectKnowledgeBase={selectSlashKnowledgeBase}
          managedApplicationName={managedApplicationName}
          startingApplicationId={startingApplicationId}
          onStartApplication={startApplicationFromSlash}
          onSelectPanel={openSlashPanel}
          onStartNewTask={startNewTaskFromSlash}
          onCompact={compactFromSlash}
          compactSupported={compactSupported}
          compactAvailable={
            compactAvailable &&
            slashTrigger !== null &&
            value.slice(0, slashTrigger.start).trim().length === 0
          }
          compacting={compacting}
          taskStartDisabled={slashTaskStartDisabled}
        />
      )}
      {(selected.length > 0 ||
        selectedKnowledgeBaseIds.length > 0 ||
        attachments.length > 0 ||
        visiblePendingAttachmentUploads.length > 0 ||
        pendingPastedTextAttachment) && (
        <div
          className={cn(
            "composer-context-row",
            hasNonImageAttachments && "composer-context-row-with-files"
          )}
        >
          {selected.map((capability) => (
            <span
              key={capability.id}
              className="composer-context-chip capability-chip"
            >
              <CapabilityIcon
                type={capability.type}
                logoUrl={capability.logo_url}
                className="capability-chip-icon"
              />
              <span className="composer-chip-label min-w-0 truncate">
                {capabilityPresentation(capability, t, productName).name}
              </span>
              {requiredIds.includes(capability.id) ? (
                <span className="sr-only">
                  {t("conversation.requiredCapability")}
                </span>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="chip-remove"
                  aria-label={t("conversation.removeCapability", {
                    name: capabilityPresentation(capability, t, productName)
                      .name,
                  })}
                  disabled={submitting}
                  onClick={() => toggleCapability(capability.id)}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              )}
            </span>
          ))}
          {selectedKnowledgeBases.map(({ id, knowledgeBase }) => {
            const selectionStatus = knowledgeBaseSelectionStatusById?.[id]
            const loading =
              selectionStatus === "loading" ||
              (selectionStatus === undefined &&
                !knowledgeBase &&
                Boolean(knowledgeBasesLoading))
            const verificationFailed = selectionStatus === "verification_failed"
            const unavailable =
              selectionStatus === "unavailable" ||
              (selectionStatus === undefined &&
                (knowledgeBase
                  ? !isKnowledgeBaseAvailableForTurn(knowledgeBase)
                  : !loading))
            const name =
              knowledgeBase?.name ??
              (loading
                ? t("common.loading")
                : verificationFailed
                  ? t("conversation.knowledgeBaseVerificationUnavailable")
                  : t("conversation.knowledgeBaseUnavailable"))
            return (
              <span
                key={id}
                className="composer-context-chip capability-chip knowledge-base-chip"
                data-unavailable={unavailable || undefined}
              >
                <BookOpenIcon
                  className="capability-chip-icon knowledge-base-chip-icon"
                  aria-hidden="true"
                />
                <span className="composer-chip-label min-w-0 truncate">
                  {name}
                  {knowledgeBase && unavailable && (
                    <span className="text-destructive">
                      {` · ${t("conversation.knowledgeBaseUnavailable")}`}
                    </span>
                  )}
                  {knowledgeBase && verificationFailed && (
                    <span className="text-muted-foreground">
                      {` · ${t("conversation.knowledgeBaseVerificationUnavailable")}`}
                    </span>
                  )}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="chip-remove"
                  aria-label={t("conversation.removeKnowledgeBase", { name })}
                  disabled={submitting}
                  onClick={() => toggleKnowledgeBase(id)}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              </span>
            )
          })}
          {visibleComposerAttachmentItems.map((item, index) => {
            if (
              item.status === "uploading" &&
              attachmentPreviewEnabled &&
              isPreviewableImageMimeType(item.mimeType)
            ) {
              return (
                <ConversationAttachmentUploadPreview
                  key={item.key}
                  name={item.name}
                  file={item.previewFile}
                />
              )
            }
            if (
              item.status === "uploaded" &&
              attachmentPreviewEnabled &&
              isPreviewableConversationImage(item.file)
            ) {
              if (index !== firstVisibleComposerImageIndex) return null
              return (
                <ConversationAttachmentPreviews
                  key="visible-composer-image-attachments"
                  files={visibleComposerImageAttachments}
                  loadPreview={loadAttachmentPreview}
                  onRemove={removeComposerAttachment}
                  disabled={attachmentActionDisabled}
                />
              )
            }

            if (item.status === "uploaded") {
              const pastedTextContent =
                pastedTextAttachmentContents[item.file.name]
              const removeButton = (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="chip-remove"
                  aria-label={t("conversation.removeAttachment", {
                    name: item.file.name,
                  })}
                  disabled={attachmentActionDisabled}
                  onClick={() => removeComposerAttachment(item.file)}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              )

              return pastedTextContent ? (
                <PastedTextAttachmentHover
                  key={item.key}
                  name={item.file.name}
                  mimeType={item.file.mime_type}
                  content={pastedTextContent}
                  ariaLabel={t("conversation.pastedTextAttachmentPreview", {
                    name: item.file.name,
                  })}
                  trailing={removeButton}
                />
              ) : (
                <span
                  key={item.key}
                  className="composer-context-chip attachment-chip"
                >
                  <FileTypeIcon
                    filename={item.file.name}
                    mimeType={item.file.mime_type}
                  />
                  <span className="composer-chip-label min-w-0 truncate">
                    {item.file.name}
                  </span>
                  {removeButton}
                </span>
              )
            }

            if (item.pastedText) {
              return (
                <span
                  key={item.key}
                  role="status"
                  data-testid="pasted-text-attachment-pending"
                >
                  <PastedTextAttachmentHover
                    name={item.name}
                    mimeType="text/plain"
                    content={item.pastedText.content}
                    ariaLabel={t("conversation.pastedTextAttachmentPreview", {
                      name: item.name,
                    })}
                    meta={
                      <span className="shrink-0 text-[var(--app-muted)]">
                        {t("conversation.pastedTextAttachmentMeta", {
                          characters: new Intl.NumberFormat(language).format(
                            item.pastedText.characterCount
                          ),
                          size: formatFileSize(item.pastedText.size, language),
                        })}
                      </span>
                    }
                    trailing={
                      <LoaderCircleIcon
                        className="size-3 animate-spin"
                        aria-hidden="true"
                      />
                    }
                  />
                  <span className="sr-only">
                    {t("conversation.pastedTextAttachmentUploading")}
                  </span>
                </span>
              )
            }

            return (
              <span
                key={item.key}
                className="composer-context-chip attachment-chip attachment-chip-pending"
                role="status"
                aria-label={t("conversation.attachmentUploadingName", {
                  name: item.name,
                })}
              >
                <FileTypeIcon filename={item.name} mimeType={item.mimeType} />
                <span className="composer-chip-label min-w-0 truncate">
                  {item.name}
                </span>
                <LoaderCircleIcon
                  className="attachment-chip-spinner animate-spin"
                  aria-hidden="true"
                />
              </span>
            )
          })}
          <ConversationAttachmentOverflow
            items={composerAttachmentItems}
            hiddenCount={hiddenComposerAttachmentCount}
            triggerClassName="composer-context-chip composer-attachment-overflow-trigger"
            disabled={attachmentActionDisabled || hasAttachmentUploadsPending}
            onRemove={removeComposerAttachment}
            onClearAll={clearComposerAttachments}
          />
        </div>
      )}

      {unavailableMessage && (
        <FieldDescription role="status" className="flex items-start gap-2">
          <CircleAlertIcon
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-destructive"
          />
          {unavailableMessage}
        </FieldDescription>
      )}
      {submissionHint && (
        <FieldDescription id={submissionBlockedMessageId} role="status">
          {submissionHint}
        </FieldDescription>
      )}
      <div
        className={cn(
          "composer-input-layer -mr-3",
          nativeSelectionVisible && "composer-input-layer-native-selection"
        )}
      >
        {hasComposerInputUrl && (
          <ConversationComposerUrlHighlightLayer
            ref={composerInputHighlightRef}
            segments={composerInputSegments}
          />
        )}
        <ConversationComposerInput
          ref={textareaRef}
          rows={1}
          value={value}
          onChange={(event) => {
            let nextValue = event.target.value
            let nextSelectionStart = event.target.selectionStart
            const inputEvent = event.nativeEvent as InputEvent
            if (
              inputEvent.inputType === "insertFromPaste" ||
              inputEvent.inputType === "insertFromPasteAsQuotation"
            ) {
              const pastedLocks = getConversationComposerPastedUrlLocks(
                value,
                nextValue
              )
              if (pastedLocks.length > 0) {
                const separated = insertSpaceAfterPastedUrl(
                  nextValue,
                  nextSelectionStart,
                  pastedLocks
                )
                if (separated) {
                  nextValue = separated.value
                  nextSelectionStart = separated.caret
                  pendingComposerSelectionRef.current = {
                    value: nextValue,
                    caret: nextSelectionStart,
                  }
                }
                setComposerUrlLocks((current) => {
                  const currentLocks =
                    current.value === value
                      ? current.locks
                      : shiftConversationComposerUrlLocks(
                          current.locks,
                          current.value,
                          value
                        )
                  return {
                    value: nextValue,
                    locks: [
                      ...shiftConversationComposerUrlLocks(
                        currentLocks,
                        value,
                        nextValue
                      ),
                      ...pastedLocks,
                    ],
                  }
                })
              }
            }
            setHasComposerInputSelection(false)
            setSlashPanel(null)
            setDismissedSlashValue(null)
            setDismissedSkillValue(null)
            setDismissedTaskReferenceValue(null)
            setTaskReferenceCaret(nextSelectionStart)
            if (
              !textOnly &&
              capabilitiesAvailable &&
              !onTaskReferencesChange &&
              !attachmentActionDisabled &&
              isCapabilityMenuShortcutInsertion(
                latestValueRef.current,
                nextValue,
                nextSelectionStart
              )
            ) {
              setKnowledgeMenuOpen(false)
              handleCapabilityMenuOpenChange(true)
              return
            }
            latestValueRef.current = nextValue
            onValueChange(nextValue)
          }}
          onKeyDown={handleKeyDown}
          onSelect={handleInputSelection}
          onClick={handleInputSelectionState}
          onKeyUp={handleInputSelectionState}
          onBlur={handleInputSelectionState}
          onPaste={handlePaste}
          onScroll={(event) => {
            const highlight = composerInputHighlightRef.current
            if (highlight) highlight.scrollTop = event.currentTarget.scrollTop
          }}
          aria-label={t("conversation.messageInput")}
          aria-describedby={
            submissionHint ? submissionBlockedMessageId : undefined
          }
          maxLength={maxLength}
          aria-controls={
            taskReferenceMenuOpen
              ? taskReferenceMenuId
              : skillMenuOpen
                ? "conversation-skill-command-menu"
                : slashMenuOpen
                  ? "conversation-slash-command-menu"
                  : undefined
          }
          placeholder={
            unavailableMessage
              ? undefined
              : t(
                  !value.trim() && hasPastedTextAttachment
                    ? "conversation.pastedTextAttachmentPlaceholder"
                    : goalMode
                      ? "conversation.goal.placeholder"
                      : planMode
                        ? "conversation.plan.placeholder"
                        : isRunning
                          ? "conversation.followUpPlaceholder"
                          : "conversation.placeholder",
                  { productName }
                )
          }
          disabled={interactionBlocked}
          readOnly={submitting}
          className={cn(
            "composer-input composer-input-textarea min-h-10 border-0 bg-transparent p-0 pr-3 text-[length:var(--app-font-13)] leading-5 shadow-none focus-visible:bg-transparent focus-visible:ring-0",
            hasComposerInputUrl && "composer-input-has-url",
            hasLeadingComposerInputUrl && "composer-input-has-leading-url",
            nativeSelectionVisible && "composer-input-native-selection"
          )}
        />
      </div>

      <div
        className="mt-1.5 flex min-w-0 flex-wrap items-end gap-x-3 gap-y-2 @min-[48rem]/conversation-workspace:mt-3"
        data-slot="composer-toolbar"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 @max-[28rem]/conversation-workspace:gap-x-1">
          {toolbarStart}
          {addContentAvailable && (
            <Popover
              open={menuOpen}
              onOpenChange={handleCapabilityMenuOpenChange}
            >
              <PopoverTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className={cn(
                      "composer-control -mx-1.5 h-7 gap-2 px-1.5 font-normal @max-[28rem]/conversation-workspace:gap-1 @max-[28rem]/conversation-workspace:text-xs",
                      modelPreferenceBlockingActions && "disabled:opacity-100"
                    )}
                    aria-label={t("conversation.addMenuTitle")}
                    disabled={attachmentActionDisabled}
                  />
                }
              >
                <DesignIcon
                  name="composer-add"
                  className="size-3.5 text-foreground"
                />
              </PopoverTrigger>
              <PopoverContent
                side="top"
                align="start"
                sideOffset={8}
                initialFocus={addMenuListRef}
                className="capability-picker-popover max-h-(--available-height) w-64 max-w-[calc(100vw-2rem)] gap-1 overflow-hidden rounded-xl border border-border p-2 ring-0"
              >
                <PopoverHeader className="sr-only">
                  <PopoverTitle>{t("conversation.addMenuTitle")}</PopoverTitle>
                </PopoverHeader>
                <Command className="min-h-0 gap-2 overflow-visible rounded-none bg-transparent p-1 [&_[data-slot=command-input-wrapper]]:shrink-0 [&_[data-slot=command-input-wrapper]]:p-0 [&_[data-slot=input-group]]:h-10! [&_[data-slot=input-group]]:bg-muted/40">
                  <CommandList
                    ref={addMenuListRef}
                    aria-label={t("conversation.addMenuTitle")}
                    className="-mr-3 max-h-128 min-h-0 pr-3 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-items]]:space-y-0.5 [&_[data-slot=command-group]]:p-0 [&_[data-slot=command-item]]:min-h-7 [&_[data-slot=command-item]]:rounded-md [&_[data-slot=command-item]]:py-0.5 [&_[data-slot=command-item]]:font-normal"
                  >
                    <CommandGroup aria-label={t("conversation.addGroup")}>
                      <CommandItem
                        value={t("conversation.attachFileMenuSearchValue")}
                        disabled={attachmentActionDisabled}
                        onSelect={openAttachmentFilePicker}
                      >
                        <span className="grid size-4 shrink-0 place-items-center">
                          <PaperclipIcon
                            aria-hidden="true"
                            className="size-4"
                          />
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[length:var(--app-font-13)]">
                          {t("conversation.attachFileMenuLabel")}
                        </span>
                      </CommandItem>
                      {onReferenceFile && (
                        <CommandItem
                          value={t(
                            "conversation.referenceFile.menuSearchValue"
                          )}
                          disabled={attachmentActionDisabled}
                          onSelect={openReferenceFilePicker}
                        >
                          <span className="grid size-4 shrink-0 place-items-center">
                            <FileInputIcon
                              aria-hidden="true"
                              className="size-4"
                            />
                          </span>
                          <span className="min-w-0 flex-1 truncate text-[length:var(--app-font-13)]">
                            {t("conversation.referenceFile.menuLabel")}
                          </span>
                        </CommandItem>
                      )}
                      {onTaskReferencesChange && (
                        <CommandItem
                          value={t("taskReferences.title")}
                          disabled={attachmentActionDisabled}
                          onSelect={() => {
                            setMenuOpen(false)
                            setTaskReferenceOpen(true)
                          }}
                        >
                          <span className="grid size-4 shrink-0 place-items-center">
                            <Link2Icon aria-hidden="true" className="size-4" />
                          </span>
                          <span className="min-w-0 flex-1 truncate text-[length:var(--app-font-13)]">
                            {t("taskReferences.title")}
                          </span>
                          <kbd
                            className="ml-auto text-xs text-muted-foreground"
                            aria-hidden="true"
                          >
                            @
                          </kbd>
                        </CommandItem>
                      )}
                      <CommandItem
                        value={t("conversation.attachFolderMenuSearchValue")}
                        disabled={attachmentActionDisabled}
                        onSelect={openAttachmentFolderPicker}
                      >
                        <span className="grid size-4 shrink-0 place-items-center">
                          <DesignIcon name="folder" className="size-4" />
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[length:var(--app-font-13)]">
                          {t("conversation.attachFolderMenuLabel")}
                        </span>
                      </CommandItem>
                      {!managedApplicationName && goalModeAvailable && (
                        <CommandItem
                          value={t("conversation.goal.menuSearchValue")}
                          title={t("conversation.goal.menuDescription")}
                          disabled={attachmentActionDisabled}
                          onSelect={enableGoalMode}
                        >
                          <span className="grid size-4 shrink-0 place-items-center">
                            <GoalIcon aria-hidden="true" className="size-4" />
                          </span>
                          <span className="min-w-0 flex-1" data-goal-labels="">
                            <span className="block truncate text-[length:var(--app-font-13)]">
                              {t("conversation.goal.menuLabel")}
                            </span>
                            <span className="sr-only">
                              {t("conversation.goal.menuDescription")}
                            </span>
                          </span>
                        </CommandItem>
                      )}
                      {planModeAvailable && (
                        <CommandItem
                          value={t("conversation.plan.menuSearchValue")}
                          title={t("conversation.plan.menuDescription")}
                          data-checked={planMode || undefined}
                          disabled={
                            attachmentActionDisabled || planModeDisabled
                          }
                          onSelect={togglePlanMode}
                        >
                          <span className="grid size-4 shrink-0 place-items-center">
                            <LightbulbIcon
                              aria-hidden="true"
                              className="size-4"
                            />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[length:var(--app-font-13)]">
                              {t("conversation.plan.menuLabel")}
                            </span>
                            <span className="sr-only">
                              {t("conversation.plan.menuDescription")}
                            </span>
                          </span>
                        </CommandItem>
                      )}
                    </CommandGroup>
                    {!managedApplicationName && capabilitiesAvailable && (
                      <>
                        <CommandSeparator />
                        <div
                          ref={skillsRowRef}
                          onPointerEnter={(event) => {
                            if (event.pointerType !== "touch") {
                              openCapabilityFlyout()
                            }
                          }}
                        >
                          <CommandGroup>
                            <CommandItem
                              value={capabilityMenuLabel}
                              onSelect={openCapabilityFlyout}
                              className="[&>svg:last-child]:hidden"
                            >
                              <span className="grid size-4 shrink-0 place-items-center">
                                <DesignIcon name="plugins" className="size-4" />
                              </span>
                              <span className="min-w-0 flex-1 truncate text-[length:var(--app-font-13)]">
                                {capabilityMenuLabel}
                              </span>
                              <ChevronRightIcon
                                aria-hidden="true"
                                className="ml-auto size-3.5 text-muted-foreground"
                              />
                            </CommandItem>
                          </CommandGroup>
                        </div>
                      </>
                    )}
                    {!managedApplicationName &&
                      showKnowledgeBaseButton &&
                          !knowledgeBasesUnsupported && (
                            <div
                              ref={knowledgeRowRef}
                              onPointerEnter={(event) => {
                                if (event.pointerType !== "touch") {
                                  openKnowledgeFlyout()
                                }
                              }}
                            >
                              <CommandGroup>
                                <CommandItem
                                  value={t("conversation.addKnowledgeBase")}
                                  onSelect={openKnowledgeFlyout}
                                  className="[&>svg:last-child]:hidden"
                                >
                                  <span className="grid size-4 shrink-0 place-items-center">
                                    <DesignIcon
                                      name="knowledge"
                                      className="size-4"
                                    />
                                  </span>
                                  <span className="min-w-0 flex-1 truncate text-[length:var(--app-font-13)]">
                                    {t("conversation.toolbarKnowledge")}
                                  </span>
                                  <ChevronRightIcon
                                    aria-hidden="true"
                                    className="ml-auto size-3.5 text-muted-foreground"
                                  />
                                </CommandItem>
                              </CommandGroup>
                            </div>
                          )}
                  </CommandList>
                </Command>
                {!managedApplicationName && capabilitiesAvailable && (
                  <Popover
                    open={capabilityPanelOpen}
                    onOpenChange={setCapabilityPanelOpen}
                  >
                    <PopoverContent
                      anchor={skillsRowRef}
                      side="right"
                      align="start"
                      sideOffset={8}
                      initialFocus={false}
                      className="capability-picker-popover w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-border p-2 ring-0"
                    >
                      <Command className="min-h-0 gap-2 overflow-visible rounded-none bg-transparent p-1">
                        <CommandInput
                          placeholder={t("conversation.capabilitySearch")}
                          className="text-[length:var(--app-font-13)]"
                        />
                        <CommandList className="-mr-3 max-h-128 min-h-0 pr-3 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-items]]:space-y-0.5 [&_[data-slot=command-group]]:p-0 [&_[data-slot=command-item]]:min-h-7 [&_[data-slot=command-item]]:rounded-md [&_[data-slot=command-item]]:py-0.5 [&_[data-slot=command-item]]:font-normal">
                          {capabilitiesLoading && (
                            <div className="page-state" role="status">
                              <LoaderCircleIcon
                                className="size-3.5 animate-spin"
                                aria-hidden="true"
                              />
                              {t("common.loading")}
                            </div>
                          )}
                          {capabilitiesError && (
                            <div className="search-error" role="alert">
                              <p>{t("conversation.capabilityUnavailable")}</p>
                              {onRetryCapabilities && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="secondary"
                                  className="mt-2"
                                  onClick={onRetryCapabilities}
                                >
                                  {t("common.retry")}
                                </Button>
                              )}
                            </div>
                          )}
                          {!capabilitiesLoading &&
                            !capabilitiesError &&
                            capabilityGroups.length > 0 && (
                              <CommandEmpty>
                                {t("conversation.noCapabilities")}
                              </CommandEmpty>
                            )}
                          {!capabilitiesLoading &&
                            !capabilitiesError &&
                            capabilityGroups.length === 0 && (
                              <div
                                data-slot="command-empty"
                                className="py-6 text-center text-[length:var(--app-font-13)] font-medium"
                              >
                                {t("conversation.noCapabilities")}
                              </div>
                            )}
                          {!capabilitiesLoading &&
                            !capabilitiesError &&
                            capabilityGroups.map(({ type, items }) => (
                              <CommandGroup
                                key={type}
                                heading={t(
                                  type === "plugin"
                                    ? "conversation.pluginGroup"
                                    : "conversation.skillGroup"
                                )}
                              >
                                {items.map((capability) => {
                                  const selectable =
                                    canSelectConversationCapability(capability)
                                  const presentation = capabilityPresentation(
                                    capability,
                                    t,
                                    productName
                                  )
                                  return (
                                    <CommandItem
                                      key={capability.id}
                                      value={`${capability.name} ${presentation.name} ${presentation.description ?? ""}`}
                                      title={
                                        presentation.description ??
                                        presentation.name
                                      }
                                      data-checked={
                                        selectedIds.includes(capability.id) ||
                                        undefined
                                      }
                                      disabled={
                                        submitting ||
                                        !selectable ||
                                        requiredIds.includes(capability.id)
                                      }
                                      onSelect={() => {
                                        if (selectable) {
                                          handleCapabilitySelect(capability.id)
                                        }
                                      }}
                                    >
                                      <span className="grid size-4 shrink-0 place-items-center [&>img]:size-3.5">
                                        <ConversationCapabilityMenuIcon
                                          capability={capability}
                                        />
                                      </span>
                                      <span
                                        className="min-w-0 flex-1"
                                        data-capability-labels=""
                                      >
                                        <span
                                          className="block truncate text-[length:var(--app-font-13)]"
                                          data-capability-name=""
                                          title={presentation.name}
                                        >
                                          {presentation.name}
                                        </span>
                                        {presentation.description && (
                                          <span
                                            className="sr-only"
                                            data-capability-description=""
                                          >
                                            {presentation.description}
                                          </span>
                                        )}
                                      </span>
                                      {capability.is_builtin && (
                                        <span className="sr-only">
                                          {t("capability.builtIn")}
                                        </span>
                                      )}
                                    </CommandItem>
                                  )
                                })}
                              </CommandGroup>
                            ))}
                        </CommandList>
                      </Command>
                    </PopoverContent>
                  </Popover>
                )}
                {!managedApplicationName &&
                  showKnowledgeBaseButton &&
                  !knowledgeBasesUnsupported && (
                    <Popover
                      open={knowledgeMenuOpen}
                      onOpenChange={setKnowledgeMenuOpen}
                    >
                      <PopoverContent
                        anchor={knowledgeRowRef}
                        side="right"
                        align="start"
                        sideOffset={8}
                        initialFocus={false}
                        className="capability-picker-popover w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-border p-2 ring-0"
                      >
                        {knowledgeSearchUnavailable ? (
                          <div className="flex items-start gap-2.5 p-1">
                            <TriangleAlertIcon
                              className="mt-0.5 size-4 shrink-0 text-destructive"
                              aria-hidden="true"
                            />
                            <div className="min-w-0">
                              <p className="text-[length:var(--app-font-13)] font-medium">
                                {t(
                                  "knowledge.searchCapability.unavailableTitle"
                                )}
                              </p>
                              <p className="mt-1 text-xs leading-5 text-[var(--app-muted)]">
                                {t(
                                  getKnowledgeSearchUnavailableDescriptionKey(
                                    knowledgeSearchCapability
                                  )
                                )}
                              </p>
                            </div>
                          </div>
                        ) : (
                          <Command className="min-h-0 gap-2 overflow-visible rounded-none bg-transparent p-1">
                            <CommandInput
                              placeholder={t(
                                "conversation.knowledgeBaseSearch"
                              )}
                              className="text-[length:var(--app-font-13)]"
                            />
                            <CommandList className="-mr-3 max-h-128 min-h-0 pr-3 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-items]]:space-y-0.5 [&_[data-slot=command-group]]:p-0 [&_[data-slot=command-item]]:min-h-7 [&_[data-slot=command-item]]:rounded-md [&_[data-slot=command-item]]:py-0.5 [&_[data-slot=command-item]]:font-normal">
                              {knowledgeBasesLoading && (
                                <div className="page-state" role="status">
                                  <LoaderCircleIcon
                                    className="size-3.5 animate-spin"
                                    aria-hidden="true"
                                  />
                                  {t("common.loading")}
                                </div>
                              )}
                              {knowledgeBasesError && (
                                <div className="search-error" role="alert">
                                  <p>
                                    {t(
                                      "conversation.knowledgeBasesUnavailable"
                                    )}
                                  </p>
                                  {onRetryKnowledgeBases && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="secondary"
                                      className="mt-2"
                                      onClick={onRetryKnowledgeBases}
                                    >
                                      {t("common.retry")}
                                    </Button>
                                  )}
                                </div>
                              )}
                              {!knowledgeBasesLoading &&
                                !knowledgeBasesError && (
                                  <CommandEmpty>
                                    {t("conversation.noKnowledgeBases")}
                                  </CommandEmpty>
                                )}
                              {!knowledgeBasesLoading &&
                                !knowledgeBasesError && (
                                  <CommandGroup>
                                    {knowledgeBases
                                      .filter(
                                        (knowledgeBase) =>
                                          knowledgeBase.lifecycle_status ===
                                            "active" &&
                                          knowledgeBase.availability_status ===
                                            "enabled"
                                      )
                                      .map((knowledgeBase) => {
                                        const checked =
                                          selectedKnowledgeBaseIds.includes(
                                            knowledgeBase.id
                                          )
                                        return (
                                          <CommandItem
                                            key={knowledgeBase.id}
                                            value={`${knowledgeBase.name} ${knowledgeBase.description ?? ""}`}
                                            data-checked={checked || undefined}
                                            disabled={submitting}
                                            onSelect={() =>
                                              toggleKnowledgeBase(
                                                knowledgeBase.id
                                              )
                                            }
                                          >
                                            <span className="grid size-4 shrink-0 place-items-center">
                                              <BookOpenIcon
                                                aria-hidden="true"
                                                className="size-4"
                                              />
                                            </span>
                                            <span
                                              className="flex min-w-0 flex-1 items-center gap-2"
                                              data-knowledge-base-labels=""
                                            >
                                              <span
                                                className="max-w-[48%] shrink-0 truncate text-[length:var(--app-font-13)] font-medium"
                                                data-knowledge-base-name=""
                                              >
                                                {knowledgeBase.name}
                                              </span>
                                              <span
                                                className="min-w-0 flex-1 truncate text-[length:var(--app-font-12)] font-normal text-[var(--app-muted)]"
                                                data-knowledge-base-description=""
                                              >
                                                {knowledgeBase.description ||
                                                  t("knowledge.noDescription")}
                                              </span>
                                            </span>
                                          </CommandItem>
                                        )
                                      })}
                                    {hasMoreKnowledgeBases &&
                                      onLoadMoreKnowledgeBases && (
                                        <div className="p-1">
                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="w-full"
                                            disabled={loadingMoreKnowledgeBases}
                                            onClick={onLoadMoreKnowledgeBases}
                                          >
                                            {loadingMoreKnowledgeBases && (
                                              <LoaderCircleIcon
                                                className="animate-spin"
                                                aria-hidden="true"
                                              />
                                            )}
                                            {t("knowledge.loadMore")}
                                          </Button>
                                        </div>
                                      )}
                                  </CommandGroup>
                                )}
                            </CommandList>
                          </Command>
                        )}
                      </PopoverContent>
                    </Popover>
                  )}
              </PopoverContent>
            </Popover>
          )}

          {!managedApplicationName && goalMode && (
            <>
              <span
                className="h-4 w-px shrink-0 bg-divider"
                data-slot="composer-separator"
                aria-hidden="true"
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="composer-control composer-goal-mode h-8 gap-1.5 px-1.5 font-normal @max-[28rem]/conversation-workspace:text-xs"
                aria-label={t("conversation.goal.disableMode")}
                disabled={attachmentActionDisabled}
                onClick={disableGoalMode}
              >
                <GoalIcon
                  className="size-[calc(var(--app-ui-font-size)+2px)] text-foreground"
                  aria-hidden="true"
                />
                <span>{t("conversation.goal.modeLabel")}</span>
                <XIcon className="size-3.5" aria-hidden="true" />
              </Button>
            </>
          )}

          {planMode && (
            <>
              <span
                className="h-4 w-px shrink-0 bg-divider"
                data-slot="composer-separator"
                aria-hidden="true"
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="composer-control composer-goal-mode h-8 gap-1.5 px-1.5 font-normal @max-[28rem]/conversation-workspace:text-xs"
                aria-label={t("conversation.plan.disableMode")}
                disabled={attachmentActionDisabled || planModeDisabled}
                onClick={togglePlanMode}
              >
                <LightbulbIcon
                  className="size-[calc(var(--app-ui-font-size)+2px)] text-foreground"
                  aria-hidden="true"
                />
                <span>{t("conversation.plan.modeLabel")}</span>
                <XIcon className="size-3.5" aria-hidden="true" />
              </Button>
            </>
          )}

          {projectPicker && (
            <div className="flex min-w-0 items-center gap-3 @max-[28rem]/conversation-workspace:gap-1 @max-[24rem]/conversation-workspace:max-w-24">
              <span
                aria-hidden="true"
                className="h-4 w-px shrink-0 bg-divider"
                data-slot="composer-separator"
              />
              {projectPicker}
            </div>
          )}
          {addContentAvailable && (
            <>
              <Input
                ref={fileInputRef}
                type="file"
                multiple
                aria-label={t("conversation.attach")}
                className="sr-only"
                disabled={attachmentActionDisabled}
                onChange={handleAttachmentInputChange}
              />
              <Input
                ref={directoryInputRef}
                type="file"
                multiple
                aria-label={t("conversation.attachFolder")}
                className="sr-only"
                disabled={attachmentActionDisabled}
                onChange={handleAttachmentInputChange}
              />
            </>
          )}
        </div>

        <div
          className="ml-auto flex min-w-0 flex-1 basis-64 items-end justify-end gap-3 @max-[48rem]/conversation-workspace:gap-1.5"
          data-testid="composer-primary-actions"
          data-slot="composer-primary-actions"
        >
          {(voice.phase === "recording" ||
            voice.phase === "stopping" ||
            voice.phase === "transcribing") && (
            <VoiceRecordingControls
              elapsedSeconds={voice.elapsedSeconds}
              waveform={voice.waveform}
              isProcessing={voice.phase !== "recording"}
              onWaveformTrackResize={voice.setWaveformTrackWidth}
              onStop={voice.stopRecording}
            />
          )}

          {localModelControl ?? (
            voice.phase === "idle" &&
            (!managedApplicationName || allowManagedApplicationModelSelection) &&
            modelPreference &&
            onModelPreferenceChange && (
              <ConversationModelSelector
                preference={modelPreference}
                pending={modelPreferencePending}
                contextUsage={modelContextUsage}
                contextBreakdown={modelContextBreakdown}
                onChange={onModelPreferenceChange}
              />
            )
          )}

          {!textOnly && voice.phase === "idle" && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    className="inline-flex"
                    role="group"
                    tabIndex={voiceAvailable ? undefined : 0}
                    aria-label={voiceAvailable ? undefined : t(voiceTooltipKey)}
                  />
                }
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className={cn(
                    "composer-control size-8",
                    voiceAvailable &&
                      !taskStartDisabled &&
                      modelPreferenceBlockingActions &&
                      "disabled:opacity-100",
                    !voiceAvailable && "text-muted-foreground opacity-50"
                  )}
                  aria-label={t("conversation.voice")}
                  disabled={
                    !voiceAvailable ||
                    taskStartDisabled ||
                    attachmentActionDisabled
                  }
                  onClick={() => {
                    onError(null)
                    voiceBaseValueRef.current = latestValueRef.current
                    voiceLastAppliedValueRef.current = latestValueRef.current
                    void voice.startRecording()
                  }}
                >
                  <DesignIcon
                    name="microphone"
                    className={voiceAvailable ? "text-foreground" : undefined}
                  />
                </Button>
              </TooltipTrigger>
              <ActionTooltipContent>
                {voiceNotConfigured ? (
                  <VoiceNotConfiguredHint />
                ) : (
                  t(voiceTooltipKey)
                )}
              </ActionTooltipContent>
            </Tooltip>
          )}

          {isRunning && !showSendButton && (
            <Button
              type="button"
              size="icon"
              className="send-button size-8 rounded-full"
              aria-label={t(
                interrupting ? "conversation.interrupting" : "conversation.stop"
              )}
              disabled={interrupting}
              onClick={onInterrupt}
            >
              {interrupting ? (
                <LoaderCircleIcon
                  className="size-3 animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <span
                  className="size-3 rounded-[2px] bg-current"
                  aria-hidden="true"
                />
              )}
            </Button>
          )}
          {showSendButton && (
            <Button
              type="submit"
              size="icon"
              className="send-button size-8 rounded-full"
              aria-label={t("conversation.send")}
              aria-keyshortcuts={sendShortcut && composerSendShortcuts[sendShortcut]}
              aria-disabled={!canSend}
              disabled={sendButtonDisabled}
              aria-busy={submitting || undefined}
            >
              {submitting ? (
                <LoaderCircleIcon className="animate-spin" aria-hidden="true" />
              ) : (
                <DesignIcon name="send" className="size-4.5" />
              )}
            </Button>
          )}
        </div>
      </div>
    </form>
  )
})
