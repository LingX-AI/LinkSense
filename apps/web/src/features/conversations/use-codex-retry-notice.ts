import { useCallback, useEffect, useRef, useState } from "react"

import { getNativeCodexPayload, type ConversationEvent } from "@/api/contracts"

const codexRetryNoticeDelayMs = 5_000
// Codex release builds can suppress the first WebSocket retry notification.
const maxStartingRetryAttempt = 2

type RetryCount = Readonly<{ attempt: number; total: number }>

export type CodexRetryNotice = Readonly<{
  turnId: string
  count: RetryCount | null
}>

type RetryEpisode = {
  conversationId: string
  firstEventId: string
  visibleAt: number
  hasShownCount: boolean
  notice: CodexRetryNotice
}

type RetrySignal =
  { kind: "retry"; count: RetryCount | null } | { kind: "clear" }

function retryCountFromMessage(message: string | undefined): RetryCount | null {
  // Codex 0.168.0 reports attempts in the error message passed through Runner.
  const match = message?.match(/^Reconnecting\.\.\. ([1-9]\d*)\/([1-9]\d*)$/u)
  if (!match) return null
  const attempt = Number(match[1])
  const total = Number(match[2])
  return Number.isSafeInteger(attempt) &&
    Number.isSafeInteger(total) &&
    attempt <= total
    ? { attempt, total }
    : null
}

function retrySignal(event: ConversationEvent): RetrySignal | undefined {
  const native = getNativeCodexPayload(event)
  switch (native?.method) {
    case "error": {
      if (!native.params.willRetry) return { kind: "clear" }
      const { codexErrorInfo, message } = native.params.error
      if (
        typeof codexErrorInfo === "object" &&
        codexErrorInfo !== null &&
        "responseStreamDisconnected" in codexErrorInfo
      ) {
        return { kind: "retry", count: retryCountFromMessage(message) }
      }
      return
    }
    case "item/agentMessage/delta":
    case "item/plan/delta":
    case "item/reasoning/summaryTextDelta":
    case "item/reasoning/textDelta":
    case "item/started":
    case "item/completed":
    case "turn/plan/updated":
    case "turn/completed":
      return { kind: "clear" }
  }
}

export function useCodexRetryNotice({
  conversationId,
  turnId,
  events,
}: {
  conversationId?: string
  turnId?: string
  events?: readonly ConversationEvent[]
}): {
  notice: CodexRetryNotice | null
  observeEvent: (event: ConversationEvent) => void
} {
  const observationRef = useRef<{
    conversationId: string
    sequence: number
    episode: RetryEpisode | null
  } | null>(null)
  const [episode, setEpisode] = useState<RetryEpisode | null>(null)
  const [visibleEventId, setVisibleEventId] = useState<string>()
  const shownCountEventIdRef = useRef<string | undefined>(undefined)

  const observeEvent = useCallback(
    (event: ConversationEvent) => {
      if (
        !conversationId ||
        !event.turn_id ||
        (turnId && event.turn_id !== turnId)
      ) {
        return
      }
      const current =
        observationRef.current?.conversationId === conversationId
          ? observationRef.current
          : null
      if (current && event.sequence_no <= current.sequence) return
      const signal = retrySignal(event)
      if (!signal) return

      const previous = current?.episode ?? null
      const sameTurn = previous?.notice.turnId === event.turn_id
      const next =
        signal.kind === "retry"
          ? {
              conversationId,
              firstEventId: sameTurn ? previous.firstEventId : event.id,
              visibleAt: sameTurn
                ? previous.visibleAt
                : Date.now() + codexRetryNoticeDelayMs,
              hasShownCount:
                sameTurn &&
                (previous.hasShownCount ||
                  shownCountEventIdRef.current === previous.firstEventId),
              notice: { turnId: event.turn_id, count: signal.count },
            }
          : sameTurn
            ? null
            : previous
      observationRef.current = {
        conversationId,
        sequence: event.sequence_no,
        episode: next,
      }
      if (next !== previous) setEpisode(next)
    },
    [conversationId, turnId]
  )

  useEffect(() => {
    if (!turnId || !events) return
    // The detail cursor may already cover an active retry. Live progress and
    // the detail snapshot both advance the same sequence before rendering it.
    for (const event of events) observeEvent(event)
  }, [events, observeEvent, turnId])

  const activeEpisode =
    episode &&
    episode.conversationId === conversationId &&
    episode.notice.turnId === turnId
      ? episode
      : null
  const firstEventId = activeEpisode?.firstEventId
  const visibleAt = activeEpisode?.visibleAt
  useEffect(() => {
    if (!firstEventId || visibleAt === undefined) return
    const timer = window.setTimeout(
      () => setVisibleEventId(firstEventId),
      Math.max(0, visibleAt - Date.now())
    )
    return () => window.clearTimeout(timer)
  }, [firstEventId, visibleAt])

  const visibleEpisode =
    activeEpisode && visibleEventId === firstEventId ? activeEpisode : null
  const notice = visibleEpisode?.notice ?? null
  const count = notice?.count
  const showCount =
    visibleEpisode !== null &&
    count != null &&
    (count.attempt <= maxStartingRetryAttempt || visibleEpisode.hasShownCount)
  const numberedEventId = showCount ? firstEventId : undefined
  useEffect(() => {
    // Replayed events can arrive together. Record the starting count after
    // the render commits so a hidden count cannot enable numbering.
    if (numberedEventId) shownCountEventIdRef.current = numberedEventId
  }, [numberedEventId])

  return {
    notice: notice && count && !showCount ? { ...notice, count: null } : notice,
    observeEvent,
  }
}
