import type {
  ModelPreference,
  UsageMeasurementMethod,
} from "@linksense/shared"
import { getNativeCodexPayload, type ConversationEvent } from "@/api/contracts"

export type ConversationModelContextUsage = Readonly<{
  turnId: string | null
  usedTokens: number
  modelContextWindow: number | null
  modelName?: string
  measurementMethod?: UsageMeasurementMethod
}>

export type ConversationModelContextUsageSnapshot = Readonly<{
  used_tokens: number
  model_context_window: number | null
  model?: string
  measurement_method?: UsageMeasurementMethod
  input_tokens?: number
  cached_input_tokens?: number
  output_tokens?: number
  reasoning_output_tokens?: number
}>

export type ConversationContextBreakdown = ConversationModelContextUsage &
  Readonly<{
    inputTokens: number
    cachedInputTokens: number
    outputTokens: number
    reasoningOutputTokens: number
  }>

export type ConversationContextRow = Readonly<{
  key: "input" | "cached" | "output" | "reasoning" | "free"
  tokens: number
  colorClass: string | null
  showPercent: boolean
}>

export function equalConversationContextBreakdown(
  a: ConversationContextBreakdown | null | undefined,
  b: ConversationContextBreakdown | null | undefined
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.turnId === b.turnId &&
    a.usedTokens === b.usedTokens &&
    a.modelContextWindow === b.modelContextWindow &&
    a.inputTokens === b.inputTokens &&
    a.cachedInputTokens === b.cachedInputTokens &&
    a.outputTokens === b.outputTokens &&
    a.reasoningOutputTokens === b.reasoningOutputTokens
  )
}

/**
 * Context categories shared by the session rail and the composer context card.
 * Reasoning is already counted in output tokens, so it has no separate share.
 */
export function buildConversationContextRows(
  breakdown: ConversationContextBreakdown | null,
  usedTokens: number | null,
  totalTokens: number | null
): ConversationContextRow[] {
  if (!breakdown || usedTokens === null) return []
  const rows: ConversationContextRow[] = [
    {
      key: "input",
      tokens: Math.max(0, breakdown.inputTokens - breakdown.cachedInputTokens),
      colorClass: "bg-[var(--chart-1)]",
      showPercent: true,
    },
    {
      key: "cached",
      tokens: breakdown.cachedInputTokens,
      colorClass: "bg-[var(--chart-2)]",
      showPercent: true,
    },
    {
      key: "output",
      tokens: breakdown.outputTokens,
      colorClass: "bg-[var(--chart-3)]",
      showPercent: true,
    },
    {
      key: "reasoning",
      tokens: breakdown.reasoningOutputTokens,
      colorClass: null,
      showPercent: false,
    },
  ]
  if (totalTokens !== null) {
    rows.push({
      key: "free",
      tokens: Math.max(0, totalTokens - usedTokens),
      colorClass: null,
      showPercent: true,
    })
  }
  return rows
}

export function selectLatestConversationContextBreakdown(
  events: readonly ConversationEvent[],
  snapshot?: ConversationModelContextUsageSnapshot | null
): ConversationContextBreakdown | null {
  let latest: (ConversationContextBreakdown & { sequenceNo: number }) | null =
    null
  for (const event of events) {
    const native = getNativeCodexPayload(event)
    if (native?.method !== "thread/tokenUsage/updated") continue
    if (latest && event.sequence_no < latest.sequenceNo) continue
    latest = {
      turnId: event.turn_id ?? native.params.turnId,
      usedTokens: native.params.tokenUsage.last.totalTokens,
      modelContextWindow: native.params.tokenUsage.modelContextWindow,
      inputTokens: native.params.tokenUsage.last.inputTokens,
      cachedInputTokens: native.params.tokenUsage.last.cachedInputTokens,
      outputTokens: native.params.tokenUsage.last.outputTokens,
      reasoningOutputTokens:
        native.params.tokenUsage.last.reasoningOutputTokens,
      sequenceNo: event.sequence_no,
    }
  }
  if (!latest) return contextBreakdownFromSnapshot(snapshot)
  return {
    turnId: latest.turnId,
    usedTokens: latest.usedTokens,
    modelContextWindow: latest.modelContextWindow,
    inputTokens: latest.inputTokens,
    cachedInputTokens: latest.cachedInputTokens,
    outputTokens: latest.outputTokens,
    reasoningOutputTokens: latest.reasoningOutputTokens,
  }
}

