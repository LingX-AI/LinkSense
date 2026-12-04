import {
  apiEventStreamRequest,
  apiRequest,
  buildApiUrl,
  ApiError,
} from "@/api/client"
import {
  conversationEventHistoryPageSchema,
  sseEventSchema,
  type ConversationEvent,
  type ConversationEventHistoryPage,
} from "@/api/contracts"
import {
  getLoginSessionBoundary,
  isLoginSessionCurrent,
  subscribeToLoginSession,
} from "@/api/session"
import { waitForSseReconnectDelay } from "@/api/sse-reconnect-delay"
import { hostFetch } from "@/adapters/desktop/desktop-adapter"

export type ConversationEventHandlers = {
  /**
   * Return false only when delivery is intentionally deferred. The handler
   * must invoke commitCursor after it has actually consumed that event.
   */
  onEvent: (event: ConversationEvent, commitCursor?: () => void) => false | void
  onConnectionChange?: (state: "connected" | "reconnecting") => void
  onAccessDenied?: () => void
}
export type ConversationEventConnectionOptions = {
  replayHistory?: boolean
  initialEventId?: string
  executionTarget?: "cloud"
  publicSession?: {
    path: string
    token: string
    onAuthenticationError: () => void
  }
}

type ParsedSseFrame = {
  id?: string
  event?: string
  data?: string
  retry?: number
}

const MAX_SSE_FRAME_BUFFER_CHARACTERS = 4_000_000
const MAX_SSE_FRAMES_PER_TASK = 64
const MAX_SSE_PROCESSING_MS = 8

export function fetchConversationEventHistory(
  conversationId: string,
  options: { cursor?: string; limit?: number; signal?: AbortSignal } = {}
): Promise<ConversationEventHistoryPage> {
  return apiRequest(`/conversations/${conversationId}/events/history`, {
    query: {
      cursor: options.cursor,
      limit: options.limit,
    },
    schema: conversationEventHistoryPageSchema,
    signal: options.signal,
  })
}

export function parseSseFrame(frame: string): ParsedSseFrame | null {
  const parsed: ParsedSseFrame = {}
  const data: string[] = []

  for (const rawLine of frame.split(/\r?\n/u)) {
    if (!rawLine || rawLine.startsWith(":")) continue
    const separator = rawLine.indexOf(":")
    const field = separator === -1 ? rawLine : rawLine.slice(0, separator)
    let value = separator === -1 ? "" : rawLine.slice(separator + 1)
    if (value.startsWith(" ")) value = value.slice(1)

    if (field === "data") data.push(value)
    if (field === "event") parsed.event = value
    if (field === "id" && !value.includes("\u0000")) parsed.id = value
    if (field === "retry" && /^\d+$/u.test(value)) parsed.retry = Number(value)
  }

  if (data.length) parsed.data = data.join("\n")
  return Object.keys(parsed).length ? parsed : null
}

function eventStorageKey(conversationId: string) {
  return `linksense.sse.${conversationId}.lastEventId`
}

function readLastEventId(conversationId: string) {
  try {
    return window.sessionStorage.getItem(eventStorageKey(conversationId)) ?? ""
  } catch {
    return ""
  }
}

function saveLastEventId(conversationId: string, id: string) {
  try {
    window.sessionStorage.setItem(eventStorageKey(conversationId), id)
  } catch {
    // A disabled storage backend must not break event delivery.
  }
}

