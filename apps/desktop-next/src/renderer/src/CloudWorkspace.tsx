import type { ThreadPosition } from './threadWindow'
import { CONVERSATION_TURN_ACTIVE, DEFAULT_AI_HARNESS } from '@linksense/shared'
import { Bot, Globe } from 'lucide-react'
import { TranscriptViewMenu } from './TranscriptViewMenu'
import { useTranscriptViewControls } from './TranscriptViewContext'
import { sessionMarkdown, sessionMarkdownFileName } from './sessionMarkdown'
import { cloudAgentName } from './taskStart'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { LinkSenseConnectionState } from '../../shared/linksense'
import type {
  LinkSenseCloudConversation,
  LinkSenseCloudDetail,
  LinkSenseCloudEventMessage,
  LinkSenseCloudSendInput,
  LinkSenseCloudSteerInput,
  LinkSenseCloudStreamState,
  RunningMessageAction,
} from '../../shared/linksense'
import type {
  ConversationEvent,
  ConversationPlanReview,
  ConversationUserInputRequest,
  ConversationUserInputResponse,
  PublicKnowledgeCitation,
} from '@linksense/shared'
import type { ArtifactPreview } from '../../shared/protocol'
import type {
  LinkSenseCloudFile,
} from '../../shared/linksense'
import {
  CloudPlanReviewCard,
  CloudUserInputCard,
} from './CloudAttention'
import { TaskLocationPicker } from './ExecutionModeSwitch'
import { cloudAccount, type CloudHistory } from './useCloudHistory'
import { combineDraftText, draftKey, readDraft, saveDraft, type MentionSpan } from './taskDrafts'
import { useCloudModelPreference } from './useCloudModelPreference'
import { useDraftStorage } from './useDraftStorage'
import { userErrorMessage } from './errorPresentation'
import {
  cloudDraftFingerprint, consumeCloudSubmissionDraft, readableCloudError as readableError, submitCloudDraft,
  readCloudAnnotationUploads, saveCloudAnnotationUploads, type CloudAnnotationUpload,
  readCloudSubmission, saveCloudSubmission, type CloudSubmission, type CloudSubmissionFile,
} from './cloudSubmission'
import { appendRevisionRequest } from './previewRevision'
import { appendSuggestion } from './taskStart'
import { ChatSurface } from './ChatSurface'
import { ComposerSessionIdentity } from './ComposerContextBar'
import { useCloudSessionStats } from './useCloudSessionStats'
import { TaskSuggestions, TaskWelcome } from './TaskWelcome'
import { SessionReview } from './SessionReview'
import { Tooltip } from './Tooltip'
import { BrowserPanel, useInAppBrowser } from './BrowserWorkspace'
import { ContextUsageIndicator } from './ContextUsageIndicator'
import { promptWithQuotes, quoteCount, readPromptQuotes, type DraftQuote } from './promptQuotes'
import { SideChatPanel } from './SideChatPanel'
import { sideChatMessageForMain } from './sideChatMessage'
import type { SideChatTarget } from '../../shared/side-chat'
import { cloudDesktopBrowserScope, type BrowserAnnotationDraft } from '../../shared/in-app-browser'
import { pastedImageExtension, pastedImageLimit } from '../../shared/linksense'
import { DesktopTitlebar, type TitlebarNavigation } from './DesktopTitlebar'
import { CloudComposer } from './CloudComposer'
import {
  browserAnnotationFiles, browserAnnotationPrompt, useBrowserAnnotationDrafts,
  useBrowserAnnotationPageInfo,
} from './browserAnnotationBridge'
import { QueuedMessages, type QueuedMessageItem } from './RunningMessages'
import type { MessageDelivery } from './useComposer'
import {
  cloudSkills,
  resolveCloudKnowledge,
  cloudSteeringRequest,
  cloudTurnSelection,
  cloudResourceSelected,
  type CloudResource,
} from './cloudResources'
import { CloudFilePanel } from './CloudFilePanel'
import { createCloudWorkspaceFilesCache } from './cloudFilePresentation'
import { cloudFileReference, openCloudFileTab, restoreCloudFileTabs, type CloudPreviewTab } from './cloudFileTabs'
import {
  activateWorkbenchTab,
  changeWorkbenchTab,
  closeWorkbenchTab,
  emptyWorkbenchState,
  openWorkbenchTab,
  selectedTabForTask,
  setWorkbenchVisibility,
  type WorkbenchState,
} from './workbenchTabs'
import { useWorkspaceSplit } from './workspaceSplit'
import { useNextStepSuggestion } from './useNextStepSuggestion'
import {
  cloudAttachmentDraft,
  mergeCloudAttachments,
  stagedCloudAttachments,
  type CloudAttachmentDraft,
} from './cloudAttachments'
import {
  applyCloudEvent,
  cloudContextCompacting,
  cloudEventNeedsAuthoritativeRefresh,
  cloudOutputByMessage,
  cloudOutputByTurn,
  cloudSteerTarget,
  CLOUD_TASK_FAILED,
  isCloudAttentionEvent,
  isCloudTerminalEvent,
  transcriptFromCloud,
  type CloudTranscript,
} from './cloudEvents'
import {
  IconClose,
  IconSidebarToggle,
} from './icons'
import { Thread } from './Thread'
import { usePromptHistory } from './usePromptHistory'
import { Button, IconButton } from '@/components/ui/button'
import { Toast, ToastText } from '@/components/ui/toast'

const EMPTY_TRANSCRIPT: CloudTranscript = {
  messages: [],
  busy: false,
  title: null,
  status: null,
  activeTurnId: null,
  error: null,
  userInputRequests: [],
  planReviews: [],
  goal: null,
}
const emptyTurns: NonNullable<CloudTranscript['turns']> = []

interface CloudTaskView {
  draft: string
  mentions?: MentionSpan[]
  quotes?: DraftQuote[]
  resources?: CloudResource[]
  localAttachments: CloudAttachmentDraft[]
  previewTabs?: WorkbenchState<CloudPreviewTab>
}

type CloudFileInspection = { file: LinkSenseCloudFile } & (
  { preview: ArtifactPreview; error?: never } | { preview?: never; error: string }
)

interface Props {
  initialConversationId?: string | null
  /** Kept mounted while false so switching execution modes preserves cloud state. */
  visible?: boolean
  sidebarOpen: boolean
  onSidebarOpenChange: (open: boolean) => void
  connection: LinkSenseConnectionState | null
  runningMessageAction?: RunningMessageAction
  nextStepSuggestionsEnabled: boolean
  history: CloudHistory
  onCreated: (id: string) => void
  onChooseLocal: (text: string) => void
  incomingDraft: { text?: string; resource?: CloudResource } | null
  onReceiveDraft?: () => void
  onOpenSettings: () => void
  onOpenUsage?: () => void
  onRenameChat: (id: string, title: string) => Promise<void>
  onBrowseKnowledge: () => void
  navigation?: TitlebarNavigation
}

