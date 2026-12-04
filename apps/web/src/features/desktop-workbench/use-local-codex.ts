import { useEffect, useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"

import { isLoginSessionCurrent, type LoginSessionBoundary } from "@/api/session"

import {
  localCodex,
  type LocalCodexApproval,
  type LocalCodexEvent,
  type LocalCodexStatus,
  type LocalCodexThread,
  type LocalCodexTurn,
} from "./local-codex-bridge"
import { applyLocalTurnEvent, type LocalLiveTurn } from "./local-live-turns"
import { forWorkbenchLogin } from "./workbench-session"

export type LocalCodexWorkbench = ReturnType<typeof useLocalCodex>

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

export function useLocalCodex(
  ownerId: string,
  login: LoginSessionBoundary,
  localActive: boolean,
  readOnly: boolean
) {
  const cache = useQueryClient()
  const key = localCodexKeys(ownerId, login, readOnly)
  const statusKey = [...key, "status"] as const
  const [live, setLive] = useState<{
    runtimeId: string
    turns: readonly LocalLiveTurn[]
  }>()
  const [checking, setChecking] = useState(false)
  const checkPending = useRef(false)
  const submitPending = useRef(false)
  const [submitting, setSubmitting] = useState(false)
  const check = (choose = false) =>
    forWorkbenchLogin(login, async () => {
      const status = await (choose ? localCodex.choose() : localCodex.recheck())
      // App Server can exit between starting and returning the ready status.
      return status.state === "ready" ? localCodex.status() : status
    })
  const status = useQuery({
    queryKey: statusKey,
    queryFn: () => check(),
    enabled: localActive,
    networkMode: "always",
    retry: false,
    refetchOnWindowFocus: (query) =>
      !checkPending.current &&
      (query.state.data?.state === "missing" ||
        query.state.data?.state === "outdated"),
  })
  const runtimeId =
    status.data?.state === "ready" ? status.data.runtimeId : undefined
  const activeKey = [...key, runtimeId] as const
  const record = (
    id: string,
    event: LocalCodexEvent,
    acceptedFirstTurn = false
  ) => {
    setLive((previous) => ({
      runtimeId: id,
      turns: applyLocalTurnEvent(
        previous?.runtimeId === id ? previous.turns : [],
        event,
        acceptedFirstTurn
      ),
    }))
  }

  useEffect(() => {
    const statusKey = [
      ...localCodexKeys(ownerId, login, readOnly),
      "status",
    ] as const
    return localCodex.subscribe((notification) => {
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
      if (event.kind === "computerStatus") {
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
        event.kind !== "approvalRequested" &&
        event.kind !== "approvalResolved"
      )
        record(notification.runtimeId, event)
      if (event.kind === "itemCompleted" && event.item.kind === "user") {
        const detailKey = [...runtimeKey, "thread", event.threadId]
        const refresh = (queryKey: readonly unknown[]) => {
          const filters = { queryKey, exact: true }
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
        void refresh([...runtimeKey, "list"])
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
  }, [ownerId, login, cache, readOnly])

  const reviseStatus = async (choose: boolean) => {
    if (checkPending.current || !isLoginSessionCurrent(login)) return
    checkPending.current = true
    setChecking(true)
    try {
      const probe = await check(choose)
      cache.setQueryData(statusKey, probe)
    } catch {
      if (isLoginSessionCurrent(login)) {
        if (status.data) {
          cache.setQueryData<LocalCodexStatus>(statusKey, {
            state: "unavailable",
            minimumVersion: status.data.minimumVersion,
            path: status.data.path,
            version: status.data.version,
          })
        }
      }
    } finally {
      checkPending.current = false
      setChecking(false)
    }
  }

  async function inRuntime<T>(operation: () => Promise<T>): Promise<T> {
    const isActiveRuntime = () => {
      const current = cache.getQueryData<typeof status.data>(statusKey)
      return (
        runtimeId &&
        current?.state === "ready" &&
        runtimeId === current.runtimeId
      )
    }
    return forWorkbenchLogin(login, async () => {
      if (!isActiveRuntime()) throw new Error("LOCAL_CODEX_RUNTIME_CHANGED")
      const result = await operation()
      if (!isActiveRuntime()) throw new Error("LOCAL_CODEX_RUNTIME_CHANGED")
      return result
    })
  }

  return {
    status,
    checking,
    reviseStatus,
    runtimeId,
    activeKey,
    submitting,
    submit: async (operation: () => Promise<void>) => {
      if (submitPending.current || !isLoginSessionCurrent(login)) return
      submitPending.current = true
      setSubmitting(true)
      try {
        await operation()
      } finally {
        submitPending.current = false
        setSubmitting(false)
      }
    },
    live: live?.runtimeId && live.runtimeId === runtimeId ? live.turns : [],
    inRuntime,
    turnAccepted: (
      threadId: string,
      turn: LocalCodexTurn,
      acceptedFirstTurn = false
    ) => {
      if (!runtimeId || !isLoginSessionCurrent(login)) return
      record(
        runtimeId,
        {
          kind: "turnStarted",
          threadId,
          turnId: turn.id,
          turn,
        },
        acceptedFirstTurn
      )
      void cache.invalidateQueries({
        queryKey: [...activeKey, "thread", threadId],
      })
    },
  }
}