export function connectConversationEvents(
  conversationId: string,
  handlers: ConversationEventHandlers,
  options?: ConversationEventConnectionOptions
) {
  const controller = new AbortController()
  const cloudScoped = options?.executionTarget === "cloud"
  // Each authenticated connector belongs to the login that started it. A
  // replacement login must not inherit its cursor, refresh, replay, or token
  // clear. Explicit public credentials are not tied to a login session.
  const loginSessionBoundary = getLoginSessionBoundary()
  const isAbandonedLogin = () =>
    !options?.publicSession && !isLoginSessionCurrent(loginSessionBoundary)
  if (cloudScoped) {
    const unsubscribe = subscribeToLoginSession(() => controller.abort())
    controller.signal.addEventListener("abort", unsubscribe, { once: true })
  }
  let lastEventId = options?.replayHistory
    ? ""
    : (options?.initialEventId ??
        (cloudScoped ? "" : readLastEventId(conversationId)))
  // Desktop starts from a freshly authorized snapshot. Keep its subsequent
  // cursor in this connection instead of sharing the Web cursor storage.
  if (lastEventId && !cloudScoped) saveLastEventId(conversationId, lastEventId)
  let reconnectDelay = 1_000
  let committedSequence = lastEventId.startsWith(`${conversationId}:`)
    ? Number(lastEventId.slice(conversationId.length + 1))
    : -1
  const pending: Array<{ id: string; sequence: number; committed: boolean }> =
    []
  const pendingIds = new Set<string>()
  let persistScheduled = false
  let dirtyCursor = false
  const persistCursor = () => {
    persistScheduled = false
    if (!dirtyCursor) return
    dirtyCursor = false
    if (isAbandonedLogin()) return
    saveLastEventId(conversationId, lastEventId)
  }

  const dispatch = (frame: ParsedSseFrame) => {
    if (!frame.data) return
    let payload: unknown
    try {
      payload = JSON.parse(frame.data)
    } catch {
      // Invalid SSE data is ignored at this untrusted network boundary.
      return
    }
    const parsed = sseEventSchema.safeParse(payload)
    if (!parsed.success) return
    if (!parsed.data.id.startsWith(`${conversationId}:`)) return
    if (frame.id !== undefined && frame.id !== parsed.data.id) return
    if (
      frame.event !== undefined &&
      frame.event !== "message" &&
      frame.event !== parsed.data.type
    ) {
      return
    }
    if (
      parsed.data.sequence_no <= committedSequence ||
      parsed.data.id === lastEventId ||
      pendingIds.has(parsed.data.id)
    )
      return
    const cursor = {
      id: parsed.data.id,
      sequence: parsed.data.sequence_no,
      committed: false,
    }
    pending.push(cursor)
    pendingIds.add(cursor.id)
    const commitCursor = () => {
      if (cursor.committed || isAbandonedLogin()) return
      cursor.committed = true
      let consumed = 0
      for (const entry of pending) {
        if (!entry.committed) break
        lastEventId = entry.id
        committedSequence = entry.sequence
        pendingIds.delete(entry.id)
        consumed += 1
      }
      if (!consumed) return
      pending.splice(0, consumed)
      if (cloudScoped) return
      dirtyCursor = true
      if (!persistScheduled) {
        persistScheduled = true
        queueMicrotask(persistCursor)
      }
    }
    try {
      if (handlers.onEvent(parsed.data, commitCursor) !== false) {
        commitCursor()
      }
    } catch (error) {
      // A failed consumer has not consumed this event. Reconnection must be
      // allowed to deliver it again instead of retaining a permanent gap.
      const index = pending.indexOf(cursor)
      if (index !== -1) pending.splice(index, 1)
      pendingIds.delete(cursor.id)
      throw error
    }
  }

  const connect = async () => {
    while (!controller.signal.aborted) {
      try {
        let response: Response
        if (options?.publicSession) {
          const headers = new Headers({ Accept: "text/event-stream" })
          if (options.publicSession.token) {
            headers.set(
              "Authorization",
              `Bearer ${options.publicSession.token}`
            )
          }
          if (lastEventId) headers.set("Last-Event-ID", lastEventId)
          response = await hostFetch(
            buildApiUrl(options.publicSession.path, {
              last_event_id: lastEventId || undefined,
            }),
            {
              headers,
              credentials: "omit",
              cache: "no-store",
              signal: controller.signal,
            }
          )
          if (
            response.status === 401 ||
            response.status === 403 ||
            response.status === 404
          ) {
            options.publicSession.onAuthenticationError()
            controller.abort()
            return
          }
        } else {
          // The shared request routine owns refresh, retry, build validation,
          // and login-session ownership for the authenticated stream.
          response = await apiEventStreamRequest(
            `/conversations/${conversationId}/events`,
            {
              lastEventId,
              signal: controller.signal,
              loginSessionBoundary,
              executionTarget: options?.executionTarget,
            }
          )
          if (isAbandonedLogin()) {
            controller.abort()
            return
          }
          if (
            cloudScoped &&
            (response.status === 403 || response.status === 404)
          ) {
            controller.abort()
            handlers.onAccessDenied?.()
            return
          }
        }

        if (!response.ok || !response.body)
          throw new Error("SSE_CONNECTION_FAILED")
        handlers.onConnectionChange?.("connected")
        reconnectDelay = 1_000

        const reader = response.body.getReader()
        try {
          const decoder = new TextDecoder()
          let buffer = ""
          let processedFrames = 0
          let processingStartedAt = performance.now()
          while (!controller.signal.aborted) {
            const chunk = await reader.read()
            // A chunk (or EOF) that arrives after the login was replaced must
            // not be handled, replayed, or acknowledged for the new login.
            if (isAbandonedLogin()) {
              controller.abort()
              return
            }
            if (chunk.done) break
            buffer += decoder.decode(chunk.value, { stream: true })
            const frames = buffer.split(/\r?\n\r?\n/u)
            buffer = frames.pop() ?? ""
            if (buffer.length > MAX_SSE_FRAME_BUFFER_CHARACTERS) {
              await reader.cancel()
              throw new Error("SSE_FRAME_TOO_LARGE")
            }
            for (const rawFrame of frames) {
              if (
                processedFrames >= MAX_SSE_FRAMES_PER_TASK ||
                (processedFrames > 0 &&
                  performance.now() - processingStartedAt >=
                    MAX_SSE_PROCESSING_MS)
              ) {
                // A resolved reader Promise only yields to microtasks. Use a
                // cancellable task boundary so backlog replay permits input,
                // animation-frame flushes and painting, even across chunks.
                await waitForSseReconnectDelay(0, controller.signal)
                processedFrames = 0
                processingStartedAt = performance.now()
              }
              if (controller.signal.aborted) return
              if (isAbandonedLogin()) {
                controller.abort()
                return
              }
              processedFrames += 1
              if (rawFrame.length > MAX_SSE_FRAME_BUFFER_CHARACTERS) {
                throw new Error("SSE_FRAME_TOO_LARGE")
              }
              const frame = parseSseFrame(rawFrame)
              if (!frame) continue
              if (frame.retry !== undefined) {
                reconnectDelay = Math.min(Math.max(frame.retry, 500), 30_000)
              }
              dispatch(frame)
            }
          }
        } finally {
          await reader.cancel().catch(() => undefined)
          reader.releaseLock()
        }
      } catch (error) {
        if (isAbandonedLogin()) {
          controller.abort()
          return
        }
        if (
          error instanceof ApiError &&
          ["CLIENT_UPDATE_REQUIRED", "DESKTOP_UPDATE_REQUIRED"].includes(
            error.errorCode
          )
        ) {
          controller.abort()
          return
        }
        if (controller.signal.aborted) return
        if (error instanceof DOMException && error.name === "AbortError") return
        if (cloudScoped && error instanceof ApiError && error.status === 401) {
          controller.abort()
          handlers.onAccessDenied?.()
          return
        }
      }

      if (!controller.signal.aborted) {
        if (isAbandonedLogin()) {
          controller.abort()
          return
        }
        handlers.onConnectionChange?.("reconnecting")
        await waitForSseReconnectDelay(reconnectDelay, controller.signal)
        if (isAbandonedLogin()) {
          controller.abort()
          return
        }
        reconnectDelay = Math.min(reconnectDelay * 2, 15_000)
      }
    }
  }

  void connect()
  return () => {
    persistCursor()
    controller.abort()
  }
}
