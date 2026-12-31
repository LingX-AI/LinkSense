import {
  DESKTOP_HANDOFF_PATH,
  desktopHandoffFollowupSchema,
  desktopHandoffReceiptSchema,
  desktopHandoffTaskDetailSchema,
  desktopHandoffTasksSchema,
} from "@linksense/shared"

import { ApiError, apiEventStreamRequest, apiRequest } from "@/api/client"
import {
  getLoginSessionBoundary,
  isLoginSessionCurrent,
  subscribeToLoginSession,
  type LoginSessionBoundary,
} from "@/api/session"
import { parseSseFrame } from "@/api/sse"
import { waitForSseReconnectDelay } from "@/api/sse-reconnect-delay"

const taskPath = DESKTOP_HANDOFF_PATH.replace(/^\/api\/v1/u, "") + "/tasks"
const requestTimeoutMs = 10_000

export const desktopTaskKeys = {
  list: (accountId: string) => ["desktop-handoff", accountId, "list"] as const,
  page: (accountId: string, cursor: string) =>
    ["desktop-handoff", accountId, "list", cursor] as const,
  detail: (accountId: string, taskId: string) =>
    ["desktop-handoff", accountId, "task", taskId] as const,
  draft: (accountId: string, taskId: string) =>
    ["desktop-handoff", accountId, "draft", taskId] as const,
}

export function listDesktopTasks(signal: AbortSignal, cursor?: string) {
  const path = cursor
    ? `${taskPath}?cursor=${encodeURIComponent(cursor)}`
    : taskPath
  return apiRequest(path, {
    schema: desktopHandoffTasksSchema,
    signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]),
    cache: "no-store",
  })
}

export function readDesktopTask(taskId: string, signal: AbortSignal) {
  return apiRequest(`${taskPath}/${taskId}`, {
    schema: desktopHandoffTaskDetailSchema,
    signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]),
    cache: "no-store",
  })
}

export function sendDesktopFollowup(
  taskId: string,
  requestId: string,
  text: string,
  loginSessionBoundary: LoginSessionBoundary
) {
  const body = desktopHandoffFollowupSchema.parse({
    request_id: requestId,
    text,
  })
  return apiRequest(`${taskPath}/${taskId}/messages`, {
    method: "POST",
    body,
    schema: desktopHandoffReceiptSchema,
    signal: AbortSignal.timeout(requestTimeoutMs),
    loginSessionBoundary,
  })
}

export function readDesktopReceipt(
  taskId: string,
  requestId: string,
  loginSessionBoundary: LoginSessionBoundary,
  signal: AbortSignal
) {
  return apiRequest(`${taskPath}/${taskId}/messages/${requestId}`, {
    schema: desktopHandoffReceiptSchema,
    signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]),
    loginSessionBoundary,
    cache: "no-store",
  })
}

export function watchDesktopTask(taskId: string, onChange: () => void) {
  const loginSessionBoundary = getLoginSessionBoundary()
  const controller = new AbortController()
  const { signal } = controller
  const unsubscribe = subscribeToLoginSession(() => controller.abort())
  let delay = 1_000

  async function connect() {
    while (!signal.aborted) {
      try {
        const response = await apiEventStreamRequest(
          `${taskPath}/${taskId}/events`,
          { signal, loginSessionBoundary }
        )
        if ([403, 404].includes(response.status)) {
          void response.body?.cancel().catch(() => undefined)
          onChange()
          return
        }
        if (
          !response.ok ||
          !response.body ||
          !response.headers.get("content-type")?.startsWith("text/event-stream")
        ) {
          void response.body?.cancel().catch(() => undefined)
          throw new Error("Desktop task event stream unavailable")
        }

        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ""
        try {
          while (!signal.aborted) {
            const chunk = await reader.read()
            if (signal.aborted || !isLoginSessionCurrent(loginSessionBoundary))
              return
            if (chunk.done) break
            buffer += decoder.decode(chunk.value, { stream: true })
            if (buffer.length > 16_384) {
              throw new Error("Desktop task event is too large")
            }
            const frames = buffer.split(/\r?\n\r?\n/u)
            buffer = frames.pop() ?? ""
            if (
              frames.some((frame) => parseSseFrame(frame)?.event === "change")
            ) {
              delay = 1_000
              onChange()
            }
          }
        } finally {
          await reader.cancel().catch(() => undefined)
          reader.releaseLock()
        }
      } catch (error) {
        if (
          error instanceof ApiError &&
          (error.status === 401 || error.errorCode === "CLIENT_UPDATE_REQUIRED")
        )
          return
      }

      await waitForSseReconnectDelay(delay, signal)
      delay = Math.min(delay * 2, 30_000)
    }
  }

  void connect().finally(unsubscribe)
  return () => {
    controller.abort()
    unsubscribe()
  }
}
