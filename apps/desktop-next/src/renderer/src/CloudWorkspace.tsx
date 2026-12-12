import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import type { LinkSenseConnectionState } from '../../shared/linksense'
import type {
  LinkSenseCloudConversation,
  LinkSenseCloudEventMessage,
  LinkSenseCloudStreamState,
} from '../../shared/linksense'
import type {
  ConversationEvent,
  ConversationPlanReview,
  ConversationUserInputRequest,
  ConversationUserInputResponse,
} from '@linksense/shared'
import type { ArtifactPreview } from '../../shared/protocol'
import type {
  LinkSenseCloudFile,
  LinkSenseCloudFileReference,
  LinkSenseCloudPickedFile,
} from '../../shared/linksense'
import {
  CloudPlanReviewCard,
  CloudUserInputCard,
} from './CloudAttention'
import { ExecutionModeSwitch } from './ExecutionModeSwitch'
import { ChatSurface } from './ChatSurface'
import { CloudComposer } from './CloudComposer'
import { CloudFilePanel } from './CloudFilePanel'
import {
  mergeCloudAttachments,
  stagedCloudAttachments,
  type CloudAttachmentDraft,
} from './cloudAttachments'
import {
  applyCloudEvent,
  CLOUD_TASK_FAILED,
  isCloudAttentionEvent,
  isCloudTerminalEvent,
  transcriptFromCloud,
  type CloudTranscript,
} from './cloudEvents'
import {
  IconChat,
  IconClose,
  IconEdit,
  IconPlus,
  IconSearch,
  IconSettings,
  IconSidebarToggle,
} from './icons'
import { Thread } from './Thread'

const EMPTY_TRANSCRIPT: CloudTranscript = {
  messages: [],
  busy: false,
  title: null,
  status: null,
  activeTurnId: null,
  error: null,
  userInputRequests: [],
  planReviews: [],
}

const isMac = navigator.platform.startsWith('Mac')

