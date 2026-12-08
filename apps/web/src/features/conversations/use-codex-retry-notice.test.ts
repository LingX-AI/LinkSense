import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ConversationEvent } from "@/api/contracts"
import { useCodexRetryNotice } from "@/features/conversations/use-codex-retry-notice"

const scope = { conversationId: "conversation-1", turnId: "turn-1" }

describe("Codex retry notice", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("reveals the latest native count five seconds after the first notification", () => {
    const { result } = renderHook(() => useCodexRetryNotice(scope))

    act(() => result.current.observeEvent(retryEvent(1, "Reconnecting... 1/5")))
    act(() => vi.advanceTimersByTime(2_000))
    act(() => result.current.observeEvent(retryEvent(2, "Reconnecting... 2/5")))
    act(() => vi.advanceTimersByTime(2_999))
    expect(result.current.notice).toBeNull()

    act(() => vi.advanceTimersByTime(1))
    expect(result.current.notice).toEqual({
      turnId: scope.turnId,
      count: { attempt: 2, total: 5 },
    })
    act(() => result.current.observeEvent(retryEvent(3, "Reconnecting... 5/5")))
    act(() => vi.advanceTimersByTime(75_000))
    expect(result.current.notice?.count).toEqual({ attempt: 5, total: 5 })
    act(() => result.current.observeEvent(retryEvent(4, "Reconnecting... 1/5")))
    expect(result.current.notice?.count).toEqual({ attempt: 1, total: 5 })
  })

  it("reveals a plain notice when a burst reaches the last retry during the delay", () => {
    const { result } = renderHook(() => useCodexRetryNotice(scope))

    act(() => result.current.observeEvent(retryEvent(1, "Reconnecting... 1/5")))
    for (const [attempt, elapsedMs] of [
      [2, 200],
      [3, 400],
      [4, 800],
      [5, 1_600],
    ] as const) {
      act(() => vi.advanceTimersByTime(elapsedMs))
      act(() =>
        result.current.observeEvent(
          retryEvent(attempt, `Reconnecting... ${attempt}/5`)
        )
      )
    }
    act(() => vi.advanceTimersByTime(1_999))
    expect(result.current.notice).toBeNull()

    act(() => vi.advanceTimersByTime(1))
    expect(result.current.notice).toEqual({ turnId: scope.turnId, count: null })
  })

  it("begins numbering from an observed native restart after a late first notice", () => {
    const { result } = renderHook(() => useCodexRetryNotice(scope))

    act(() => result.current.observeEvent(retryEvent(1, "Reconnecting... 4/5")))
    act(() => vi.advanceTimersByTime(5_000))
    expect(result.current.notice).toEqual({ turnId: scope.turnId, count: null })

    act(() => result.current.observeEvent(retryEvent(2, "Reconnecting... 5/5")))
    expect(result.current.notice?.count).toBeNull()
    act(() => result.current.observeEvent(retryEvent(3, "Reconnecting... 1/5")))
    expect(result.current.notice?.count).toEqual({ attempt: 1, total: 5 })
    act(() => result.current.observeEvent(retryEvent(4, "Reconnecting... 3/5")))
    expect(result.current.notice?.count).toEqual({ attempt: 3, total: 5 })
  })

  it("keeps a replayed late count unnumbered until a starting count is displayed", () => {
    const events = [
      retryEvent(2, "Reconnecting... 4/5"),
      retryEvent(3, "Reconnecting... 5/5"),
    ]
    const { result } = renderHook(() =>
      useCodexRetryNotice({ ...scope, events })
    )

    act(() => vi.advanceTimersByTime(5_000))
    expect(result.current.notice).toEqual({ turnId: scope.turnId, count: null })
    act(() => {
      result.current.observeEvent(retryEvent(4, "Reconnecting... 1/5"))
      result.current.observeEvent(retryEvent(5, "Reconnecting... 5/5"))
    })
    expect(result.current.notice).toEqual({ turnId: scope.turnId, count: null })
  })

  it("cancels a recovered retry before the delay and delays the next retry again", () => {
    const { result } = renderHook(() => useCodexRetryNotice(scope))

    act(() => result.current.observeEvent(retryEvent(1, "Reconnecting... 1/5")))
    act(() => vi.advanceTimersByTime(4_999))
    act(() => result.current.observeEvent(progressEvent(2)))
    act(() => vi.advanceTimersByTime(1))
    expect(result.current.notice).toBeNull()

    act(() => result.current.observeEvent(retryEvent(3, "Reconnecting... 1/5")))
    act(() => vi.advanceTimersByTime(4_999))
    expect(result.current.notice).toBeNull()
    act(() => vi.advanceTimersByTime(1))
    expect(result.current.notice?.count).toEqual({ attempt: 1, total: 5 })
  })

  it("uses the first reported attempt on re-entry and ignores replay behind fresh progress", () => {
    const retry = retryEvent(2, "Reconnecting... 2/5")
    const { result, rerender } = renderHook(
      ({ events }: { events: ConversationEvent[] }) =>
        useCodexRetryNotice({ ...scope, events }),
      {
        initialProps: {
          events: [retryEvent(1, "Reconnecting... 1/5", "old-turn"), retry],
        },
      }
    )

    act(() => vi.advanceTimersByTime(5_000))
    expect(result.current.notice?.count).toEqual({ attempt: 2, total: 5 })
    act(() => result.current.observeEvent(progressEvent(3)))
    rerender({ events: [retry] })
    act(() => result.current.observeEvent(retry))
    act(() => vi.advanceTimersByTime(5_000))
    expect(result.current.notice).toBeNull()
  })

  it.each([1, 5])(
    "clears the notice for attempt %i at the Codex terminal event for the same turn",
    (attempt) => {
      const { result } = renderHook(() => useCodexRetryNotice(scope))

      act(() =>
        result.current.observeEvent(
          retryEvent(1, `Reconnecting... ${attempt}/5`)
        )
      )
      act(() => vi.advanceTimersByTime(5_000))
      const retryingNotice = result.current.notice
      expect(retryingNotice).not.toBeNull()
      act(() => result.current.observeEvent(progressEvent(2, "old-turn")))
      expect(result.current.notice).toEqual(retryingNotice)

      act(() =>
        result.current.observeEvent(
          nativeEvent(3, "turn/completed", {
            turn: { id: "native-turn", status: "failed" },
          })
        )
      )
      expect(result.current.notice).toBeNull()
    }
  )

  it.each([
    "Reconnecting... waiting for network",
    "Reconnecting... 6/5",
    "Reconnecting... 0/5",
    "Provider said Reconnecting... 1/5",
    "Reconnecting... 1/999999999999999999999",
  ])("shows a retry without guessing a count from %s", (message) => {
    const { result } = renderHook(() => useCodexRetryNotice(scope))

    act(() => result.current.observeEvent(retryEvent(1, message)))
    act(() => vi.advanceTimersByTime(5_000))
    expect(result.current.notice).toEqual({ turnId: scope.turnId, count: null })
  })

  it("drops pending feedback when the conversation changes", () => {
    const { result, rerender } = renderHook(
      (input: typeof scope) => useCodexRetryNotice(input),
      { initialProps: scope }
    )

    act(() => result.current.observeEvent(retryEvent(1, "Reconnecting... 1/5")))
    rerender({ conversationId: "conversation-2", turnId: "turn-2" })
    act(() => vi.advanceTimersByTime(5_000))
    expect(result.current.notice).toBeNull()
  })

  it("keeps the original delay when the running turn is projected after the retry", () => {
    const { result, rerender } = renderHook(
      (input: { conversationId: string; turnId?: string }) =>
        useCodexRetryNotice(input),
      { initialProps: { conversationId: scope.conversationId } }
    )

    act(() => result.current.observeEvent(retryEvent(1, "Reconnecting... 2/5")))
    act(() => vi.advanceTimersByTime(2_000))
    rerender(scope)
    act(() => vi.advanceTimersByTime(2_999))
    expect(result.current.notice).toBeNull()
    act(() => vi.advanceTimersByTime(1))
    expect(result.current.notice?.count).toEqual({ attempt: 2, total: 5 })
  })
})

function retryEvent(
  sequence: number,
  message: string,
  turnId?: string
): ConversationEvent {
  return nativeEvent(
    sequence,
    "error",
    {
      willRetry: true,
      error: {
        message,
        codexErrorInfo: {
          responseStreamDisconnected: { httpStatusCode: null },
        },
      },
    },
    turnId
  )
}

function progressEvent(sequence: number, turnId?: string): ConversationEvent {
  return nativeEvent(
    sequence,
    "item/agentMessage/delta",
    { itemId: "answer", delta: "已恢复" },
    turnId
  )
}

function nativeEvent(
  sequence: number,
  method: "error" | "item/agentMessage/delta" | "turn/completed",
  params: Record<string, unknown>,
  turnId = scope.turnId
): ConversationEvent {
  return {
    id: `conversation-1:${sequence}`,
    type: method,
    turn_id: turnId,
    sequence_no: sequence,
    created_at: "2026-07-18T08:00:14.000Z",
    payload: {
      schema_version: 2,
      source: "codex_app_server",
      method,
      params: {
        threadId: "native-thread",
        ...(method !== "turn/completed" ? { turnId: "native-turn" } : {}),
        ...params,
      },
    },
  }
}
