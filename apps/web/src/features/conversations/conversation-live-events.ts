import {
  AI_HARNESS_OUTPUT_LIMIT,
  conversationStartFailurePayloadSchema,
  maxHarnessToolEvents,
} from "@linksense/shared"
import {
  getHarnessActivity,
  getNativeCodexPayload,
  type ConversationEvent,
} from "@/api/contracts"

const LIVE_EVENT_LIMIT = 200
const STREAM_ONLY_NATIVE_METHODS = new Set([
  "item/agentMessage/delta",
  "item/plan/delta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/summaryPartAdded",
  "item/reasoning/textDelta",
])

export function isStreamOnlyNativeEvent(event: ConversationEvent) {
  const native = getNativeCodexPayload(event)
  return native ? STREAM_ONLY_NATIVE_METHODS.has(native.method) : false
}

export function appendConversationLiveEvent(
  current: ConversationEvent[],
  event: ConversationEvent
): ConversationEvent[] {
  if (
    (event.type === "conversation.status.changed" &&
      typeof event.payload === "object" &&
      event.payload !== null &&
      "error_code" in event.payload &&
      event.payload.error_code === AI_HARNESS_OUTPUT_LIMIT) ||
    (event.type === "conversation.error" &&
      conversationStartFailurePayloadSchema.safeParse(event.payload).success)
  ) {
    return current.some((value) => value.id === event.id)
      ? current
      : [...current, event].slice(-maxHarnessToolEvents)
  }
  const activity = getHarnessActivity(event)
  if (activity) {
    // A reasoning update is a snapshot. Keep its first position as well as
    // the latest body without pushing tools or commentary out of the window.
    let firstReasoning = false
    const retained: ConversationEvent[] = []
    for (const value of current) {
      if (value.id === event.id) return current
      const previous = value.turn_id === event.turn_id && getHarnessActivity(value)
      if (previous && previous.kind === "plan" && activity.kind === "plan") {
        if (value.sequence_no >= event.sequence_no) return current
        continue
      }
      if (
        previous && previous.kind === "reasoning" &&
        activity.kind === "reasoning" && previous.item_id === activity.item_id
      ) {
        if (!previous.streaming || value.sequence_no >= event.sequence_no)
          return current
        if (firstReasoning) continue
        firstReasoning = true
      }
      retained.push(value)
    }
    const next = [...retained, event]
    if (next.length > maxHarnessToolEvents) {
      const index = next.findIndex(
        (value) => getHarnessActivity(value)?.kind !== "plan"
      )
      next.splice(Math.max(0, index), 1)
    }
    return next
  }
  const native = getNativeCodexPayload(event)
  if (!native || STREAM_ONLY_NATIVE_METHODS.has(native.method)) return current

  if (
    native.method === "turn/plan/updated" &&
    current.some(
      (value) =>
        value.turn_id === event.turn_id &&
        value.sequence_no > event.sequence_no &&
        getNativeCodexPayload(value)?.method === "turn/plan/updated"
    )
  ) {
    return current
  }

  const retained = current.filter((value) => {
    if (value.id === event.id) return false
    const existingNative = getNativeCodexPayload(value)
    if (native.method === "thread/tokenUsage/updated") {
      return existingNative?.method !== "thread/tokenUsage/updated"
    }
    if (native.method !== "turn/plan/updated") return true
    return !(
      existingNative?.method === "turn/plan/updated" &&
      value.turn_id === event.turn_id
    )
  })

  const next = [...retained, event]
  let excess = next.length - LIVE_EVENT_LIMIT
  if (excess <= 0) return next

  // Plans are current turn state, not rolling tool activity. Evict tools first
  // so a long task cannot revive an older plan from the cached detail response.
  return next
    .filter((value) => {
      if (
        excess <= 0 ||
        getNativeCodexPayload(value)?.method === "turn/plan/updated"
      ) {
        return true
      }
      excess -= 1
      return false
    })
    .slice(-LIVE_EVENT_LIMIT)
}