function relativeTime(
  value: string | null,
  t: TFunction,
  language: string,
): string {
  if (!value) return ''
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return ''
  const elapsed = Math.max(0, Date.now() - timestamp)
  const minutes = Math.floor(elapsed / 60_000)
  if (minutes < 1) return t('cloud.time.now')
  if (minutes < 60) return t('cloud.time.minutes', { count: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return t('cloud.time.hours', { count: hours })
  const days = Math.floor(hours / 24)
  if (days < 7) return t('cloud.time.days', { count: days })
  return new Intl.DateTimeFormat(language, {
    month: 'short',
    day: 'numeric',
  }).format(new Date(value))
}

function readableError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw
    .replace(/^Error:\s*/i, '')
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
}

function statusLabel(
  conversation: LinkSenseCloudConversation,
  t: TFunction,
): string {
  if (conversation.execution_status === 'running') return t('cloud.status.running')
  if (conversation.execution_status === 'pending') return t('cloud.status.queued')
  if (conversation.execution_status === 'failed') return t('cloud.status.failed')
  if (conversation.execution_status === 'interrupted')
    return t('cloud.status.stopped')
  return ''
}

function cloudFileReference(
  file: LinkSenseCloudFile,
): LinkSenseCloudFileReference | null {
  if (file.kind !== 'attachment' && file.kind !== 'artifact') return null
  return {
    conversationId: file.conversation_id,
    fileId: file.id,
    kind: file.kind,
    filename: file.filename,
    mimeType: file.mime_type,
    sizeBytes: file.size_bytes,
    downloadable: file.downloadable,
  }
}

interface CloudTaskView {
  draft: string
  localAttachments: CloudAttachmentDraft[]
  previewFileId: string | null
}

interface Props {
  initialConversationId?: string | null
  /** Kept mounted while false so switching execution modes preserves cloud state. */
  visible?: boolean
  onBackToLocal: () => void
  onChooseLocal: (text: string) => void
  incomingDraft: { text: string } | null
  onOpenSettings: () => void
}

export function CloudWorkspace({
  initialConversationId = null,
  visible = true,
  onBackToLocal,
  onChooseLocal,
  incomingDraft,
  onOpenSettings,
}: Props) {
  const { t, i18n } = useTranslation()
  const [connection, setConnection] = useState<LinkSenseConnectionState | null>(null)
  const [connectionError, setConnectionError] = useState<string | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 760)
  const [items, setItems] = useState<LinkSenseCloudConversation[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const nextCursorRef = useRef<string | null>(null)
  const [listLoading, setListLoading] = useState(false)
  const [listLoadingMore, setListLoadingMore] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search.trim())
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selectedRef = useRef<string | null>(null)
  const [transcript, setTranscript] = useState<CloudTranscript>(EMPTY_TRANSCRIPT)
  const transcriptRef = useRef<CloudTranscript>(EMPTY_TRANSCRIPT)
  const [detailLoading, setDetailLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [respondingRequestId, setRespondingRequestId] = useState<string | null>(null)
  const [reviewingPlanId, setReviewingPlanId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [attachments, setAttachments] = useState<CloudAttachmentDraft[]>([])
  const [error, setError] = useState<string | null>(null)
  const [streamState, setStreamState] = useState<LinkSenseCloudStreamState | null>(null)
  const [previewFile, setPreviewFile] = useState<LinkSenseCloudFile | null>(null)
  const [preview, setPreview] = useState<ArtifactPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const detailGeneration = useRef(0)
  const listGeneration = useRef(0)
  const streamConversation = useRef<string | null>(null)
  const streamCursor = useRef<string | null>(null)
  const terminalTimer = useRef<number | null>(null)
  const attentionTimer = useRef<number | null>(null)
  const pendingEvents = useRef<ConversationEvent[]>([])
  const eventFrame = useRef<number | null>(null)
  const previewGeneration = useRef(0)
  const rememberedViews = useRef(new Map<string, CloudTaskView>())
  const threadPositions = useRef(new Map<string, number>())
  const previousScope = useRef<string | null>(null)

  const signedIn =
    connection?.signedIn === true && connection.user !== null && connection.origin !== null
  const connectionScope = signedIn
    ? JSON.stringify([connection.origin, connection.instance?.id, connection.user?.id])
    : null
  const cloudTasksAvailable =
    signedIn && connection?.bootstrap?.desktopCloudTasks === true
  const selectionRequired =
    signedIn && connection?.bootstrap?.selectionRequired === true
  const cloudLoading = signedIn && connection?.bootstrap === null
  const harness = connection?.bootstrap?.aiHarness ?? null
  const cloudBlocker = !signedIn
    ? null
    : connection.bootstrap === null
      ? t('cloud.blocker.loadingCapabilities')
      : !cloudTasksAvailable
        ? t('cloud.blocker.disabled')
        : selectionRequired
          ? t('cloud.blocker.selectHarness')
          : null
  const composerBlocker =
    cloudBlocker ?? (detailLoading ? t('cloud.blocker.loadingTask') : null)

  const commitTranscript = useCallback((next: CloudTranscript) => {
    transcriptRef.current = next
    setTranscript(next)
  }, [])

  useEffect(() => {
    let active = true
    void window.linksense
      .linksenseStatus()
      .then(state => {
        if (active) setConnection(state)
      })
      .catch(error => {
        if (active) setConnectionError(readableError(error))
      })
    const off = window.linksense.onLinkSenseStatus(state => {
      if (active) setConnection(state)
    })
    return () => {
      active = false
      off()
    }
  }, [])

  useEffect(() => {
    const previous = previousScope.current
    previousScope.current = connectionScope
    if (connectionScope !== null && previous === null) return
    rememberedViews.current.clear()
    threadPositions.current.clear()
    ++detailGeneration.current
    ++previewGeneration.current
    selectedRef.current = null
    setSelectedId(null)
    setItems([])
    setNextCursor(null)
    nextCursorRef.current = null
    setDraft('')
    setAttachments([])
    setPreviewFile(null)
    setPreview(null)
    setPreviewLoading(false)
    setPreviewError(null)
    commitTranscript(EMPTY_TRANSCRIPT)
    setDetailLoading(false)
    setStreamState(null)
    streamConversation.current = null
    streamCursor.current = null
    void window.linksense.linksenseCloudStopEvents().catch(() => undefined)
  }, [commitTranscript, connectionScope])

  useLayoutEffect(() => {
    if (!selectedId || selectedRef.current !== selectedId || detailLoading ||
        !connectionScope || previousScope.current !== connectionScope) return
    const unsent = attachments.filter(file => !file.fileId)
    if (!draft && !unsent.length && !previewFile) {
      rememberedViews.current.delete(selectedId)
      return
    }
    rememberedViews.current.set(selectedId, {
      draft,
      localAttachments: unsent,
      previewFileId: previewFile?.id ?? null,
    })
  }, [attachments, connectionScope, detailLoading, draft, previewFile, selectedId])

  const rememberThreadScroll = useCallback((top: number | null) => {
    if (!selectedId) return
    if (top === null) threadPositions.current.delete(selectedId)
    else threadPositions.current.set(selectedId, top)
  }, [selectedId])

  const updateSummary = useCallback(
    (conversationId: string, patch: Partial<LinkSenseCloudConversation>) => {
      setItems(current =>
        current.map(item =>
          item.id === conversationId ? { ...item, ...patch } : item,
        ),
      )
    },
    [],
  )

  const refreshList = useCallback(
    async (append: boolean) => {
      if (!signedIn) return
      const generation = ++listGeneration.current
      if (append) setListLoadingMore(true)
      else setListLoading(true)
      setListError(null)
      try {
        const page = await window.linksense.linksenseCloudList({
          ...(append && nextCursorRef.current
            ? { cursor: nextCursorRef.current }
            : {}),
          ...(deferredSearch ? { search: deferredSearch } : {}),
          limit: 30,
        })
        if (generation !== listGeneration.current) return
        setItems(current => {
          const merged = append ? [...current, ...page.items] : page.items
          return [...new Map(merged.map(item => [item.id, item])).values()]
        })
        setNextCursor(page.nextCursor)
        nextCursorRef.current = page.nextCursor
      } catch (error) {
        if (generation === listGeneration.current) {
          setListError(readableError(error))
        }
      } finally {
        if (generation === listGeneration.current) {
          setListLoading(false)
          setListLoadingMore(false)
        }
      }
    },
    [deferredSearch, signedIn],
  )

  useEffect(() => {
    if (!signedIn) {
      setItems([])
      setNextCursor(null)
      nextCursorRef.current = null
      return
    }
    const timer = window.setTimeout(() => {
      void refreshList(false)
    }, 180)
    return () => window.clearTimeout(timer)
  }, [refreshList, signedIn])

  const stopStream = useCallback(async () => {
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

  const refreshDetail = useCallback(
    async (conversationId: string, replaceTranscript: boolean) => {
      const detail = await window.linksense.linksenseCloudGet(conversationId)
      if (selectedRef.current !== conversationId) return
      const next = transcriptFromCloud(detail)
      if (replaceTranscript || !transcriptRef.current.messages.length) {
        commitTranscript(next)
      } else {
        commitTranscript({
          ...transcriptRef.current,
          busy: next.busy,
          title: next.title,
          status: next.status,
          activeTurnId: next.activeTurnId,
          error: next.error,
          userInputRequests: next.userInputRequests,
          planReviews: next.planReviews,
        })
      }
      updateSummary(conversationId, detail.conversation)
    },
    [commitTranscript, updateSummary],
  )

  const scheduleTerminalRefresh = useCallback(
    (conversationId: string) => {
      if (terminalTimer.current !== null) window.clearTimeout(terminalTimer.current)
      terminalTimer.current = window.setTimeout(() => {
        terminalTimer.current = null
        if (selectedRef.current !== conversationId) return
        void refreshDetail(conversationId, true).catch(() => undefined)
        void refreshList(false)
      }, 220)
    },
    [refreshDetail, refreshList],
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
    for (const event of events) {
      next = applyCloudEvent(next, event)
      if (event.event_type === 'conversation.title.updated') {
        const payload = event.payload as { title?: unknown }
        if (typeof payload.title === 'string') {
          updateSummary(conversationId, { title: payload.title })
        }
      }
      if (isCloudTerminalEvent(event)) terminal = true
      if (isCloudAttentionEvent(event)) attention = true
      if (event.sse_event_id) streamCursor.current = event.sse_event_id
    }
    commitTranscript(next)
    if (terminal) scheduleTerminalRefresh(conversationId)
    if (attention && !terminal) scheduleAttentionRefresh(conversationId)
  }, [
    commitTranscript,
    scheduleAttentionRefresh,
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

  useEffect(() => {
    const offEvent = window.linksense.onLinkSenseCloudEvent(queueEvent)
    const offState = window.linksense.onLinkSenseCloudStreamState(state => {
      if (state.conversationId === selectedRef.current) setStreamState(state)
    })
    return () => {
      offEvent()
      offState()
      if (eventFrame.current !== null) window.cancelAnimationFrame(eventFrame.current)
      if (terminalTimer.current !== null) window.clearTimeout(terminalTimer.current)
      if (attentionTimer.current !== null) window.clearTimeout(attentionTimer.current)
      void window.linksense.linksenseCloudStopEvents().catch(() => undefined)
    }
  }, [queueEvent])

  const openCloudFile = useCallback(async (file: LinkSenseCloudFile) => {
    const reference = cloudFileReference(file)
    if (!reference || file.conversation_id !== selectedRef.current) return
    const generation = ++previewGeneration.current
    setPreviewFile(file)
    setPreview(null)
    setPreviewError(null)
    setPreviewLoading(true)
    try {
      const result = await window.linksense.linksenseCloudInspectFile(reference)
      if (generation === previewGeneration.current) setPreview(result)
    } catch (error) {
      if (generation === previewGeneration.current) {
        setPreviewError(readableError(error))
      }
    } finally {
      if (generation === previewGeneration.current) setPreviewLoading(false)
    }
  }, [])

  const selectConversation = useCallback(
    async (conversationId: string) => {
      if (conversationId === selectedRef.current) {
        if (window.innerWidth < 760) setSidebarOpen(false)
        return
      }
      const generation = ++detailGeneration.current
      const remembered = rememberedViews.current.get(conversationId)
      ++previewGeneration.current
      selectedRef.current = conversationId
      setSelectedId(conversationId)
      setDraft(remembered?.draft ?? '')
      setAttachments(remembered?.localAttachments ?? [])
      setPreviewFile(null)
      setPreview(null)
      setPreviewLoading(false)
      setPreviewError(null)
      setError(null)
      setDetailLoading(true)
      commitTranscript(EMPTY_TRANSCRIPT)
      if (window.innerWidth < 760) setSidebarOpen(false)
      await stopStream()
      try {
        const detail = await window.linksense.linksenseCloudGet(conversationId)
        if (generation !== detailGeneration.current) return
        commitTranscript(transcriptFromCloud(detail))
        setAttachments([...stagedCloudAttachments(detail.files), ...(remembered?.localAttachments ?? [])])
        const previousFile = detail.files.find(file => file.id === remembered?.previewFileId)
        if (previousFile) void openCloudFile(previousFile)
        await startStream(conversationId, detail.lastEventId)
      } catch (error) {
        if (generation === detailGeneration.current) setError(readableError(error))
      } finally {
        if (generation === detailGeneration.current) setDetailLoading(false)
      }
    },
    [commitTranscript, openCloudFile, startStream, stopStream],
  )

  useEffect(() => {
    if (!initialConversationId || !signedIn) return
    if (selectedRef.current === initialConversationId) return
    void selectConversation(initialConversationId)
  }, [initialConversationId, signedIn, selectConversation])

  const newConversation = useCallback(async () => {
    ++detailGeneration.current
    ++previewGeneration.current
    selectedRef.current = null
    setSelectedId(null)
    setDraft('')
    setAttachments([])
    setPreviewFile(null)
    setPreview(null)
    setPreviewLoading(false)
    setPreviewError(null)
    setError(null)
    setDetailLoading(false)
    commitTranscript(EMPTY_TRANSCRIPT)
    if (window.innerWidth < 760) setSidebarOpen(false)
    await stopStream()
  }, [commitTranscript, stopStream])

  useEffect(() => {
    if (!incomingDraft) return
    if (selectedRef.current !== null) void newConversation()
    setDraft(incomingDraft.text)
  }, [incomingDraft, newConversation])

  const addPickedFiles = useCallback(
    (picked: LinkSenseCloudPickedFile[]) => {
      if (picked.length === 0) return
      const merged = mergeCloudAttachments(attachments, picked)
      setAttachments(merged.attachments)
      if (merged.duplicates > 0) {
        setError(
          t('cloud.errors.duplicateAttachments', {
            count: merged.duplicates,
          }),
        )
      }
    },
    [attachments, t],
  )

  const addDroppedFiles = useCallback(
    async (files: File[]) => {
      setError(null)
      const paths = files
        .map(file => window.linksense.pathForFile(file))
        .filter(Boolean)
      if (paths.length === 0) {
        setError(t('cloud.errors.dropNeedsPath'))
        return
      }
      try {
        addPickedFiles(
          await Promise.all(
            paths.map(path => window.linksense.linksenseCloudFileMetadata(path)),
          ),
        )
      } catch (error) {
        setError(readableError(error))
      }
    },
    [addPickedFiles, t],
  )

  const removeAttachment = useCallback(
    (id: string) => {
      const attachment = attachments.find(item => item.id === id)
      setAttachments(current => current.filter(item => item.id !== id))
      const conversationId = selectedRef.current
      if (!attachment?.fileId || !conversationId) return
      void window.linksense
        .linksenseCloudRemoveAttachment(conversationId, attachment.fileId)
        .catch(error => {
          setAttachments(current =>
            current.some(item => item.id === attachment.id)
              ? current
              : [...current, attachment],
          )
          setError(readableError(error))
        })
    },
    [attachments],
  )

  const saveCloudFile = useCallback(async (file: LinkSenseCloudFile) => {
    const reference = cloudFileReference(file)
    if (!reference) return false
    return window.linksense.linksenseCloudSaveFile(reference)
  }, [])

  const closeCloudFile = useCallback(() => {
    previewGeneration.current += 1
    setPreviewFile(null)
    setPreview(null)
    setPreviewError(null)
    setPreviewLoading(false)
  }, [])

  const send = useCallback(async (): Promise<boolean> => {
    const text = draft.trim()
    const outgoingAttachments = attachments.slice()
    if (
      (!text && outgoingAttachments.length === 0) ||
      !cloudTasksAvailable ||
      cloudBlocker ||
      sending
    ) {
      return false
    }
    const originalDraft = draft
    const now = new Date().toISOString()
    const userMessageId = `cloud-local-user-${crypto.randomUUID()}`
    const assistantMessageId = `cloud-local-assistant-${crypto.randomUUID()}`
    let conversationId = selectedRef.current
    const generation = detailGeneration.current
    const sameAccount = () => previousScope.current === connectionScope
    const sameView = () => sameAccount() && generation === detailGeneration.current
    const outgoingIds = new Set(outgoingAttachments.map(file => file.id))
    if (terminalTimer.current !== null) {
      window.clearTimeout(terminalTimer.current)
      terminalTimer.current = null
    }
    if (attentionTimer.current !== null) {
      window.clearTimeout(attentionTimer.current)
      attentionTimer.current = null
    }
    setSending(true)
    setError(null)
    setDraft('')
    commitTranscript({
      ...transcriptRef.current,
      messages: [
        ...transcriptRef.current.messages,
        {
          id: userMessageId,
          task_id: conversationId ?? '',
          role: 'user',
          agent: 'codex',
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
          agent: 'codex',
          parts: [],
          created_at: now,
          status: 'streaming',
        },
      ],
      busy: true,
      error: null,
    })
    let uploadingId: string | null = null
    try {
      if (!conversationId) {
        const created = await window.linksense.linksenseCloudCreate()
        conversationId = created.id
        if (!sameAccount()) return false
        if (sameView()) {
          selectedRef.current = created.id
          setSelectedId(created.id)
        }
        setItems(current => [
          created,
          ...current.filter(item => item.id !== created.id),
        ])
        if (sameView()) await startStream(created.id, null)
      } else if (sameView() && streamConversation.current !== conversationId) {
        await startStream(conversationId, streamCursor.current)
      }
      for (const attachment of outgoingAttachments) {
        if (!sameAccount()) return false
        if (attachment.fileId) {
          continue
        }
        if (!attachment.path) {
          throw new Error(t('cloud.errors.chooseLocalFile'))
        }
        uploadingId = attachment.id
        if (sameView()) {
          setAttachments(current =>
            current.map(item =>
              item.id === attachment.id ? { ...item, state: 'uploading' } : item,
            ),
          )
        }
        const uploaded = await window.linksense.linksenseCloudUploadAttachment(
          conversationId,
          attachment.path,
        )
        if (sameView()) {
          setAttachments(current =>
            current.map(item =>
              item.id === attachment.id
                ? { ...item, state: 'uploaded', fileId: uploaded.id }
                : item,
            ),
          )
        }
        uploadingId = null
      }
      if (!sameAccount()) return false
      const receipt = await window.linksense.linksenseCloudSend({
        conversationId,
        text,
        collaborationMode: 'default',
        idempotencyKey: crypto.randomUUID(),
      })
      if (!sameAccount()) return true
      if (sameView()) {
        setAttachments(current => current.filter(file => !outgoingIds.has(file.id)))
        const status = transcriptRef.current.status
        const terminal = status === 'completed' || status === 'failed' || status === 'interrupted'
        commitTranscript({
          ...transcriptRef.current,
          activeTurnId: receipt.turnId,
          status: terminal ? transcriptRef.current.status : 'running',
          busy: !terminal,
        })
      } else {
        const remembered = rememberedViews.current.get(conversationId)
        if (remembered) {
          rememberedViews.current.set(conversationId, {
            ...remembered,
            localAttachments: remembered.localAttachments.filter(file => !outgoingIds.has(file.id)),
          })
        }
      }
      updateSummary(conversationId, {
        execution_status: 'running',
        last_run_at: now,
        updated_at: now,
      })
      return true
    } catch (error) {
      if (!sameAccount()) return false
      if (!sameView()) {
        if (conversationId) {
          const remembered = rememberedViews.current.get(conversationId)
          rememberedViews.current.set(conversationId, {
            draft: remembered?.draft || originalDraft,
            localAttachments: remembered?.localAttachments ?? outgoingAttachments.filter(file => !file.fileId),
            previewFileId: remembered?.previewFileId ?? null,
          })
        }
        return false
      }
      if (uploadingId) {
        setAttachments(current =>
          current.map(item =>
            item.id === uploadingId ? { ...item, state: 'error' } : item,
          ),
        )
      }
      commitTranscript({
        ...transcriptRef.current,
        messages: transcriptRef.current.messages.filter(
          message => message.id !== userMessageId && message.id !== assistantMessageId,
        ),
        busy: false,
      })
      setDraft(current => current || originalDraft)
      setError(readableError(error))
      return false
    } finally {
      setSending(false)
    }
  }, [
    attachments,
    cloudTasksAvailable,
    commitTranscript,
    connectionScope,
    draft,
    cloudBlocker,
    sending,
    startStream,
    t,
    updateSummary,
  ])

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

  const selected =
    items.find(item => item.id === selectedId) ??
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

  const title =
    selected?.title ||
    (selectedId ? t('cloud.title.task') : t('cloud.title.newTask'))
  const streamWarning =
    streamState?.conversationId === selectedId && streamState.state === 'reconnecting'
      ? streamState.error
        ? t('cloud.stream.reconnectingWithError', { error: streamState.error })
        : t('cloud.stream.reconnecting')
      : null
  const rawNotice = error ?? transcript.error ?? streamWarning ?? connectionError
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
      <div className="cloud-attention-stack">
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

  return (
    <div
      className={`app cloud-app${visible ? '' : ' is-hidden'}`}
      aria-hidden={!visible}
    >
      <aside
        className={`sidebar cloud-sidebar${sidebarOpen ? ' is-open' : ''}`}
        aria-label={t('cloud.navigation.aria')}
        aria-hidden={!sidebarOpen}
      >
        <div className="sidebar-inner">
          <div className={`titlebar sidebar-titlebar${isMac ? ' with-traffic-lights' : ''}`}>
            <button
              type="button"
              className="icon-btn no-drag"
              onClick={() => setSidebarOpen(false)}
              aria-label={t('cloud.navigation.closeAria')}
              title={t('cloud.navigation.closeTitle')}
              tabIndex={sidebarOpen ? 0 : -1}
            >
              <IconSidebarToggle open size={18} />
            </button>
          </div>
          <div className="sidebar-scroll">
            <div className="sidebar-brand-row">
              <div className="brand">{t('mode.cloud')}</div>
              <button
                type="button"
                className="icon-btn sidebar-settings-trigger"
                onClick={onOpenSettings}
                title={t('cloud.navigation.settingsTitle')}
                aria-label={t('cloud.navigation.settingsAria')}
                tabIndex={sidebarOpen ? 0 : -1}
              >
                <IconSettings size={16} />
              </button>
            </div>
            <button type="button" className="nav-item" onClick={onBackToLocal} tabIndex={sidebarOpen ? 0 : -1}>
              {t('nav.backToApp')}
            </button>
            <button
              type="button"
              className={`nav-item${selectedId === null ? ' selected' : ''}`}
              onClick={() => void newConversation()}
              tabIndex={sidebarOpen ? 0 : -1}
            >
              <IconEdit size={16} />
              <span className="nav-label">{t('cloud.newTask')}</span>
            </button>
            <label className="cloud-search">
              <IconSearch size={14} aria-hidden="true" />
              <input
                type="search"
                value={search}
                placeholder={t('cloud.search.placeholder')}
                aria-label={t('cloud.search.aria')}
                tabIndex={sidebarOpen ? 0 : -1}
                onChange={event => setSearch(event.currentTarget.value)}
              />
              {search && (
                <button
                  type="button"
                  className="cloud-search-clear"
                  aria-label={t('cloud.search.clear')}
                  onClick={() => setSearch('')}
                >
                  <IconClose size={12} />
                </button>
              )}
            </label>
            <div className="section-head">
              <span>{t('cloud.sectionTitle')}</span>
              <span className="cloud-count">
                {connection?.user?.name ?? ''}
              </span>
            </div>
            {listLoading && (
              <div className="cloud-list-state" role="status">
                <span className="cloud-spinner" aria-hidden="true" />
                {t('cloud.list.loading')}
              </div>
            )}
            {listError && (
              <div className="cloud-list-error" role="alert">
                <span>{listError}</span>
                <button type="button" onClick={() => void refreshList(false)}>
                  {t('cloud.list.retry')}
                </button>
              </div>
            )}
            {!listLoading && !listError && signedIn && items.length === 0 && (
              <p className="cloud-list-empty" role="status">
                {search
                  ? t('cloud.list.emptySearch')
                  : t('cloud.list.empty')}
              </p>
            )}
            <ul className="cloud-history-list">
              {items.map(item => {
                const status = statusLabel(item, t)
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={`nav-item cloud-history-item${item.id === selectedId ? ' selected' : ''}`}
                      onClick={() => void selectConversation(item.id)}
                      title={item.title}
                      tabIndex={sidebarOpen ? 0 : -1}
                    >
                      <IconChat size={15} />
                      <span className="cloud-history-copy">
                        <span className="nav-label">{item.title}</span>
                        <span className="cloud-history-meta">
                          <span>
                            {relativeTime(item.updated_at, t, i18n.language)}
                          </span>
                          {status && (
                            <span className={`cloud-task-status status-${item.execution_status}`}>
                              {status}
                            </span>
                          )}
                        </span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
            {nextCursor && (
              <button
                type="button"
                className="cloud-load-more"
                disabled={listLoadingMore}
                onClick={() => void refreshList(true)}
              >
                {listLoadingMore
                  ? t('cloud.list.loadingMore')
                  : t('cloud.list.loadMore')}
              </button>
            )}
          </div>
          <div className="cloud-sidebar-footer">
            <button type="button" className="cloud-account" onClick={onOpenSettings}>
              <span className="cloud-avatar" aria-hidden="true">
                {(connection?.user?.name ?? 'L').slice(0, 1).toUpperCase()}
              </span>
              <span>
                <strong>{connection?.user?.name ?? 'LinkSense'}</strong>
                <small>
                  {connection?.instance?.displayName ??
                    connection?.origin ??
                    t('cloud.account.notConnected')}
                </small>
              </span>
            </button>
          </div>
        </div>
      </aside>

      <main className="main cloud-main">
        <header
          className={`titlebar cloud-titlebar${!sidebarOpen && isMac ? ' with-traffic-lights' : ''}`}
        >
          {!sidebarOpen && (
            <button
              type="button"
              className="icon-btn no-drag"
              onClick={() => setSidebarOpen(true)}
              aria-label={t('cloud.navigation.openAria')}
              title={t('cloud.navigation.openTitle')}
            >
              <IconSidebarToggle open={false} size={18} />
            </button>
          )}
          <div className="cloud-title-copy">
            <div className="main-title">{title}</div>
            {signedIn && (
              <span className="cloud-title-meta">
                {selectedId && <span className="execution-mode-badge">{t('mode.cloud')}</span>}
                {harness ?? t('cloud.meta.agent')}
                {harness && harness !== 'codex'
                  ? t('cloud.meta.textSession')
                  : ''}
              </span>
            )}
          </div>
          <div className="cloud-title-actions">
            {streamState?.conversationId === selectedId && (
              <span
                className={`cloud-connection state-${streamState.state}`}
                title={streamState.error ?? streamState.state}
              >
                <span aria-hidden="true" />
                {streamState.state === 'connected'
                  ? t('cloud.stream.live')
                  : streamState.state === 'reconnecting'
                    ? t('cloud.stream.reconnecting')
                    : t('cloud.stream.offline')}
              </span>
            )}
            <button
              type="button"
              className="cloud-icon-label"
              onClick={() => void newConversation()}
              aria-label={t('cloud.newTask')}
              title={t('cloud.newTask')}
            >
              <IconPlus size={15} />
            </button>
          </div>
        </header>

        {!signedIn ? (
          <section className="cloud-gate">
            <div className="cloud-gate-card">
              <span className="cloud-gate-mark" aria-hidden="true">LS</span>
              <h1>{t('cloud.gate.title')}</h1>
              <p>{t('cloud.gate.description')}</p>
              <div className="cloud-gate-actions">
                <button type="button" className="cloud-primary" onClick={onOpenSettings}>
                  {t('cloud.gate.connect')}
                </button>
                <button type="button" className="cloud-secondary" onClick={() => onChooseLocal(draft)}>
                  {t('cloud.gate.continueLocal')}
                </button>
              </div>
              {connectionError && (
                <p className="cloud-inline-error" role="alert">{connectionError}</p>
              )}
            </div>
          </section>
        ) : cloudLoading ? (
          <section className="cloud-gate">
            <div className="cloud-detail-loading" role="status">
              <span className="cloud-spinner" aria-hidden="true" />
              {t('cloud.blocker.loadingCapabilities')}
            </div>
          </section>
        ) : cloudBlocker ? (
          <section className="cloud-gate">
            <div className="cloud-gate-card cloud-gate-compact">
              <h1>
                {selectionRequired
                  ? t('cloud.gate.chooseHarness')
                  : t('cloud.gate.unavailable')}
              </h1>
              <p>{cloudBlocker}</p>
              <div className="cloud-gate-actions">
                <button type="button" className="cloud-primary" onClick={openWeb}>
                  {t('cloud.gate.openWeb')}
                </button>
                <button type="button" className="cloud-secondary" onClick={onOpenSettings}>
                  {t('cloud.gate.settings')}
                </button>
              </div>
            </div>
          </section>
        ) : (
          <ChatSurface
            className="cloud-chat-surface"
            thread={
              detailLoading ? (
                <div className="cloud-detail-loading" role="status">
                  <span className="cloud-spinner" aria-hidden="true" />
                  {t('cloud.detailLoading')}
                </div>
              ) : (
                <Thread
                  key={`cloud-${selectedId ?? 'new'}`}
                  visible={visible}
                  savedScrollTop={selectedId ? threadPositions.current.get(selectedId) : undefined}
                  onRememberScroll={rememberThreadScroll}
                  backgroundParts={[]}
                  messages={transcript.messages}
                  agents={[{ id: 'codex', name: harness ?? t('cloud.meta.agent'), available: true, command: '' }]}
                  busy={transcript.busy}
                  permission={null}
                  elicitation={null}
                  onPermission={() => undefined}
                  onElicitation={() => undefined}
                  editingMessage={null}
                  onEdit={() => undefined}
                  onCancelEdit={() => undefined}
                  onSubmitEdit={async () => false}
                  onRetry={() => undefined}
                  onContinue={() => void send()}
                  onOpenCloudFile={file => void openCloudFile(file)}
                  hideMessageActions
                  footerContent={attentionContent}
                  empty={
                    <div className="cloud-hero">
                      <span className="cloud-hero-kicker">
                        {connection.instance?.displayName ?? 'LinkSense Cloud'}
                      </span>
                      <h1>{t('cloud.hero.title')}</h1>
                      <p>
                        {t('cloud.hero.description', {
                          harness: harness ?? t('cloud.meta.agent'),
                        })}
                      </p>
                    </div>
                  }
                />
              )
            }
            composer={
              <CloudComposer
                value={draft}
                runLocation={selectedId === null && (
                  <ExecutionModeSwitch mode="cloud" onChange={mode => { if (mode === 'local') onChooseLocal(draft) }} />
                )}
                busy={transcript.busy}
                cancelling={cancelling}
                disabledReason={composerBlocker}
                attachments={attachments}
                placeholder={
                  harness && harness !== 'codex'
                    ? t('cloud.composer.placeholderTextOnly')
                    : t('cloud.composer.placeholder')
                }
                onChange={setDraft}
                onAddFiles={files => void addDroppedFiles(files)}
                onRemoveAttachment={removeAttachment}
                onSend={send}
                onCancel={() => void cancel()}
              />
            }
          />
        )}

        {previewFile && (
          <CloudFilePanel
            key={previewFile.id}
            file={previewFile}
            visible={visible}
            preview={preview}
            loading={previewLoading}
            error={previewError}
            onClose={closeCloudFile}
            onSave={() => saveCloudFile(previewFile)}
          />
        )}

        {notice && (
          <div className="toast toast-error" role="alert">
            <span className="toast-text">{notice}</span>
            <button
              type="button"
              className="icon-btn small"
              onClick={() => {
                setError(null)
                setConnectionError(null)
                if (transcriptRef.current.error) {
                  commitTranscript({ ...transcriptRef.current, error: null })
                }
              }}
              aria-label={t('cloud.dismiss')}
            >
              <IconClose size={14} />
            </button>
          </div>
        )}
      </main>
    </div>
  )
}