export function CloudWorkspace({
  initialConversationId = null,
  visible = true,
  sidebarOpen,
  onSidebarOpenChange,
  connection,
  runningMessageAction = 'queue',
  nextStepSuggestionsEnabled,
  history,
  onCreated,
  onChooseLocal,
  incomingDraft,
  onReceiveDraft,
  onOpenSettings,
  onOpenUsage,
  onRenameChat,
  onBrowseKnowledge,
  navigation,
}: Props) {
  const { t, i18n } = useTranslation()
  const { notify: transcriptNotify } = useTranscriptViewControls()
  const [includePageInfo] = useBrowserAnnotationPageInfo()
  const [reviewHost, setReviewHost] = useState<HTMLDivElement | null>(null)
  const { items, refresh: refreshList, updateSummary, add } = history
  const nextStepSuggestion = useNextStepSuggestion(nextStepSuggestionsEnabled)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selectedRef = useRef<string | null>(null)
  const [transcript, setTranscript] = useState<CloudTranscript>(EMPTY_TRANSCRIPT)
  const promptHistory = usePromptHistory(transcript.messages, selectedId)
  const transcriptRef = useRef<CloudTranscript>(EMPTY_TRANSCRIPT)
  const [detailLoading, setDetailLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const submittingTurn = useRef(false)
  const [cancelling, setCancelling] = useState(false)
  const [respondingRequestId, setRespondingRequestId] = useState<string | null>(null)
  const [reviewingPlanId, setReviewingPlanId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [mentions, setMentions] = useState<MentionSpan[]>()
  const [quotes, setQuotes] = useState<DraftQuote[]>([])
  // Two metadata requests can resolve before React commits either update.
  const attachmentList = useRef<CloudAttachmentDraft[]>([])
  const [attachments, commitAttachments] = useState<CloudAttachmentDraft[]>([])
  const setAttachments = useCallback((update: CloudAttachmentDraft[] | ((files: CloudAttachmentDraft[]) => CloudAttachmentDraft[])) => {
    const next = typeof update === 'function' ? update(attachmentList.current) : update
    attachmentList.current = next
    commitAttachments(next)
  }, [])
  const [resources, setResources] = useState<CloudResource[] | undefined>()
  const [modelLocked, setModelLocked] = useState(false)
  const [managedApplication, setManagedApplication] = useState(false)
  const pendingGuidance = useRef(new Map<string, LinkSenseCloudSteerInput>())
  const pendingSubmissions = useRef(new Map<string, CloudSubmission>())
  const annotationUploads = useRef(new Map<string, CloudAnnotationUpload[]>())
  const submittedAnnotations = useRef(new Map<string, { id: string; annotations: BrowserAnnotationDraft[] }>())
  const readSubmission = useCallback((key: string) =>
    pendingSubmissions.current.get(key) ?? readCloudSubmission(localStorage, key), [])
  const writeSubmission = useCallback((key: string, submission: CloudSubmission | null) => {
    if (submission) pendingSubmissions.current.set(key, submission)
    else pendingSubmissions.current.delete(key)
    saveCloudSubmission(localStorage, key, submission)
  }, [])
  const readAnnotationUploads = useCallback((key: string) =>
    annotationUploads.current.get(key) ?? readCloudAnnotationUploads(localStorage, key), [])
  const writeAnnotationUploads = useCallback((key: string, uploads: CloudAnnotationUpload[]) => {
    if (uploads.length) annotationUploads.current.set(key, uploads)
    else annotationUploads.current.delete(key)
    saveCloudAnnotationUploads(localStorage, key, uploads)
  }, [])
  const queueActionInFlight = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [streamState, setStreamState] = useState<LinkSenseCloudStreamState | null>(null)
  const [previewTabs, setPreviewTabs] = useState(emptyWorkbenchState<CloudPreviewTab>)
  const [previewResult, setPreviewResult] = useState<CloudFileInspection | null>(null)
  const [sideChat, setSideChat] = useState<SideChatTarget | null>(null)
  const annotationScope = cloudDesktopBrowserScope(cloudAccount(connection), selectedId)
  const browserAnnotationDrafts = useBrowserAnnotationDrafts(visible, annotationScope)
  const { replace: replaceAnnotations, removeSent: removeSentAnnotations } = browserAnnotationDrafts
  const annotationsChanged = useCallback((scope: string, conversationId: string, sent: BrowserAnnotationDraft[]) => {
    if (annotationScope !== cloudDesktopBrowserScope(scope, conversationId)) return false
    const included = browserAnnotationDrafts.annotations.filter(annotation => annotation.included !== false)
    return included.length !== sent.length || included.some(annotation => !sent.includes(annotation))
  }, [annotationScope, browserAnnotationDrafts.annotations])
  const finishAnnotations = useCallback((
    scope: string, conversationId: string, submission: CloudSubmission, stagedIds: readonly string[],
  ) => {
    const key = draftKey('cloud', conversationId, scope)
    const uploads = readAnnotationUploads(key)
    if (uploads.some(upload => submission.attachmentIds.includes(upload.fileId))) {
      writeAnnotationUploads(key, uploads.flatMap(upload => {
        if (!submission.attachmentIds.includes(upload.fileId)) return [upload]
        return stagedIds.includes(upload.fileId) ? [{ ...upload, accepted: true }] : []
      }))
    }
    const sent = submittedAnnotations.current.get(key)
    if (sent?.id !== submission.id) return
    submittedAnnotations.current.delete(key)
    removeSentAnnotations(sent.annotations, cloudDesktopBrowserScope(scope, conversationId))
  }, [readAnnotationUploads, removeSentAnnotations, writeAnnotationUploads])

  const stagedAttachmentsForDetail = useCallback((detail: LinkSenseCloudDetail, scope: string | null) => {
    const tracked = scope ? readAnnotationUploads(draftKey('cloud', detail.conversation.id, scope)) : []
    const hiddenIds = new Set([...tracked.map(upload => upload.fileId), ...(detail.startingTurn?.attachmentIds ?? [])])
    return stagedCloudAttachments(detail.files.filter(file => !hiddenIds.has(file.id)))
  }, [readAnnotationUploads])
  const browser = useInAppBrowser()
  const previewToggleRef = useRef<HTMLButtonElement>(null)
  const changeOrigin = useRef<HTMLButtonElement | null>(null)
  const changeRevision = useRef(0)
  const composerInput = useRef<HTMLElement>(null)
  const addReviewDraft = useCallback((request: string) => {
    const input = composerInput.current
    setDraft(previous => appendRevisionRequest(previous, request))
    requestAnimationFrame(() => input?.focus({ preventScroll: true }))
  }, [])
  const bringSideChatToMain = useCallback((text: string) => {
    const message = sideChatMessageForMain(t('conversationActions.sideChatOrigin'), text)
    if (!message) return
    setDraft(current => combineDraftText(current, message))
    requestAnimationFrame(() => composerInput.current?.focus({ preventScroll: true }))
  }, [t])
  const detailGeneration = useRef(0)
  const [composerSession, setComposerSession] = useState(0)
  const streamConversation = useRef<string | null>(null)
  const streamCursor = useRef<string | null>(null)
  const terminalTimer = useRef<number | null>(null)
  const attentionTimer = useRef<number | null>(null)
  const authoritativeTimer = useRef<number | null>(null)
  const pendingEvents = useRef<ConversationEvent[]>([])
  const eventFrame = useRef<number | null>(null)
  const rememberedViews = useRef(new Map<string, CloudTaskView>())
  const threadPositions = useRef(new Map<string, ThreadPosition>())
  const previousScope = useRef<string | null>(null)

  const signedIn =
    connection?.signedIn === true && connection.user !== null && connection.origin !== null
  const connectionScope = cloudAccount(connection)
  const reviewScope = connectionScope && selectedId
    ? `cloud:${connectionScope}:${selectedId}`
    : undefined
  useEffect(() => {
    nextStepSuggestion.clear()
  }, [connectionScope, nextStepSuggestion.clear, selectedId])
  const browserScope = cloudDesktopBrowserScope(connectionScope, selectedId)
  useLayoutEffect(() => {
    if (!visible) return
    browser.selectScope(browserScope)
  }, [browser.selectScope, browserScope, visible])
  const newTaskDraft = useRef<CloudTaskView | null>(null)
  const restoredScope = useRef<string | null>(null)
  const storageKey = connectionScope && connectionScope === restoredScope.current && !detailLoading
    ? draftKey('cloud', selectedId, connectionScope) : null
  const localAttachments = useMemo(() => attachments.filter(item => !item.fileId), [attachments])
  useDraftStorage(storageKey, draft, localAttachments, undefined, undefined, quotes, mentions)
  const selectedPreviewTab = connectionScope && previousScope.current === connectionScope
    ? selectedTabForTask(previewTabs, selectedId) : null
  const previewFile = selectedPreviewTab && 'file' in selectedPreviewTab ? selectedPreviewTab.file : null
  const previewOpen = selectedPreviewTab !== null && !previewTabs.hiddenByTask?.[selectedPreviewTab.taskId]
  const cloudFileCache = useRef(createCloudWorkspaceFilesCache()).current
  const cloudMentionFiles = useMemo(
    () => selectedId ? cloudFileCache.files(selectedId, transcript.messages) : undefined,
    [cloudFileCache, selectedId, transcript.messages],
  )
  const browserActive = browser.scopeId === browserScope && browser.visible && browser.tabActive
  const activeSideChat = sideChat?.taskId === selectedId ? sideChat : null
  const workbenchOpen = previewOpen || Boolean(activeSideChat) || browserActive
  const workbenchPanelKey = browserActive
    ? 'browser'
    : previewOpen ? 'file' : activeSideChat ? 'side-chat' : null
  const workspaceShellRef = useRef<HTMLDivElement | null>(null)
  const attachWorkspaceShell = useCallback((node: HTMLDivElement | null) => {
    workspaceShellRef.current = node
    setReviewHost(visible ? node : null)
  }, [visible])
  const workspaceSplit = useWorkspaceSplit({
    shellRef: workspaceShellRef,
    open: visible && workbenchOpen,
    panelKey: workbenchPanelKey,
    label: t('workbench.resizePanel'),
  })
  const currentPreview = previewResult?.file === previewFile ? previewResult : null
  const failedPreviewFile = currentPreview && currentPreview.error !== undefined ? currentPreview.file : null
  const cloudTasksAvailable =
    signedIn && connection?.bootstrap?.desktopCloudTasks === true
  const selectionRequired =
    signedIn && !selectedId && connection?.bootstrap?.selectionRequired === true
  const cloudLoading = signedIn && connection?.bootstrap === null
  const harness = (selectedId ? transcript.harness : connection?.bootstrap?.aiHarness) ?? DEFAULT_AI_HARNESS
  const missingSnapshot = !!selectedId && !transcript.harness
  const steerTarget = !cancelling && !sending && !attachments.length &&
      !resources?.some(item => item.kind === 'skill')
    ? cloudSteerTarget(transcript, harness)
    : null
  const canQueue = !!selectedId && transcript.busy && !cancelling &&
    !transcript.planReviews.some(review => review.status === 'pending' || review.status === 'preparing')
  const queueItems: QueuedMessageItem[] = (transcript.queuedMessages ?? []).map(item => ({
    ...item,
    state: item.status === 'waiting_previous_turn' ? undefined : item.status === 'steering' ? 'steering' : 'blocked',
  }))
  const cloudBlocker = !signedIn
    ? null
    : connection.bootstrap === null
      ? t('cloud.blocker.loadingCapabilities')
      : !cloudTasksAvailable
        ? t('cloud.blocker.disabled')
        : selectionRequired
          ? t('cloud.blocker.selectHarness')
          : null
  const canReadModels = visible && cloudTasksAvailable && !selectionRequired && !detailLoading
  const showModels = canReadModels && !modelLocked
  const models = useCloudModelPreference({
    harness,
    accountScope: connectionScope,
    conversationId: selectedId,
    enabled: canReadModels,
    locked: modelLocked,
    readContextWindow: modelLocked && !!transcript.contextUsage?.model && transcript.contextUsage.modelContextWindow === null,
    busy: sending,
  })
  const { isSaving: isSavingModel } = models
  const selectedModelId = models.preference?.selected_model
  const sessionModelId = transcript.busy
    ? transcript.turnModel ?? selectedModelId : selectedModelId ?? transcript.turnModel
  const sessionModel = models.preference?.models.find(model => model.id === sessionModelId)
  const turns = transcript.turns ?? emptyTurns
  const lastSettledTurnId = turns.findLast(turn => turn.status !== 'running')?.id
  const sessionStats = useCloudSessionStats(
    selectedId, connectionScope, visible && cloudTasksAvailable && !detailLoading && !missingSnapshot, transcript.busy, lastSettledTurnId,
  )
  const sessionProject = sessionStats?.project_name ?? (transcript.projectId ? t('sessionDetails.cloudProject') : null)
  const turnOutputs = useMemo(() => cloudOutputByTurn(sessionStats?.turn_outputs), [sessionStats?.turn_outputs])
  const outputTokensByMessage = useMemo(() => cloudOutputByMessage(transcript.messages, turnOutputs),
    [transcript.messages, turnOutputs])
  const cloudTurns = useMemo(() => ({ turns, turnOutputs }), [turns, turnOutputs])
  const needsModel = showModels && !transcript.busy && harness !== 'codex' &&
    models.preference?.configured === true && !models.preference.selected_model
  const checkingModel = showModels && !transcript.busy && harness !== 'codex' && models.loading
  const composerBlocker =
    cloudBlocker ?? (detailLoading || missingSnapshot ? t('cloud.blocker.loadingTask') : null)

  useEffect(() => {
    if (!visible || composerBlocker) return
    const frame = window.requestAnimationFrame(() => composerInput.current?.focus({ preventScroll: true }))
    return () => window.cancelAnimationFrame(frame)
  }, [composerBlocker, selectedId, visible])

  useEffect(() => {
    if (!visible || !connectionScope || selectedId || initialConversationId) return
    // Only a fresh task follows the server default. A failed background refresh
    // keeps the last verified value; creation always verifies the actual assignment.
    let pending = false
    const refresh = () => {
      if (pending || document.hidden) return
      pending = true
      void window.linksense.linksenseBootstrap().catch(() => undefined).finally(() => { pending = false })
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [visible, connectionScope, selectedId, initialConversationId])

  const commitTranscript = useCallback((next: CloudTranscript) => {
    transcriptRef.current = next
    setTranscript(next)
  }, [])

  useLayoutEffect(() => {
    const previous = previousScope.current
    previousScope.current = connectionScope
    restoredScope.current = connectionScope
    const saved = connectionScope ? readDraft(localStorage, draftKey('cloud', null, connectionScope)) : null
    if (previous !== connectionScope) {
      pendingGuidance.current.clear()
      setResources(undefined)
      setManagedApplication(false)
      rememberedViews.current.clear()
      newTaskDraft.current = saved ? { draft: saved.text, quotes: saved.quotes, localAttachments: [] } : null
      threadPositions.current.clear()
      setComposerSession(++detailGeneration.current)
      selectedRef.current = null
      setModelLocked(false)
      setSelectedId(null)
      setDraft(saved?.text ?? '')
      setMentions(saved?.mentions)
      setQuotes(saved?.quotes ?? [])
      setAttachments([])
      setPreviewTabs(emptyWorkbenchState())
      setPreviewResult(null)
      setSideChat(null)
      setError(saved?.fileNames.length ? t('start.reselect', { files: saved.fileNames.join(', ') }) : null)
      commitTranscript(EMPTY_TRANSCRIPT)
      setDetailLoading(false)
      setStreamState(null)
      streamConversation.current = null
      streamCursor.current = null
      void window.linksense.linksenseCloudStopEvents().catch(() => undefined)
    }
  }, [commitTranscript, connectionScope, setAttachments, t])

  useLayoutEffect(() => {
    if (!selectedId || selectedRef.current !== selectedId || detailLoading ||
        !connectionScope || previousScope.current !== connectionScope) return
    if (!draft && !quotes.length && !localAttachments.length && !previewTabs.tabs.length && !resources) {
      rememberedViews.current.delete(selectedId)
      return
    }
    rememberedViews.current.set(selectedId, {
      draft,
      mentions,
      quotes,
      resources,
      localAttachments,
      previewTabs: previewTabs.tabs.length ? previewTabs : undefined,
    })
  }, [localAttachments, connectionScope, detailLoading, draft, mentions, previewTabs, quotes, resources, selectedId])

  const rememberThreadScroll = useCallback((top: ThreadPosition | null) => {
    if (!selectedId) return
    if (top === null) threadPositions.current.delete(selectedId)
    else threadPositions.current.set(selectedId, top)
  }, [selectedId])

  const stopStream = useCallback(async () => {
    pendingEvents.current = []
    if (eventFrame.current !== null) window.cancelAnimationFrame(eventFrame.current)
    eventFrame.current = null
    streamConversation.current = null
    streamCursor.current = null
    setStreamState(null)
    await window.linksense.linksenseCloudStopEvents().catch(() => undefined)
  }, [])

  const startStream = useCallback(
    async (conversationId: string, cursor: string | null) => {
      streamConversation.current = conversationId
      streamCursor.current = cursor
      await window.linksense.linksenseCloudStartEvents(conversationId, cursor)
    },
    [],
  )

  const reconcileSubmission = useCallback(async (conversationId: string, scope: string, detail: LinkSenseCloudDetail) => {
    if (submittingTurn.current || !detail.acceptedSubmissionKeys?.length) return false
    const key = draftKey('cloud', conversationId, scope)
    const submission = readSubmission(key)
    if (!submission || !detail.acceptedSubmissionKeys.includes(submission.id)) return false
    const generation = detailGeneration.current
    const view = rememberedViews.current.get(conversationId)
    const saved = readDraft(localStorage, key)
    const draft = view ? {
      text: view.draft, quotes: view.quotes, mentions: view.mentions,
      fileNames: view.localAttachments.map(file => file.name),
    } : saved
    const unchanged = draft && await cloudDraftFingerprint(draft) === submission.draftFingerprint
    if (submittingTurn.current || generation !== detailGeneration.current || previousScope.current !== scope ||
        selectedRef.current !== conversationId || readSubmission(key)?.id !== submission.id) return false
    const sent = submittedAnnotations.current.get(key)
    if (unchanged && view === rememberedViews.current.get(conversationId) &&
        !annotationsChanged(scope, conversationId, sent?.id === submission.id ? sent.annotations : [])) {
      setDraft(current => current === draft.text ? '' : current)
      setQuotes(current => JSON.stringify(current) === JSON.stringify(draft.quotes ?? []) ? [] : current)
      setMentions(current => JSON.stringify(current) === JSON.stringify(draft.mentions) ? undefined : current)
      if (!view && JSON.stringify(readDraft(localStorage, key)) === JSON.stringify(saved)) {
        saveDraft(localStorage, key, { text: '', fileNames: [] })
      }
    }
    setAttachments(current => current.filter(file => !file.fileId || !submission.attachmentIds.includes(file.fileId)))
    finishAnnotations(scope, conversationId, submission, detail.files.filter(file => file.status === 'staged').map(file => file.id))
    writeSubmission(key, null)
    return true
  }, [annotationsChanged, finishAnnotations, readSubmission, setAttachments, writeSubmission])

  const refreshDetail = useCallback(
    async (conversationId: string, replaceTranscript: boolean, syncAttachments = false) => {
      const generation = detailGeneration.current
      const current = transcriptRef.current
      const detail = await window.linksense.linksenseCloudGet(conversationId, connectionScope ?? undefined)
      const confirmed = connectionScope && await reconcileSubmission(conversationId, connectionScope, detail)
      if (generation !== detailGeneration.current || selectedRef.current !== conversationId) return
      if (syncAttachments) {
        setAttachments(current => [...stagedAttachmentsForDetail(detail, connectionScope), ...current.filter(file => !file.fileId)])
      }
      // A terminal refresh can resolve after the user already sent the next prompt.
      if (current.activeTurnId !== transcriptRef.current.activeTurnId ||
          current.busy !== transcriptRef.current.busy) return
      const next = transcriptFromCloud(detail, transcriptRef.current)
      if (replaceTranscript || confirmed || !transcriptRef.current.messages.length) {
        commitTranscript(next)
      } else {
        commitTranscript({ ...next, messages: transcriptRef.current.messages })
      }
      updateSummary(conversationId, detail.conversation)
    },
    [commitTranscript, connectionScope, reconcileSubmission, setAttachments, stagedAttachmentsForDetail, updateSummary],
  )

  const scheduleTerminalRefresh = useCallback(
    (conversationId: string) => {
      if (authoritativeTimer.current !== null) {
        window.clearTimeout(authoritativeTimer.current)
        authoritativeTimer.current = null
      }
      if (terminalTimer.current !== null) window.clearTimeout(terminalTimer.current)
      terminalTimer.current = window.setTimeout(() => {
        terminalTimer.current = null
        if (selectedRef.current !== conversationId) return
        void refreshDetail(conversationId, true).then(() => {
          const current = transcriptRef.current
          const reply = current.messages.findLast(message =>
            message.role === 'assistant' && message.status === 'done' && message.cloudTurnId)
          if (current.status === 'completed' && !current.busy && reply?.cloudTurnId) {
            nextStepSuggestion.request({
              location: 'cloud',
              targetId: conversationId,
              turnId: reply.cloudTurnId,
              agent: current.harness,
            })
          }
        }).catch(() => undefined)
        void refreshList(false)
      }, 220)
    },
    [nextStepSuggestion.request, refreshDetail, refreshList],
  )

  const scheduleAuthoritativeRefresh = useCallback(
    (conversationId: string) => {
      if (authoritativeTimer.current !== null) window.clearTimeout(authoritativeTimer.current)
      authoritativeTimer.current = window.setTimeout(() => {
        authoritativeTimer.current = null
        if (selectedRef.current !== conversationId) return
        void refreshDetail(conversationId, true).catch(() => undefined)
      }, 0)
    },
    [refreshDetail],
  )

  const scheduleAttentionRefresh = useCallback(
    (conversationId: string) => {
      if (attentionTimer.current !== null) window.clearTimeout(attentionTimer.current)
      attentionTimer.current = window.setTimeout(() => {
        attentionTimer.current = null
        if (selectedRef.current !== conversationId) return
        void refreshDetail(conversationId, false).catch(() => undefined)
      }, 160)
    },
    [refreshDetail],
  )

  const flushEvents = useCallback(() => {
    eventFrame.current = null
    const events = pendingEvents.current
    pendingEvents.current = []
    if (events.length === 0) return
    const conversationId = selectedRef.current
    if (!conversationId) return
    let next = transcriptRef.current
    let terminal = false
    let attention = false
    let authoritative = false
    for (const event of events) {
      if (cloudEventNeedsAuthoritativeRefresh(next, event)) authoritative = true
      next = applyCloudEvent(next, event)
      if (event.event_type === 'conversation.title.updated') {
        const payload = event.payload as { title?: unknown }
        if (typeof payload.title === 'string') {
          updateSummary(conversationId, { title: payload.title, title_source: 'generated' })
        }
      }
      if (isCloudTerminalEvent(event)) terminal = true
      if (isCloudAttentionEvent(event) ||
          event.event_type === 'conversation.pending_request.updated' ||
          event.event_type === 'conversation.pending_request.cancelled') attention = true
      if (event.event_type === 'conversation.status.changed' && next.status) {
        updateSummary(conversationId, { execution_status: next.status })
      }
      if (next.harness === 'pi' && event.event_type === 'conversation.status.changed' &&
          next.status === 'running') attention = true
      if (event.sse_event_id) streamCursor.current = event.sse_event_id
    }
    commitTranscript(next)
    if (terminal) {
      if (next.status) updateSummary(conversationId, { execution_status: next.status })
      scheduleTerminalRefresh(conversationId)
    } else if (authoritative) {
      scheduleAuthoritativeRefresh(conversationId)
    }
    if (attention && !terminal) scheduleAttentionRefresh(conversationId)
  }, [
    commitTranscript,
    scheduleAttentionRefresh,
    scheduleAuthoritativeRefresh,
    scheduleTerminalRefresh,
    updateSummary,
  ])

  const queueEvent = useCallback(
    (message: LinkSenseCloudEventMessage) => {
      if (message.conversationId !== selectedRef.current) return
      pendingEvents.current.push(message.event)
      if (eventFrame.current === null) {
        eventFrame.current = window.requestAnimationFrame(flushEvents)
      }
    },
    [flushEvents],
  )

  // Callback identities in the event reducer change when the selected task or
  // annotation scope changes. Keep the IPC subscription and its live event
  // stream mounted across those renders instead of tearing both down.
  const queueEventRef = useRef(queueEvent)
  useLayoutEffect(() => {
    queueEventRef.current = queueEvent
  }, [queueEvent])

  useEffect(() => {
    const offEvent = window.linksense.onLinkSenseCloudEvent(message => {
      queueEventRef.current(message)
    })
    const offState = window.linksense.onLinkSenseCloudStreamState(state => {
      if (state.conversationId !== selectedRef.current) return
      setStreamState(state)
      if (state.state === 'stopped' && state.error) setError(readableError(state.error))
    })
    return () => {
      offEvent()
      offState()
      if (eventFrame.current !== null) window.cancelAnimationFrame(eventFrame.current)
      if (terminalTimer.current !== null) window.clearTimeout(terminalTimer.current)
      if (attentionTimer.current !== null) window.clearTimeout(attentionTimer.current)
      if (authoritativeTimer.current !== null) window.clearTimeout(authoritativeTimer.current)
      void window.linksense.linksenseCloudStopEvents().catch(() => undefined)
    }
  }, [])

  const openCloudFile = useCallback((file: LinkSenseCloudFile, retry = false) => {
    if (!cloudFileReference(file) || file.conversation_id !== selectedRef.current) return
    browser.deactivate()
    setPreviewTabs(current => openCloudFileTab(current, file, retry ? file : failedPreviewFile))
  }, [browser.deactivate, failedPreviewFile])

  const openCloudChanges = (messageId: string | undefined, path: string | undefined, trigger: HTMLButtonElement) => {
    if (!selectedId) return
    browser.deactivate()
    changeOrigin.current = trigger
    const revision = ++changeRevision.current
    setPreviewTabs(current => openWorkbenchTab(current, changeWorkbenchTab({
      taskId: selectedId, label: t('changeReview.title'), messageId, path, revision,
    })))
  }

  useEffect(() => {
    if (!previewFile) return
    const reference = cloudFileReference(previewFile)
    if (!reference) return
    let current = true
    void window.linksense.linksenseCloudInspectFile(reference)
      .then(preview => {
        if (current) setPreviewResult({ file: previewFile, preview })
      })
      .catch(error => {
        if (current) setPreviewResult({ file: previewFile, error: readableError(error) })
      })
    return () => { current = false }
  }, [previewFile])

  const selectConversation = useCallback(
    async (conversationId: string) => {
      if (conversationId === selectedRef.current && transcriptRef.current.harness) {
        if (window.innerWidth < 760) onSidebarOpenChange(false)
        return
      }
      const generation = ++detailGeneration.current
      setComposerSession(generation)
      const remembered = rememberedViews.current.get(conversationId)
      const saved = connectionScope ? readDraft(localStorage, draftKey('cloud', conversationId, connectionScope)) : null
      selectedRef.current = conversationId
      setModelLocked(true)
      setSelectedId(conversationId)
      setDraft(remembered?.draft ?? saved?.text ?? '')
      setMentions(remembered ? remembered.mentions : saved?.mentions)
      setQuotes(remembered?.quotes ?? saved?.quotes ?? [])
      setResources(remembered?.resources)
      setManagedApplication(false)
      setAttachments(remembered?.localAttachments ?? [])
      setPreviewTabs(emptyWorkbenchState())
      setPreviewResult(null)
      setError(!remembered && saved?.fileNames.length ? t('start.reselect', { files: saved.fileNames.join(', ') }) : null)
      setDetailLoading(true)
      commitTranscript(EMPTY_TRANSCRIPT)
      if (window.innerWidth < 760) onSidebarOpenChange(false)
      await stopStream()
      try {
        const detail = await window.linksense.linksenseCloudGet(conversationId, connectionScope ?? undefined)
        if (connectionScope && await reconcileSubmission(conversationId, connectionScope, detail) &&
            generation === detailGeneration.current) setError(null)
        if (generation !== detailGeneration.current) return
        commitTranscript(transcriptFromCloud(detail))
        const managed = detail.conversation.managedApplication === true
        setModelLocked(detail.conversation.modelLocked === true)
        setManagedApplication(managed)
        const ids = detail.conversation.selected_knowledge_base_ids ?? []
        const selection = managed ? undefined : remembered?.resources ?? (ids.length
          ? ids.map(id => ({ id, kind: 'knowledge' as const, name: '', checking: true }))
          : undefined)
        setResources(selection)
        if (selection?.some(item => item.checking)) {
          const active = () => generation === detailGeneration.current
          void resolveCloudKnowledge(selection, id => window.linksense.linksenseKnowledgeGet(id), active)
            .then(results => {
              if (active()) setResources(current => current?.map(item =>
                item.checking ? results.get(item.id) ?? item : item))
            })
        }
        setAttachments([...stagedAttachmentsForDetail(detail, connectionScope), ...(remembered?.localAttachments ?? [])])
        if (remembered?.previewTabs) {
          setPreviewTabs(restoreCloudFileTabs(remembered.previewTabs, conversationId, detail.files))
        }
        await startStream(conversationId, detail.lastEventId)
      } catch (error) {
        if (generation === detailGeneration.current) setError(readableError(error))
      } finally {
        if (generation === detailGeneration.current) setDetailLoading(false)
      }
    },
    [commitTranscript, connectionScope, onSidebarOpenChange, reconcileSubmission, setAttachments, stagedAttachmentsForDetail, startStream, stopStream, t],
  )

  useLayoutEffect(() => {
    if (!selectedId && connectionScope && !sending && !detailLoading) {
      newTaskDraft.current = { draft, mentions, quotes, localAttachments: attachments, resources }
    }
  }, [selectedId, draft, mentions, quotes, attachments, resources, connectionScope, sending, detailLoading])

  useEffect(() => {
    if (!signedIn) return
    if (initialConversationId) {
      if (selectedRef.current !== initialConversationId) void selectConversation(initialConversationId)
      return
    }
    if (selectedRef.current !== null) {
      setComposerSession(++detailGeneration.current)
      selectedRef.current = null
      setModelLocked(false)
      setSelectedId(null)
      setDraft(newTaskDraft.current?.draft ?? '')
      setMentions(newTaskDraft.current?.mentions)
      setQuotes(newTaskDraft.current?.quotes ?? [])
      setAttachments(newTaskDraft.current?.localAttachments ?? [])
      setResources(newTaskDraft.current?.resources)
      setManagedApplication(false)
      setPreviewTabs(emptyWorkbenchState())
      setPreviewResult(null)
      setError(null)
      setDetailLoading(false)
      commitTranscript(EMPTY_TRANSCRIPT)
      void stopStream()
    }
    if (incomingDraft) {
      const { text, resource } = incomingDraft
      if (text) setDraft(current => combineDraftText(current, text))
      if (resource) {
        setResources(current => cloudResourceSelected(current ?? [], resource)
          ? current : [...(current ?? []), resource])
      }
      onReceiveDraft?.()
    }
  }, [initialConversationId, signedIn, selectConversation, incomingDraft, onReceiveDraft, commitTranscript, setAttachments, stopStream])

  const addPickedFiles = useCallback(
    (picked: Parameters<typeof mergeCloudAttachments>[1]) => {
      if (picked.length === 0) return
      const merged = mergeCloudAttachments(attachmentList.current, picked)
      setAttachments(merged.attachments)
      if (merged.duplicates > 0) {
        setError(
          t('cloud.errors.duplicateAttachments', {
            count: merged.duplicates,
          }),
        )
      }
    },
    [setAttachments, t],
  )

  const addDroppedFiles = useCallback(
    async (files: File[]) => {
      const generation = detailGeneration.current
      setError(null)
      const images = attachmentList.current.filter(item => item.pastedImage)
      let imageBytes = images.reduce((total, item) => total + item.size, 0)
      const paths: string[] = []
      const pasted: Parameters<typeof mergeCloudAttachments>[1] = []
      let ignored = false
      for (const file of files) {
        const path = await window.linksense.pathForFile(file)
        if (path) paths.push(path)
        else if (pastedImageExtension(file.type) && file.size > 0 && imageBytes + file.size <= pastedImageLimit) {
          imageBytes += file.size
          pasted.push({ path: null, name: file.name || `image.${pastedImageExtension(file.type)}`,
            size: file.size, mimeType: file.type, pastedImage: file })
        } else ignored = true
      }
      try {
        const picked = await Promise.all(paths.map(path => window.linksense.linksenseCloudFileMetadata(path)))
        if (generation === detailGeneration.current) {
          addPickedFiles([...picked, ...pasted])
          if (ignored) setError(t('cloud.errors.dropNeedsPath'))
        }
      } catch (error) {
        if (generation === detailGeneration.current) setError(readableError(error))
      }
    },
    [addPickedFiles, t],
  )

  const suggestTask = async (prompt: string, needsFile: boolean) => {
    const generation = detailGeneration.current
    try {
      if (needsFile && !attachments.length) {
        const paths = await window.linksense.pickFiles()
        if (!paths.length) return
        const files = await Promise.all(paths.map(path => window.linksense.linksenseCloudFileMetadata(path)))
        if (generation !== detailGeneration.current) return
        addPickedFiles(files)
      }
      setDraft(previous => appendSuggestion(previous, prompt))
      composerInput.current?.focus({ preventScroll: true })
    } catch {
      if (generation === detailGeneration.current) setError(t('start.pickFailed'))
    }
  }

  const removeAttachment = useCallback(
    async (id: string) => {
      const generation = detailGeneration.current
      const attachment = attachmentList.current.find(item => item.id === id)
      const conversationId = selectedRef.current
      if (attachment?.fileId && conversationId && connectionScope) {
        try {
          await window.linksense.linksenseCloudRemoveAttachment(conversationId, attachment.fileId, connectionScope)
        } catch (error) {
          if (generation === detailGeneration.current) setError(readableError(error))
          return
        }
      }
      if (generation === detailGeneration.current) setAttachments(current => current.filter(item => item.id !== id))
    },
    [connectionScope, setAttachments],
  )

  const saveCloudFile = useCallback(async (file: LinkSenseCloudFile) => {
    const reference = cloudFileReference(file)
    if (!reference) return false
    return window.linksense.linksenseCloudSaveFile(reference)
  }, [])

  const toggleCloudPreview = () => {
    if (!selectedId) return
    if (!previewOpen) browser.deactivate()
    setPreviewTabs(current => setWorkbenchVisibility(current, selectedId, !previewOpen))
    if (previewOpen) previewToggleRef.current?.focus()
  }

  const closeCloudPreviewTab = (key: string) => {
    if (selectedPreviewTab?.key === key && previewTabs.tabs.length === 1) {
      const origin = 'file' in selectedPreviewTab ? null : changeOrigin.current
      requestAnimationFrame(() => {
        if (origin?.isConnected) origin.focus({ preventScroll: true })
        if (document.activeElement !== origin) composerInput.current?.focus({ preventScroll: true })
      })
    }
    setPreviewTabs(current => closeWorkbenchTab(current, key))
  }

  const requestPreviewRevision = (request: string) => {
    toggleCloudPreview()
    addReviewDraft(request)
  }

  const steer = useCallback(async (turnId: string): Promise<boolean> => {
    nextStepSuggestion.clear()
    const conversationId = selectedRef.current
    if (browserAnnotationDrafts.annotations.some(annotation => annotation.included !== false)) return false
    const text = promptWithQuotes(quotes, draft)
    if (!conversationId || !connectionScope || !text ||
        cloudSteerTarget(transcriptRef.current, harness) !== turnId) return false
    const input = cloudSteeringRequest(
      { conversationId, turnId, text, accountScope: connectionScope },
      pendingGuidance.current.get(conversationId),
    )
    pendingGuidance.current.set(conversationId, input)
    setSending(true)
    setError(null)
    try {
      await window.linksense.linksenseCloudSteer(input)
      if (previousScope.current !== connectionScope) return true
      pendingGuidance.current.delete(conversationId)
      if (conversationId !== selectedRef.current) {
        const saved = rememberedViews.current.get(conversationId)
        if (saved?.draft === draft && saved.quotes === quotes)
          rememberedViews.current.set(conversationId, { ...saved, draft: '', mentions: undefined, quotes: [] })
        return true
      }
      setDraft(current => current === draft ? '' : current)
      setQuotes(current => current === quotes ? [] : current)
      const current = transcriptRef.current
      if (current.activeTurnId === turnId) {
        commitTranscript({
          ...current,
          messages: [...current.messages, {
            id: input.idempotencyKey, task_id: conversationId, role: 'user', agent: harness,
            parts: [{ type: 'text', text }], created_at: new Date().toISOString(), status: 'done',
          }],
        })
      }
      return true
    } catch (error) {
      if (conversationId === selectedRef.current && previousScope.current === connectionScope) {
        setError(userErrorMessage(error, t, t('cloud.resources.steerFailed')))
      }
      return false
    } finally {
      setSending(false)
    }
  }, [browserAnnotationDrafts, commitTranscript, connectionScope, draft, harness, includePageInfo,
    nextStepSuggestion.clear, quotes, t])

  const send = useCallback(async (delivery: MessageDelivery = 'send'): Promise<boolean> => {
    nextStepSuggestion.clear()
    const includedAnnotations = browserAnnotationDrafts.annotations.filter(annotation => annotation.included !== false)
    const text = browserAnnotationPrompt(includedAnnotations, promptWithQuotes(quotes, draft), { includePageInfo })
    const annotationFiles = includedAnnotations.flatMap(annotation => browserAnnotationFiles([annotation]).map(file => ({
      annotation,
      attachment: cloudAttachmentDraft({ path: null, name: file.name, size: file.size, mimeType: file.type, pastedImage: file }),
    })))
    const files: CloudSubmissionFile[] = [...attachments.map(attachment => ({ attachment })), ...annotationFiles]
    const outgoingAttachments = files.map(file => file.attachment)
    if (
      (!text && outgoingAttachments.length === 0) ||
      !cloudTasksAvailable ||
      !connectionScope ||
      composerBlocker ||
      needsModel || checkingModel ||
      isSavingModel() ||
      sending || submittingTurn.current || queueActionInFlight.current
    ) {
      return false
    }
    if (delivery === 'steer') return steerTarget ? steer(steerTarget) : false
    const queuing = delivery === 'queue'
    if (queuing ? !canQueue || !transcriptRef.current.busy : transcriptRef.current.busy) return false
    if (resources?.some(item => item.unavailable || item.checking)) return false
    const selection = cloudTurnSelection(resources ?? [])
    const retained = resources?.filter(item => item.kind === 'knowledge')
    const now = new Date().toISOString()
    const userMessageId = `cloud-local-user-${crypto.randomUUID()}`
    const assistantMessageId = `cloud-local-assistant-${crypto.randomUUID()}`
    let conversationId = selectedRef.current
    const before = transcriptRef.current
    const generation = detailGeneration.current
    const sameAccount = () => previousScope.current === connectionScope
    const sameView = () => sameAccount() && generation === detailGeneration.current
    const sameComposer = () => sameAccount() && selectedRef.current === conversationId
    const outgoingIds = new Set(outgoingAttachments.map(file => file.id))
    if (terminalTimer.current !== null) {
      window.clearTimeout(terminalTimer.current)
      terminalTimer.current = null
    }
    if (attentionTimer.current !== null) {
      window.clearTimeout(attentionTimer.current)
      attentionTimer.current = null
    }
    if (authoritativeTimer.current !== null) {
      window.clearTimeout(authoritativeTimer.current)
      authoritativeTimer.current = null
    }
    submittingTurn.current = true
    setSending(true)
    setError(null)
    if (!queuing) commitTranscript({
      ...transcriptRef.current,
      turnModel: selectedModelId ?? null,
      messages: [
        ...transcriptRef.current.messages,
        {
          id: userMessageId,
          task_id: conversationId ?? '',
          role: 'user',
          agent: harness,
          selected_capabilities: resources?.filter(item => item.kind === 'skill').map(item => ({ id: item.id, name: item.name, type: 'skill' })),
          selected_knowledge_base_ids: resources?.filter(item => item.kind === 'knowledge').map(item => item.id),
          parts: [
            ...(text ? [{ type: 'text' as const, text }] : []),
            ...outgoingAttachments.map(attachment => ({
              type: 'file' as const,
              path: attachment.path ?? attachment.name,
              name: attachment.name,
            })),
          ],
          created_at: now,
          status: 'done',
        },
        {
          id: assistantMessageId,
          task_id: conversationId ?? '',
          role: 'assistant',
          agent: harness,
          parts: [],
          created_at: now,
          status: 'streaming',
        },
      ],
      busy: true,
      status: 'pending',
      activeTurnId: null,
      error: null,
    })
    let uploadingId: string | null = null
    let attemptedDelivery: 'send' | 'queue' | undefined
    const removeOptimisticTurn = () => {
      const current = transcriptRef.current
      commitTranscript({
        ...current,
        messages: current.messages.filter(message => message.id !== userMessageId && message.id !== assistantMessageId),
        ...(current.status === 'pending' && !current.activeTurnId ? { busy: before.busy, status: before.status } : {}),
      })
    }
    try {
      if (!conversationId) {
        const created = await window.linksense.linksenseCloudCreate(connectionScope)
        conversationId = created.id
        if (!sameAccount()) return false
        const assigned = created.ai_harness ?? DEFAULT_AI_HARNESS
        if (sameView()) {
          if (browserAnnotationDrafts.annotations.length) {
            replaceAnnotations(browserAnnotationDrafts.annotations, cloudDesktopBrowserScope(connectionScope, created.id))
            replaceAnnotations([])
          }
          selectedRef.current = created.id
          commitTranscript({ ...transcriptRef.current, conversationId: created.id, harness: assigned,
            collaborationMode: created.collaboration_mode })
          setModelLocked(created.modelLocked === true)
          setSelectedId(created.id)
          onCreated(created.id)
        }
        newTaskDraft.current = null
        add(created)
        if (sameView()) await startStream(created.id, null)
        saveDraft(localStorage, draftKey('cloud', null, connectionScope), { text: '', fileNames: [] })
        // An administrator may have changed the default while this draft was open.
        // Let the user review the actual model and resources before uploading anything.
        if (assigned !== harness) throw new Error(t('start.agentChanged', { name: cloudAgentName[assigned] }))
      } else if (sameView() && streamConversation.current !== conversationId) {
        await startStream(conversationId, streamCursor.current)
      }
      const input: LinkSenseCloudSendInput = {
        conversationId, text, accountScope: connectionScope, ...selection,
        collaborationMode: transcriptRef.current.conversationId === conversationId
          ? transcriptRef.current.collaborationMode ?? 'default' : before.collaborationMode ?? 'default',
      }
      const key = draftKey('cloud', conversationId, connectionScope)
      const rememberAnnotations = (submission: CloudSubmission) => {
        if (includedAnnotations.length) submittedAnnotations.current.set(key, { id: submission.id, annotations: includedAnnotations })
        else submittedAnnotations.current.delete(key)
      }
      const { submission, confirmed, receipt } = await submitCloudDraft(window.linksense, {
        input,
        delivery: queuing ? 'queue' : 'send',
        draft: { text: draft, quotes, mentions, fileNames: [] },
        files,
        previous: readSubmission(key),
        annotationUploads: readAnnotationUploads(key),
        hasCurrentAccount: sameAccount,
        saveAnnotationUploads: uploads => writeAnnotationUploads(key, uploads),
        saveSubmission: submission => {
          attemptedDelivery = submission.delivery
          rememberAnnotations(submission)
          writeSubmission(key, submission)
        },
        onUpload: (attachment, fileId) => {
          uploadingId = fileId ? null : attachment.id
          if (sameComposer()) {
            setAttachments(current => current.map(item => {
              if (item.id !== attachment.id) return item
              return fileId
                ? { ...item, state: 'uploaded', fileId, pastedImage: undefined }
                : { ...item, state: 'uploading' }
            }))
          } else if (fileId && sameAccount()) {
            const remembered = rememberedViews.current.get(input.conversationId)
            if (remembered) rememberedViews.current.set(input.conversationId, {
              ...remembered, localAttachments: remembered.localAttachments.filter(file => file.id !== attachment.id),
            })
          }
        },
      })
      rememberAnnotations(submission)
      const changedAnnotations = annotationsChanged(connectionScope, conversationId, includedAnnotations)
      if (!changedAnnotations) await consumeCloudSubmissionDraft(localStorage, key, submission)
      const staged = confirmed?.files.filter(file => file.status === 'staged').map(file => file.id) ??
        (receipt?.status === 'starting' ? submission.attachmentIds : [])
      finishAnnotations(connectionScope, conversationId, submission, staged)
      writeSubmission(key, null)
      if (!sameAccount()) return true
      if (sameComposer()) {
        if (!changedAnnotations) {
          setDraft(current => current === draft ? '' : current)
          setMentions(current => current === mentions ? undefined : current)
          setQuotes(current => current === quotes ? [] : current)
        }
        setResources(current => current === resources ? retained?.length ? retained : undefined : current)
        setAttachments(current => current.filter(file => !outgoingIds.has(file.id)))
      }
      if (sameView()) {
        if (confirmed) {
          commitTranscript(transcriptFromCloud(confirmed, transcriptRef.current))
          updateSummary(conversationId, confirmed.conversation)
        } else if (receipt) {
          const status = transcriptRef.current.status
          const terminal = status === 'completed' || status === 'failed' || status === 'interrupted'
          commitTranscript({
            ...transcriptRef.current,
            activeTurnId: terminal ? null : receipt.turnId,
            status: terminal ? status : status === 'running' || receipt.status === 'running' ? 'running' : 'pending',
            busy: !terminal,
          })
          if (!terminal && harness === 'pi' && receipt.status === 'running') scheduleAttentionRefresh(conversationId)
        } else {
          if (!queuing) removeOptimisticTurn()
          scheduleAttentionRefresh(conversationId)
        }
      } else {
        const remembered = rememberedViews.current.get(conversationId)
        if (remembered?.draft === draft && remembered.quotes === quotes) {
          rememberedViews.current.set(conversationId, {
            ...remembered,
            draft: '',
            mentions: undefined,
            quotes: [],
            resources: retained?.length ? retained : undefined,
            localAttachments: remembered.localAttachments.filter(file => !outgoingIds.has(file.id)),
          })
        }
        if (sameComposer()) scheduleAttentionRefresh(conversationId)
      }
      if (!confirmed && submission.delivery === 'send') updateSummary(conversationId, {
        execution_status: sameView() && !transcriptRef.current.busy ? transcriptRef.current.status ?? 'idle' : 'running',
        last_run_at: now,
        updated_at: now,
      })
      return true
    } catch (error) {
      if (!sameAccount()) return false
      if (uploadingId) {
        const failed = (item: CloudAttachmentDraft): CloudAttachmentDraft =>
          item.id === uploadingId ? { ...item, state: 'error' } : item
        if (sameComposer()) setAttachments(current => current.map(failed))
        else if (conversationId) {
          const remembered = rememberedViews.current.get(conversationId)
          if (remembered) rememberedViews.current.set(conversationId, {
            ...remembered, localAttachments: remembered.localAttachments.map(failed),
          })
        }
      }
      if (!sameView()) return false
      if (!queuing) removeOptimisticTurn()
      const message = readableError(error)
      const activeTurnRejection = CONVERSATION_TURN_ACTIVE + ': '
      if (message.startsWith(activeTurnRejection)) {
        setError(message.slice(activeTurnRejection.length))
        if (conversationId) scheduleAttentionRefresh(conversationId)
      } else if (message === 'CLOUD_ANNOTATION_STAGED') setError(t('cloud.errors.annotationStaged'))
      else if (message === 'CLOUD_ATTACHMENT_REQUIRED') setError(t('cloud.errors.chooseLocalFile'))
      else if (attemptedDelivery === 'queue') {
        const hint = message.startsWith('PENDING_REQUEST_LIMIT_REACHED:')
          ? 'runningMessages.queueFull' : queuing ? 'runningMessages.queueFailed' : 'runningMessages.queueUncertain'
        setError(userErrorMessage(error, t, t(hint)))
      } else setError(message)
      if ((queuing || attemptedDelivery === 'queue') && conversationId) scheduleAttentionRefresh(conversationId)
      return false
    } finally {
      submittingTurn.current = false
      setSending(false)
    }
  }, [
    add,
    annotationsChanged,
    onCreated,
    attachments,
    browserAnnotationDrafts,
    setAttachments,
    cloudTasksAvailable,
    commitTranscript,
    connectionScope,
    draft,
    finishAnnotations,
    mentions,
    quotes,
    resources,
    steer,
    steerTarget,
    canQueue,
    harness,
    composerBlocker,
    needsModel,
    checkingModel,
    selectedModelId,
    scheduleAttentionRefresh,
    isSavingModel,
    readAnnotationUploads,
    readSubmission,
    replaceAnnotations,
    sending,
    startStream,
    t,
    updateSummary,
    writeAnnotationUploads,
    writeSubmission,
    nextStepSuggestion.clear,
  ])

  const handleQueueAction = async (pendingId: string, action: 'recall' | 'start') => {
    const conversationId = selectedRef.current
    if (!conversationId || !connectionScope || sending || queueActionInFlight.current) return
    const generation = detailGeneration.current
    const sameAccount = () => previousScope.current === connectionScope
    const sameView = () => sameAccount() && generation === detailGeneration.current
    queueActionInFlight.current = true
    try {
      const recalled = await window.linksense.linksenseCloudQueueAction({
        conversationId, accountScope: connectionScope, pendingId, action,
      })
      if (!sameAccount()) return
      if (recalled) {
        const knowledge = recalled.knowledgeBaseIds.map((id): CloudResource => ({
          id, kind: 'knowledge', name: id, checking: true,
        }))
        const [verifiedKnowledge, skills] = await Promise.all([
          resolveCloudKnowledge(knowledge, id => window.linksense.linksenseKnowledgeGet(id), sameAccount),
          recalled.priorityCapabilityIds.length
            ? window.linksense.linksenseCapabilities({ view: 'available', type: 'skill' }).then(
                page => cloudSkills(page.items), () => [],
              )
            : [],
        ])
        if (!sameAccount()) return
        const restored: CloudResource[] = [
          ...recalled.priorityCapabilityIds.map((id): CloudResource => skills.find(skill => skill.id === id) ??
            { kind: 'skill', id, name: id, unavailable: true }),
          ...knowledge.map(item => verifiedKnowledge.get(item.id) ?? item),
        ]
        const mergeResources = (current: CloudResource[] = []) =>
          [...current, ...restored.filter(item => !cloudResourceSelected(current, item))]
        const prompt = readPromptQuotes(recalled.text)
        const excerpts = prompt.quotes.map(text => ({ id: crypto.randomUUID(), text, note: '' }))
        if (sameView()) {
          setDraft(current => combineDraftText(prompt.body, current))
          setQuotes(current => [...excerpts, ...current])
          setResources(mergeResources)
          composerInput.current?.focus({ preventScroll: true })
        } else {
          const remembered = rememberedViews.current.get(conversationId)
          const draft = combineDraftText(prompt.body, remembered?.draft ?? '')
          const quotes = [...excerpts, ...(remembered?.quotes ?? [])]
          rememberedViews.current.set(conversationId, {
            ...remembered, draft, quotes, resources: mergeResources(remembered?.resources),
            localAttachments: remembered?.localAttachments ?? [],
          })
          saveDraft(localStorage, draftKey('cloud', conversationId, connectionScope), {
            text: draft, quotes, fileNames: remembered?.localAttachments?.map(file => file.name) ?? [],
          })
        }
      }
      if (sameView()) {
        const current = transcriptRef.current
        commitTranscript({
          ...current, queuedMessages: current.queuedMessages?.filter(item => item.id !== pendingId),
        })
        try {
          await refreshDetail(conversationId, action === 'start', !!recalled)
        } catch {
          if (sameView()) scheduleAttentionRefresh(conversationId)
        }
      }
    } finally {
      queueActionInFlight.current = false
    }
  }

  const cancel = useCallback(async () => {
    const conversationId = selectedRef.current
    if (!conversationId || cancelling) return
    setCancelling(true)
    setError(null)
    try {
      let turnId = transcriptRef.current.activeTurnId
      if (!turnId) {
        const detail = await window.linksense.linksenseCloudGet(conversationId)
        turnId =
          detail.startingTurn?.id ??
          [...detail.turns].reverse().find(turn => turn.status === 'running')?.id ??
          null
      }
      if (!turnId) throw new Error(t('cloud.errors.turnStarting'))
      await window.linksense.linksenseCloudInterrupt(conversationId, turnId)
    } catch (error) {
      setError(readableError(error))
    } finally {
      setCancelling(false)
    }
  }, [cancelling, t])

  const respondToInput = useCallback(
    async (
      request: ConversationUserInputRequest,
      response: ConversationUserInputResponse,
    ): Promise<boolean> => {
      const conversationId = selectedRef.current
      if (!conversationId || respondingRequestId) return false
      setRespondingRequestId(request.id)
      setError(null)
      try {
        await window.linksense.linksenseCloudRespondToInput(
          conversationId,
          request.id,
          response,
        )
        await refreshDetail(conversationId, false)
        return true
      } catch (error) {
        setError(readableError(error))
        return false
      } finally {
        setRespondingRequestId(null)
      }
    },
    [refreshDetail, respondingRequestId],
  )

  const reviewPlan = useCallback(
    async (
      review: ConversationPlanReview,
      action: 'implement' | 'revise' | 'skip' | 'exit',
      feedback?: string,
    ): Promise<boolean> => {
      const conversationId = selectedRef.current
      if (!conversationId || reviewingPlanId) return false
      setReviewingPlanId(review.id)
      setError(null)
      try {
        await window.linksense.linksenseCloudReviewPlan({
          conversationId,
          reviewId: review.id,
          action,
          ...(feedback ? { feedback } : {}),
          ...(action === 'implement' || action === 'revise'
            ? { idempotencyKey: crypto.randomUUID() }
            : {}),
        })
        await refreshDetail(conversationId, false)
        return true
      } catch (error) {
        setError(readableError(error))
        return false
      } finally {
        setReviewingPlanId(null)
      }
    },
    [refreshDetail, reviewingPlanId],
  )

  const openWeb = useCallback(() => {
    if (!connection?.origin) return
    void window.linksense.openExternal(connection.origin).catch(error => {
      setError(readableError(error))
    })
  }, [connection?.origin])

  const openCitation = useCallback((citation: PublicKnowledgeCitation) => {
    if (!connection?.origin) return
    const url = `${connection.origin.replace(/\/$/u, '')}/knowledge-citations/${encodeURIComponent(citation.citation_id)}`
    void window.linksense.openExternal(url).catch(error => setError(readableError(error)))
  }, [connection?.origin])

  const summary = items.find(item => item.id === selectedId)
  const manualTitle = summary?.title_source === 'manual' ? summary.title : null
  useEffect(() => {
    const current = transcriptRef.current
    if (manualTitle && current.conversationId === selectedId &&
        (current.title !== manualTitle || current.title_source !== 'manual')) {
      commitTranscript({ ...current, title: manualTitle, title_source: 'manual' })
    }
  }, [commitTranscript, manualTitle, selectedId, transcript.conversationId])

  const selected = summary ??
    (transcript.title
      ? ({
          id: selectedId ?? '',
          title: transcript.title,
          project_id: null,
          execution_status: transcript.status ?? 'idle',
          last_turn_status: null,
          has_unread_completion: false,
          last_run_at: null,
          created_at: '',
          updated_at: '',
        } satisfies LinkSenseCloudConversation)
      : null)

  const unread = selected?.has_unread_completion
  const updated = selected?.updated_at
  useEffect(() => {
    if (!unread || !connectionScope || !selectedId || !visible || detailLoading || transcript.busy ||
        !transcript.messages.length) return
    // Only acknowledge a visible, loaded result. Never mark a background stream as read.
    const acknowledge = () => {
      if (document.hidden) return
      document.removeEventListener('visibilitychange', acknowledge)
      void window.linksense.linksenseCloudMarkRead(selectedId, connectionScope).then(
        hasUnread => updateSummary(selectedId, { has_unread_completion: hasUnread }),
        () => { /* Keep the unread flag. Reopening the task retries the acknowledgment. */ },
      )
    }
    document.addEventListener('visibilitychange', acknowledge)
    acknowledge()
    return () => document.removeEventListener('visibilitychange', acknowledge)
  }, [selectedId, connectionScope, visible, detailLoading, transcript.busy, transcript.messages.length,
    unread, updated, updateSummary])

  const title =
    selected?.title ||
    (selectedId ? t('cloud.title.task') : t('app.newChat'))
  const streamWarning =
    streamState?.conversationId === selectedId && streamState.state === 'reconnecting'
      ? streamState.error
        ? t('cloud.stream.reconnectingWithError', { error: streamState.error })
        : t('cloud.stream.reconnecting')
      : null
  const rawNotice = error ?? transcript.error ?? streamWarning
  const notice =
    rawNotice === CLOUD_TASK_FAILED
      ? t('cloud.errors.taskFailed')
      : rawNotice
  const activeRequests = transcript.userInputRequests.filter(
    request => request.status === 'pending' || request.status === 'answering',
  )
  const activeReviews = transcript.planReviews.filter(
    review => review.status === 'preparing' || review.status === 'pending',
  )
  const planText = (review: ConversationPlanReview): string | null => {
    const message = transcript.messages.find(
      candidate => candidate.id === review.plan_message_id,
    )
    if (!message) return null
    const text = message.parts
      .filter(part => part.type === 'text')
      .map(part => part.type === 'text' ? part.text : '')
      .join('\n')
      .trim()
    return text || null
  }
  const attentionContent =
    activeReviews.length > 0 || activeRequests.length > 0 ? (
      <div className="cloud-attention-stack grid gap-2.5 max-w-[calc(var(--column)+16px)] mt-4 mx-auto mb-1 px-6 [@container_main-workspace_(max-width:580px)]:px-[var(--workspace-gutter)]">
        {activeReviews.map(review => (
          <CloudPlanReviewCard
            key={review.id}
            review={review}
            planText={planText(review)}
            submitting={reviewingPlanId === review.id}
            onAction={(action, feedback) => reviewPlan(review, action, feedback)}
          />
        ))}
        {activeRequests.map(request => (
          <CloudUserInputCard
            key={request.id}
            request={request}
            submitting={respondingRequestId === request.id}
            onSubmit={response => respondToInput(request, response)}
          />
        ))}
      </div>
    ) : undefined

  const locationPicker = (
    <TaskLocationPicker location="cloud" onChange={() => { onChooseLocal(draft); setDraft('') }} disabled={sending} />
  )

  const exportCloudMarkdown = async () => {
    if (!selectedId || !connectionScope) return
    try {
      const detail = await window.linksense.linksenseCloudExportHistory(selectedId, connectionScope)
      const exportedMessages = transcriptFromCloud(detail).messages
      const markdown = sessionMarkdown(
        exportedMessages,
        {
          title,
          source: 'cloud',
          taskId: selectedId,
          project: sessionProject,
          agent: cloudAgentName[harness],
          model: sessionModel?.display_name ?? sessionModelId,
          exportedAt: new Date().toISOString(),
        },
        t,
        i18n.language,
      )
      const saved = await window.linksense.saveMarkdown(
        markdown,
        sessionMarkdownFileName(title || t('sessionExport.untitled')),
      )
      if (saved) transcriptNotify(t('sessionExport.saved'))
    } catch {
      setError(t('sessionExport.saveError'))
    }
  }
  return (
      <main className={`main cloud-app${visible ? '' : ' is-hidden'}`} aria-hidden={!visible} inert={!visible}>
        <DesktopTitlebar
          title={title}
          renameKey={selectedId ?? 'draft'}
          onRename={selectedId && selected?.title && connectionScope ? async nextTitle => {
            await onRenameChat(selectedId, nextTitle)
          } : undefined}
          sidebarOpen={sidebarOpen}
          onOpenSidebar={() => onSidebarOpenChange(true)}
          navigation={navigation}
          actions={
            <>
              {streamState?.conversationId === selectedId && (
                <span
                  className={`cloud-connection inline-flex items-center gap-[5px] text-subtle text-[10.5px] [&>span]:w-1.5 [&>span]:h-1.5 [&>span]:rounded-full [&>span]:bg-current state-${streamState.state}`}
                >
                  <span aria-hidden="true" />
                  {streamState.state === 'connected'
                    ? t('cloud.stream.live')
                    : streamState.state === 'reconnecting'
                      ? t('cloud.stream.reconnecting')
                      : t('cloud.stream.offline')}
                </span>
              )}
              {visible && selectedId && (
                <Tooltip label={t('transcriptView.menuLabel')}>
                  <TranscriptViewMenu onExport={() => void exportCloudMarkdown()} />
                </Tooltip>
              )}
              {visible && selectedId && connectionScope && !detailLoading && !missingSnapshot && !cloudBlocker && (
                <Tooltip label={t('workspace.reviewTitle')}>
                  <SessionReview key={reviewScope} source="cloud" taskId={selectedId} title={title} messages={transcript.messages}
                    tokenUsage={sessionStats?.tokens ?? null} cloudTurns={cloudTurns}
                    host={reviewHost} previewOpen={previewOpen || Boolean(activeSideChat) || browserActive}
                    projectName={sessionProject} agentName={cloudAgentName[harness]}
                    modelName={sessionModel?.display_name ?? sessionModelId}
                    onOpen={file => { if (file.kind === 'cloud') openCloudFile(file.file) }}
                    onOpenChanges={(path, trigger) => openCloudChanges(undefined, path, trigger)} />
                </Tooltip>
              )}
              <Tooltip label={t('inAppBrowser.title')}>
                <IconButton
                  type="button"
                  className="browser-toggle"
                  aria-label={t('inAppBrowser.title')}
                  aria-pressed={browserActive}
                  onClick={() => void browser.toggle().catch(() => undefined)}
                >
                  <Globe size={17} aria-hidden="true" />
                </IconButton>
              </Tooltip>
              {selectedPreviewTab && !browserActive && (
                <Tooltip label={t('filePreview.cloudAria')}>
                  <IconButton
                    type="button"
                    className="preview-toggle"
                    ref={previewToggleRef}
                    aria-label={t('filePreview.cloudAria')}
                    aria-pressed={previewOpen}
                    onClick={toggleCloudPreview}
                  >
                    <IconSidebarToggle open={previewOpen} className="preview-toggle-icon" size={17} />
                  </IconButton>
                </Tooltip>
              )}
            </>
          }
        />

        <div
          ref={attachWorkspaceShell}
          className={`workspace-shell flex-1 min-h-0 grid relative [--workspace-splitter-size:6px] grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]${workbenchOpen ? ' has-workbench' : ''}${workspaceSplit.customWidth ? ' has-custom-workbench' : ''}`}
          style={workspaceSplit.style}
        >
          <div className="cloud-workspace min-w-0 min-h-0 flex flex-col">
            {!signedIn ? (
              <section className="cloud-gate min-h-0 flex-1 grid place-items-center p-4">
                <div className="connection-state cloud-gate-card w-[min(510px,100%)] p-3 text-center [&_h1]:mt-0 [&_h1]:mx-0 [&_h1]:mb-2 [&_h1]:text-ink [&_h1]:text-[var(--desktop-page-title)] [&_h1]:font-[630] [&_h1]:tracking-[-0.025em] [&_h1]:leading-[1.2] [&_p]:m-0 [&_p]:text-muted [&_p]:text-[13px] [&_p]:leading-[1.6]">
                  <h1>{t('start.connectTitle')}</h1>
                  <p>{t('start.cloudDetail')}</p>
                  <div className="cloud-gate-actions flex flex-wrap justify-center gap-2 mt-3.5">
                    {locationPicker}
                    <Button bare type="button" className="cloud-primary min-h-9 py-2 px-3.5 rounded-[10px] text-[12.5px] font-semibold border border-edge bg-brand text-accent-fg hover:brightness-106" onClick={onOpenSettings}>
                      {t('cloud.gate.connect')}
                    </Button>
                  </div>
                </div>
              </section>
            ) : cloudLoading ? (
              <section className="cloud-gate min-h-0 flex-1 grid place-items-center p-4">
                <div className="cloud-detail-loading m-auto flex items-center gap-2 text-subtle text-[13px]" role="status">
                  <span className="cloud-spinner inline-block w-[13px] h-[13px] border-2 border-[color-mix(in_srgb,currentColor_24%,transparent)] border-t-current rounded-full" aria-hidden="true" />
                  {t('cloud.blocker.loadingCapabilities')}
                </div>
              </section>
            ) : cloudBlocker ? (
              <section className="cloud-gate min-h-0 flex-1 grid place-items-center p-4">
                <div className="connection-state cloud-gate-card w-[min(510px,100%)] p-3 text-center [&_h1]:mt-0 [&_h1]:mx-0 [&_h1]:mb-2 [&_h1]:text-ink [&_h1]:text-[var(--desktop-page-title)] [&_h1]:font-[630] [&_h1]:tracking-[-0.025em] [&_h1]:leading-[1.2] [&_p]:m-0 [&_p]:text-muted [&_p]:text-[13px] [&_p]:leading-[1.6]">
                  <h1>
                    {selectionRequired
                      ? t('cloud.gate.chooseHarness')
                      : t('cloud.gate.unavailable')}
                  </h1>
                  <p>{cloudBlocker}</p>
                  <div className="cloud-gate-actions flex flex-wrap justify-center gap-2 mt-3.5">
                    {locationPicker}
                    <Button bare type="button" className="cloud-primary min-h-9 py-2 px-3.5 rounded-[10px] text-[12.5px] font-semibold border border-edge bg-brand text-accent-fg hover:brightness-106" onClick={openWeb}>
                      {t('cloud.gate.openWeb')}
                    </Button>
                    <Button bare type="button" className="cloud-secondary min-h-9 py-2 px-3.5 rounded-[10px] text-[12.5px] font-semibold border border-edge text-muted hover:bg-hover hover:text-ink" onClick={onOpenSettings}>
                      {t('cloud.gate.settings')}
                    </Button>
                  </div>
                </div>
              </section>
            ) : (
              <ChatSurface
                draft={selectedId === null && !detailLoading}
                thread={
                  missingSnapshot && !detailLoading && selectedId ? (
                    <div className="cloud-detail-loading m-auto flex items-center gap-2 text-subtle text-[13px]">
                      <Button bare type="button" className="cloud-secondary min-h-9 py-2 px-3.5 rounded-[10px] text-[12.5px] font-semibold border border-edge text-muted hover:bg-hover hover:text-ink" onClick={() => void selectConversation(selectedId)}>
                        {t('cloud.list.retry')}
                      </Button>
                    </div>
                  ) : detailLoading ? (
                    <div className="cloud-detail-loading m-auto flex items-center gap-2 text-subtle text-[13px]" role="status">
                      <span className="cloud-spinner inline-block w-[13px] h-[13px] border-2 border-[color-mix(in_srgb,currentColor_24%,transparent)] border-t-current rounded-full" aria-hidden="true" />
                      {t('cloud.detailLoading')}
                    </div>
                  ) : (
                    <Thread
                      key={`cloud-${selectedId ?? 'new'}`}
                      visible={visible}
                      onQuote={quotes.length < quoteCount && !composerBlocker ? quote => {
                        setQuotes(current => current.length < quoteCount ? [...current, quote] : current)
                        composerInput.current?.focus({ preventScroll: true })
                      } : undefined}
                      onSideChat={selectedId && connectionScope && harness === 'codex' && !managedApplication && !missingSnapshot
                        ? source => {
                            browser.deactivate()
                            setPreviewTabs(current => setWorkbenchVisibility(current, selectedId, false))
                            setSideChat({ location: 'cloud', taskId: selectedId, accountScope: connectionScope, source })
                          }
                        : undefined}
                      savedScrollTop={selectedId ? threadPositions.current.get(selectedId) : undefined}
                      onRememberScroll={rememberThreadScroll}
                      backgroundParts={[]}
                      goal={transcript.goal}
                      messages={transcript.messages}
                      compacting={cloudContextCompacting(transcript)}
                      activeCloudTurnId={transcript.activeTurnId}
                      outputTokensByMessage={outputTokensByMessage}
                      agents={[]}
                      busy={transcript.busy}
                      permission={null}
                      elicitation={null}
                      onPermission={async () => false}
                      onElicitation={async () => false}
                      editingMessage={null}
                      onEdit={() => undefined}
                      onCancelEdit={() => undefined}
                      onSubmitEdit={async () => false}
                      onRetry={() => undefined}
                      onContinue={() => void send()}
                      onOpenUrl={(url) => browser.open(url)}
                      cloudMentionFiles={cloudMentionFiles}
                      onOpenCloudFile={openCloudFile}
                      onOpenCitation={openCitation}
                      onOpenChanges={openCloudChanges}
                      hideMessageActions
                      footerContent={attentionContent}
                      empty={<TaskWelcome />}
                    />
                  )
                }
                composer={
                  <CloudComposer
                    key={composerSession}
                    inputRef={composerInput}
                    agent={missingSnapshot || selectedId === null ? null : harness}
                    agentName={cloudAgentName[harness]}
                    workspace={selectedId ? { location: 'cloud', taskId: selectedId, messages: transcript.messages } : null}
                    mentions={mentions}
                    onMentionsChange={setMentions}
                    quotes={quotes}
                    onQuotesChange={setQuotes}
                    browserAnnotations={browserAnnotationDrafts.annotations}
                    onBrowserAnnotationNote={browserAnnotationDrafts.updateNote}
                    onBrowserAnnotationRemove={browserAnnotationDrafts.remove}
                    onBrowserAnnotationIncluded={browserAnnotationDrafts.setIncluded}
                    models={showModels ? models : undefined}
                    modelRequired={needsModel}
                    checkingModel={checkingModel}
                    contextIndicator={selectedId && <ContextUsageIndicator usage={transcript.contextUsage}
                      catalog={models.catalog} onOpenUsage={onOpenUsage}
                      lastCompactedAt={transcript.contextCompactedAt} />}
                    sessionContext={selectedId === null && !detailLoading && !sending ? (
                      <>
                        {locationPicker}
                        <span className="cloud-draft-agent inline-flex items-center gap-[5px] px-1.5 text-muted text-[13px]">
                          <Bot size={15} aria-hidden="true" />{cloudAgentName[harness]}
                        </span>
                      </>
                    ) : <ComposerSessionIdentity location="cloud" project={sessionProject} />}
                    draftControls={selectedId === null && !detailLoading && !sending ? (
                      <TaskSuggestions onPrompt={suggestTask} onBrowseKnowledge={onBrowseKnowledge} />
                    ) : null}
                    value={draft}
                    promptHistory={promptHistory}
                    resources={resources ?? []}
                    resourcePickerAvailable={visible && !managedApplication && !detailLoading}
                    onResourcesChange={setResources}
                    canSteer={steerTarget !== null}
                    canQueue={canQueue}
                    runningMessageAction={runningMessageAction}
                    queue={<QueuedMessages key={composerSession} items={queueItems} disabled={sending}
                      onRecall={id => handleQueueAction(id, 'recall')}
                      onStart={transcript.busy ? undefined : id => handleQueueAction(id, 'start')} />}
                    busy={transcript.busy}
                    cancelling={cancelling}
                    disabledReason={composerBlocker}
                    attachments={attachments}
                    placeholder={t('cloud.composer.placeholder')}
                    onChange={setDraft}
                    suggestion={nextStepSuggestion.suggestion}
                    onSuggestionDismiss={nextStepSuggestion.clear}
                    onSuggestionAccepted={nextStepSuggestion.clear}
                    onAddFiles={addDroppedFiles}
                    onRemoveAttachment={removeAttachment}
                    onSend={send}
                    onCancel={() => void cancel()}
                  />
                }
              />
            )}
          </div>
          {workspaceSplit.handleProps && (
            <div className="workspace-splitter" {...workspaceSplit.handleProps} />
          )}
          {visible && browserActive && <BrowserPanel className="preview-pane [container-name:file-preview] [container-type:inline-size] min-w-0 min-h-0 flex flex-col overflow-hidden border-l border-edge bg-canvas" unsentAnnotations={browserAnnotationDrafts.annotations.length}
            onHide={() => void browser.hide().catch(() => undefined)} />}
          {visible && !browserActive && activeSideChat && <SideChatPanel
            key={activeSideChat.source.messageId + ':' + activeSideChat.source.text} target={activeSideChat}
            cloudMessages={transcript.messages} hidden={previewOpen}
            cloudMentionFiles={cloudMentionFiles} onOpenCloudFile={openCloudFile}
            onBringToMain={bringSideChatToMain} onClose={() => setSideChat(null)} />}
          {selectedPreviewTab && (
            <CloudFilePanel
              active={selectedPreviewTab}
              tabs={previewTabs.tabs}
              messages={transcript.messages}
              reviewScope={reviewScope}
              hidden={!visible || browserActive || !previewOpen}
              preview={currentPreview?.preview ?? null}
              loading={currentPreview === null}
              error={currentPreview?.error ?? null}
              onHide={toggleCloudPreview}
              onRequestRevision={requestPreviewRevision}
              onAddReview={composerBlocker ? undefined : requestPreviewRevision}
              onSelectTab={key => setPreviewTabs(current => activateWorkbenchTab(current, key))}
              onCloseTab={closeCloudPreviewTab}
              onSave={saveCloudFile}
              onRetry={file => openCloudFile(file, true)}
            />
          )}
        </div>

        {notice && (
          <Toast tone="error">
            <ToastText>{notice}</ToastText>
            <IconButton size="small"
              type="button"
              onClick={() => {
                setError(null)
                if (transcriptRef.current.error) {
                  commitTranscript({ ...transcriptRef.current, error: null })
                }
              }}
              aria-label={t('cloud.dismiss')}
            >
              <IconClose size={14} />
            </IconButton>
          </Toast>
        )}
      </main>
  )
}
