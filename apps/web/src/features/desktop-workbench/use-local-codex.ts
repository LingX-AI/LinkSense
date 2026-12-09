import { useEffect, useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"

import { isLoginSessionCurrent, type LoginSessionBoundary } from "@/api/session"

import {
  localCodex,
  type LocalCodexApproval,
  type LocalCodexEvent,
  type LocalCodexQuestionRequest,
  type LocalCodexStatus,
  type LocalCodexSubmission,
  type LocalCodexThread,
  type LocalCodexTurn,
} from "./local-codex-bridge"
import { applyLocalTurnEvents, type LocalLiveTurn } from "./local-live-turns"
import { recordDesktopAnimationFrameFallback } from "./desktop-performance"
import { forWorkbenchLogin, useDesktopTaskSession } from "./workbench-session"

export type LocalCodexWorkbench = ReturnType<typeof useLocalCodex>
export const localCodexStreamFrameFallbackDelayMs = 50
const maxPendingStreamCharacters = 256 * 1024
const maxPendingStreamEvents = 128
type StreamEvent = Extract<LocalCodexEvent, { delta: string }>

const localCodexKeys = (
  ownerId: string,
  login: LoginSessionBoundary,
  readOnly: boolean
) =>
  [
    "desktop-workbench",
    login,
    ownerId,
    readOnly ? "local-offline" : "local",
  ] as const

export const localTurnKey = (
  threadKey: readonly unknown[],
  turnId: string | undefined
) => [...threadKey, "turn", turnId] as const

export function useLocalCodexStatus(
  ownerId: string,
  login: LoginSessionBoundary,
  readOnly: boolean,
  enabled = true
) {
  const cache = useQueryClient()
  const statusKey = [
    ...localCodexKeys(ownerId, login, readOnly),
    "status",
  ] as const
  const [checking, setChecking] = useState(false)
  const checkPending = useRef(false)
  const check = (choose = false) =>
    forWorkbenchLogin(login, async () => {
      const status = await (choose ? localCodex.choose() : localCodex.recheck())
      // App Server can exit between starting and returning the ready status.
      return status.state === "ready" ? localCodex.status() : status
    })
  const status = useQuery({
    queryKey: statusKey,
    queryFn: () => check(),
    enabled,
    networkMode: "always",
    retry: false,
    refetchOnWindowFocus: (query) =>
      !checkPending.current &&
      (query.state.data?.state === "missing" ||
        query.state.data?.state === "outdated"),
  })
  const reviseStatus = async (choose: boolean) => {
    if (checkPending.current || !isLoginSessionCurrent(login)) return
    checkPending.current = true
    setChecking(true)
    try {
      const probe = await check(choose)
      cache.setQueryData(statusKey, probe)
    } catch {
      if (isLoginSessionCurrent(login) && status.data) {
        cache.setQueryData<LocalCodexStatus>(statusKey, {
          state: "unavailable",
          minimumVersion: status.data.minimumVersion,
          path: status.data.path,
          version: status.data.version,
        })
      }
    } finally {
      checkPending.current = false
      setChecking(false)
    }
  }
  return { status, checking, reviseStatus }
}

export function useLocalCodex(
  ownerId: string,
  login: LoginSessionBoundary,
  readOnly: boolean,
  enabled = true
) {
  const cache = useQueryClient()
  const key = localCodexKeys(ownerId, login, readOnly)
  const statusKey = [...key, "status"] as const
  const [live, setLive] = useState<{
    runtimeId: string
    turns: readonly LocalLiveTurn[]
  }>()
  const { submitting, submit } = useDesktopTaskSession()
  const { status, checking, reviseStatus } = useLocalCodexStatus(
    ownerId,
    login,
    readOnly,
    enabled
  )
  const runtimeId =
    status.data?.state === "ready" ? status.data.runtimeId : undefined
  const activeKey = [...key, runtimeId] as const
  const record = (
    id: string,
    events: readonly LocalCodexEvent[],
    acceptedFirstTurn = false
  ) => {
    setLive((previous) => ({
      runtimeId: id,
      turns: applyLocalTurnEvents(
        previous?.runtimeId === id ? previous.turns : [],
        events,
        acceptedFirstTurn
      ),
    }))
  }

  useEffect(() => {
    const statusKey = [
      ...localCodexKeys(ownerId, login, readOnly),
      "status",
    ] as const
    let active = true
    let streamFrame: number | null = null
    let streamFallbackTimer: number | null = null
    let pendingRuntimeId: string | undefined
    let pendingStreamEvents: StreamEvent[] = []
    let pendingStreamCharacters = 0
    const cancelStreamFlush = () => {
      if (streamFrame !== null) {
        window.cancelAnimationFrame(streamFrame)
        streamFrame = null
      }
      if (streamFallbackTimer !== null) {
        window.clearTimeout(streamFallbackTimer)
        streamFallbackTimer = null
      }
    }
    const runtimeIsCurrent = (id: string) => {
      const current = cache.getQueryData<LocalCodexStatus>(statusKey)
      return (
        active &&
        isLoginSessionCurrent(login) &&
        current?.state === "ready" &&
        current.runtimeId === id
      )
    }
    const clearPendingStreamEvents = () => {
      pendingStreamEvents = []
      pendingStreamCharacters = 0
      pendingRuntimeId = undefined
      cancelStreamFlush()
    }
    const takePendingStreamEvents = (id: string) => {
      const events =
        pendingRuntimeId === id && runtimeIsCurrent(id)
          ? pendingStreamEvents
          : []
      clearPendingStreamEvents()
      return events
    }
    const flushStreamEvents = () => {
      const id = pendingRuntimeId
      if (!id) {
        cancelStreamFlush()
        return
      }
      const events = takePendingStreamEvents(id)
      if (events.length > 0) record(id, events)
    }
    const scheduleStreamFlush = () => {
      if (streamFrame === null)
        streamFrame = window.requestAnimationFrame(flushStreamEvents)
      if (streamFallbackTimer === null)
        streamFallbackTimer = window.setTimeout(() => {
          recordDesktopAnimationFrameFallback()
          flushStreamEvents()
        }, localCodexStreamFrameFallbackDelayMs)
    }
    const unsubscribe = localCodex.subscribe((notification) => {
      if (notification.ownerId !== ownerId || !isLoginSessionCurrent(login))
        return
      const status = cache.getQueryData<LocalCodexStatus>(statusKey)
      if (
        status?.state !== "ready" ||
        status.runtimeId !== notification.runtimeId
      )
        return
      const event = notification.event
      const runtimeKey = [
        ...localCodexKeys(ownerId, login, readOnly),
        notification.runtimeId,
      ] as const
      if (event.kind === "runtimeClosed") {
        flushStreamEvents()
        cache.setQueryData(statusKey, {
          state: "unavailable",
          minimumVersion: status.minimumVersion,
          path: status.path,
          version: status.version,
        })
        cache.removeQueries({ queryKey: runtimeKey })
        setLive(undefined)
        return
      }
      if (readOnly) return
      if (
        event.kind === "assistantDelta" ||
        event.kind === "commandOutputDelta"
      ) {
        if (
          pendingRuntimeId !== undefined &&
          pendingRuntimeId !== notification.runtimeId
        )
          clearPendingStreamEvents()
        // Bound bursts even when a hidden window cannot run either callback.
        if (
          pendingStreamEvents.length >= maxPendingStreamEvents ||
          pendingStreamCharacters + event.delta.length >
            maxPendingStreamCharacters
        )
          flushStreamEvents()
        pendingRuntimeId = notification.runtimeId
        pendingStreamCharacters += event.delta.length
        const last = pendingStreamEvents.at(-1)
        if (
          last?.kind === event.kind &&
          last.threadId === event.threadId &&
          last.turnId === event.turnId &&
          last.itemId === event.itemId
        ) {
          last.delta += event.delta
          last.truncated ||= event.truncated
        } else {
          pendingStreamEvents.push({ ...event })
        }
        scheduleStreamFlush()
        return
      }
      const earlierStreamEvents = takePendingStreamEvents(
        notification.runtimeId
      )
      if (event.kind === "computerStatus") {
        if (earlierStreamEvents.length > 0)
          record(notification.runtimeId, earlierStreamEvents)
        if (
          event.computer.state !== "idle" &&
          (event.computer.turnId ?? event.turnId) !== event.turnId
        )
          return
        const queryKey = [
          ...localTurnKey(
            [...runtimeKey, "thread", event.threadId],
            event.turnId
          ),
          "computer",
        ]
        // A notification can arrive during the first read, before any data is cached.
        void cache.cancelQueries({ queryKey, exact: true }).then(() => {
          const active = cache.getQueryData<LocalCodexStatus>(statusKey)
          if (
            isLoginSessionCurrent(login) &&
            active?.state === "ready" &&
            active.runtimeId === notification.runtimeId
          )
            return cache.invalidateQueries({ queryKey, exact: true })
        })
        return
      }
      if (
        event.kind === "approvalRequested" ||
        event.kind === "approvalResolved" ||
        event.kind === "turnCompleted"
      ) {
        const approvalKey = [
          ...localTurnKey(
            [...runtimeKey, "thread", event.threadId],
            event.turnId
          ),
          "approvals",
        ]
        void cache.cancelQueries({ queryKey: approvalKey }).then(async () => {
          const active = cache.getQueryData<LocalCodexStatus>(statusKey)
          if (
            !isLoginSessionCurrent(login) ||
            active?.state !== "ready" ||
            active.runtimeId !== notification.runtimeId
          )
            return
          if (event.kind !== "approvalRequested") {
            cache.setQueryData<LocalCodexApproval[]>(approvalKey, (current) =>
              current?.filter((approval) =>
                event.kind === "approvalResolved"
                  ? approval.id !== event.approvalId
                  : approval.turnId !== event.turnId
              )
            )
          }
          await cache.invalidateQueries({ queryKey: approvalKey })
        })
      }
      if (
        event.kind === "questionRequested" ||
        event.kind === "questionResolved" ||
        event.kind === "turnCompleted"
      ) {
        const questionKey = [
          ...runtimeKey,
          "thread",
          event.threadId,
          "questions",
        ] as const
        void cache.cancelQueries({ queryKey: questionKey }).then(async () => {
          const active = cache.getQueryData<LocalCodexStatus>(statusKey)
          if (
            !isLoginSessionCurrent(login) ||
            active?.state !== "ready" ||
            active.runtimeId !== notification.runtimeId
          )
            return
          cache.setQueryData<LocalCodexQuestionRequest[]>(
            questionKey,
            (current) => {
              if (event.kind === "questionRequested") {
                return [
                  ...(current?.filter(
                    (request) => request.id !== event.question.id
                  ) ?? []),
                  event.question,
                ]
              }
              return current?.filter((request) =>
                event.kind === "questionResolved"
                  ? request.id !== event.questionId
                  : request.turnId !== event.turnId
              )
            }
          )
          await cache.invalidateQueries({ queryKey: questionKey })
        })
      }
      const requestProjectionEvent =
        event.kind === "approvalRequested" ||
        event.kind === "approvalResolved" ||
        event.kind === "questionRequested" ||
        event.kind === "questionResolved"
      if (!requestProjectionEvent)
        record(notification.runtimeId, [...earlierStreamEvents, event])
      else if (earlierStreamEvents.length > 0)
        record(notification.runtimeId, earlierStreamEvents)
      if (event.kind === "itemCompleted" && event.item.kind === "user") {
        const detailKey = [...runtimeKey, "thread", event.threadId]
        const refresh = (queryKey: readonly unknown[], exact = true) => {
          const filters = { queryKey, exact }
          return cache.cancelQueries(filters).then(() => {
            const active = cache.getQueryData<LocalCodexStatus>(statusKey)
            if (
              isLoginSessionCurrent(login) &&
              active?.state === "ready" &&
              active.runtimeId === notification.runtimeId
            )
              return cache.invalidateQueries(filters)
          })
        }
        // turn/start can return before Codex records the first message and its thread preview.
        void refresh([...runtimeKey, "list"], false)
        if (!cache.getQueryData<LocalCodexThread>(detailKey)?.title)
          void refresh(detailKey)
      }
      if (event.kind === "turnCompleted") {
        const threadKey = [...runtimeKey, "thread", event.threadId]
        // Discard reads begun before the terminal event even on the first load.
        void cache.cancelQueries({ queryKey: threadKey }).then(() => {
          if (!isLoginSessionCurrent(login)) return
          return cache.invalidateQueries({ queryKey: threadKey })
        })
        void cache.invalidateQueries({ queryKey: [...runtimeKey, "list"] })
      }
    })
    const unsubscribeStatus = localCodex.subscribeStatus((notification) => {
      if (
        notification.ownerId !== ownerId ||
        !active ||
        !isLoginSessionCurrent(login)
      )
        return
      const previous = cache.getQueryData<LocalCodexStatus>(statusKey)
      if (
        previous?.state === "ready" &&
        (notification.status.state !== "ready" ||
          notification.status.runtimeId !== previous.runtimeId)
      ) {
        clearPendingStreamEvents()
        cache.removeQueries({
          queryKey: [
            ...localCodexKeys(ownerId, login, readOnly),
            previous.runtimeId,
          ],
        })
        setLive(undefined)
      }
      cache.setQueryData(statusKey, notification.status)
    })
    return () => {
      active = false
      clearPendingStreamEvents()
      unsubscribe()
      unsubscribeStatus()
    }
  }, [ownerId, login, cache, readOnly])

  const isActiveRuntime = () => {
    const current = cache.getQueryData<LocalCodexStatus>(statusKey)
    return (
      runtimeId && current?.state === "ready" && runtimeId === current.runtimeId
    )
  }
  async function inRuntime<T>(
    operation: () => Promise<T>,
    onRuntimeClosed?: (value: T) => T
  ): Promise<T> {
    return forWorkbenchLogin(login, async () => {
      if (!isActiveRuntime()) throw new Error("LOCAL_CODEX_RUNTIME_CHANGED")
      const result = await operation()
      if (isActiveRuntime()) return result
      if (onRuntimeClosed) return onRuntimeClosed(result)
      throw new Error("LOCAL_CODEX_RUNTIME_CHANGED")
    })
  }

  return {
    status,
    checking,
    reviseStatus,
    runtimeId,
    activeKey,
    submitting,
    submit,
    live: live?.runtimeId && live.runtimeId === runtimeId ? live.turns : [],
    inRuntime,
    submitInRuntime: (operation: () => Promise<LocalCodexSubmission>) =>
      inRuntime<LocalCodexSubmission>(
        operation,
        ({ threadId, clientUserMessageId }) => ({
          state: "uncertain",
          threadId,
          clientUserMessageId,
        })
      ),
    turnAccepted: (
      threadId: string,
      turn: LocalCodexTurn,
      acceptedFirstTurn = false
    ) => {
      if (!runtimeId || !isActiveRuntime() || !isLoginSessionCurrent(login))
        return
      record(
        runtimeId,
        [
          {
            kind: "turnStarted",
            threadId,
            turnId: turn.id,
            turn,
          },
        ],
        acceptedFirstTurn
      )
      void cache.invalidateQueries({
        queryKey: [...activeKey, "thread", threadId],
      })
    },
  }
}