function contextBreakdownFromSnapshot(
  snapshot?: ConversationModelContextUsageSnapshot | null
): ConversationContextBreakdown | null {
  if (!snapshot) return null
  const {
    used_tokens,
    model_context_window,
    input_tokens,
    cached_input_tokens,
    output_tokens,
    reasoning_output_tokens,
  } = snapshot
  if (
    input_tokens === undefined ||
    cached_input_tokens === undefined ||
    output_tokens === undefined ||
    reasoning_output_tokens === undefined
  ) {
    return null
  }
  return {
    turnId: null,
    usedTokens: used_tokens,
    modelContextWindow: model_context_window,
    inputTokens: input_tokens,
    cachedInputTokens: cached_input_tokens,
    outputTokens: output_tokens,
    reasoningOutputTokens: reasoning_output_tokens,
  }
}

/**
 * Tokens the context shrank by when the given compaction item ran, or null
 * when the native stream does not report both sizes.
 *
 * The size before the compaction is the last one reported before the item,
 * which belongs to the preceding turn, so the whole conversation stream is
 * needed. The compacted size is the smallest one reported from the item up to
 * the next compaction: the compaction request itself still reports the
 * pre-compaction size, and the context only grows again afterwards.
 */
export function selectContextCompactionSavedTokens(
  events: readonly ConversationEvent[],
  itemId: string | undefined
): number | null {
  if (!itemId) return null
  let beforeCompaction: number | null = null
  let compacted: number | null = null
  let compactionStarted = false
  for (const event of events) {
    const native = getNativeCodexPayload(event)
    if (!native) continue
    if (
      native.method === "item/started" ||
      native.method === "item/completed"
    ) {
      if (native.params.item.type !== "contextCompaction") continue
      if (native.params.item.id !== itemId) {
        // A later compaction owns every size reported after it.
        if (compactionStarted) break
        continue
      }
      compactionStarted = true
      continue
    }
    if (native.method !== "thread/tokenUsage/updated") continue
    const usedTokens = native.params.tokenUsage.last.totalTokens
    if (!compactionStarted) {
      beforeCompaction = usedTokens
      continue
    }
    compacted =
      compacted === null ? usedTokens : Math.min(compacted, usedTokens)
  }
  if (beforeCompaction === null || compacted === null) return null
  const savedTokens = beforeCompaction - compacted
  return savedTokens > 0 ? savedTokens : null
}

export function selectConversationModelContextUsage(
  events: readonly ConversationEvent[],
  snapshot?: ConversationModelContextUsageSnapshot | null,
  catalog?: Pick<ModelPreference, "models" | "selected_model">
): ConversationModelContextUsage | null {
  const native = selectLatestConversationModelContextUsage(events)
  if (!native && !snapshot) return null

  // Older request snapshots have a breakdown but no model identity.
  // Falling back to the selected model is only valid for the native cursor.
  const requestModel = native ? undefined : snapshot?.model
  const measurementMethod = native ? undefined : snapshot?.measurement_method
  const requestUsage =
    !native &&
    (requestModel !== undefined ||
      measurementMethod !== undefined ||
      snapshot?.input_tokens !== undefined)
  const modelId = requestUsage ? requestModel : catalog?.selected_model
  const model = catalog?.models.find((candidate) => candidate.id === modelId)

  if (native) {
    return {
      ...native,
      modelContextWindow:
        native.modelContextWindow ?? model?.context_window ?? null,
    }
  }
  if (!snapshot) return null
  return {
    turnId: null,
    usedTokens: snapshot.used_tokens,
    modelContextWindow:
      snapshot.model_context_window ?? model?.context_window ?? null,
    ...(requestModel && { modelName: model?.display_name ?? requestModel }),
    ...(measurementMethod && { measurementMethod }),
  }
}

export function selectLatestConversationModelContextUsage(
  events: readonly ConversationEvent[]
): ConversationModelContextUsage | null {
  let latest:
    (ConversationModelContextUsage & Readonly<{ sequenceNo: number }>) | null =
    null

  for (const event of events) {
    const native = getNativeCodexPayload(event)
    if (native?.method !== "thread/tokenUsage/updated") continue
    if (latest && event.sequence_no < latest.sequenceNo) continue
    latest = {
      turnId: event.turn_id ?? native.params.turnId,
      usedTokens: native.params.tokenUsage.last.totalTokens,
      modelContextWindow: native.params.tokenUsage.modelContextWindow,
      sequenceNo: event.sequence_no,
    }
  }

  if (!latest) return null
  return {
    turnId: latest.turnId,
    usedTokens: latest.usedTokens,
    modelContextWindow: latest.modelContextWindow,
  }
}
