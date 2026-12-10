import type {
  LocalCodexEvent,
  LocalCodexPlan,
  LocalCodexTokenUsage,
  LocalCodexTurn,
} from "./local-codex-bridge"

export type LocalLiveTurn = {
  threadId: string
  turn: LocalCodexTurn
  completedItems: ReadonlySet<string>
  plan?: LocalCodexPlan
  tokenUsage?: LocalCodexTokenUsage
  // Set when startLocalCodexTask returned the first turn of a new thread.
  acceptedFirstTurn?: boolean
}

const maxRecentTurns = 32
const maxStreamCharacters = 64 * 1024

function mergeTurns(
  base: LocalCodexTurn,
  next: LocalCodexTurn,
  status = next.status
): LocalCodexTurn {
  const items = new Map(base.items.map((item) => [item.id, item]))
  for (const item of next.items)
    items.set(item.id, { ...items.get(item.id), ...item })
  return {
    ...next,
    status,
    ...(next.diff === undefined && base.diff !== undefined
      ? { diff: base.diff }
      : {}),
    ...(next.truncated === undefined && base.truncated !== undefined
      ? { truncated: base.truncated }
      : {}),
    items: [...items.values()],
  }
}

export function applyLocalTurnEvent(
  live: readonly LocalLiveTurn[],
  event: LocalCodexEvent,
  acceptedFirstTurn = false
): readonly LocalLiveTurn[] {
  if (event.kind === "runtimeClosed") return []
  if (
    event.kind === "approvalResolved" ||
    event.kind === "approvalRequested" ||
    event.kind === "questionResolved" ||
    event.kind === "questionRequested" ||
    event.kind === "computerStatus"
  )
    return live
  const existing = live.find(
    (entry) =>
      entry.threadId === event.threadId && entry.turn.id === event.turnId
  )
  const turn = existing?.turn ?? {
    id: event.turnId,
    status: "inProgress",
    items: [],
  }
  const completedItems = new Set(existing?.completedItems)
  let plan = existing?.plan
  let tokenUsage = existing?.tokenUsage
  let next: LocalCodexTurn
  switch (event.kind) {
    case "turnStarted":
      if (event.turn.id !== event.turnId) return live
      // The start RPC can resolve after streaming or completion. Keep native
      // item notifications already received for this turn.
      next = existing
        ? mergeTurns(
            event.turn,
            turn,
            turn.status === "inProgress" ? event.turn.status : turn.status
          )
        : event.turn
      break
    case "turnCompleted":
      if (event.turn.id !== event.turnId) return live
      next = mergeTurns(turn, event.turn)
      break
    case "itemStarted":
    case "itemCompleted":
      if (turn.status !== "inProgress" || completedItems.has(event.item.id))
        return live
      next = mergeTurns(turn, { ...turn, items: [event.item] })
      if (event.kind === "itemCompleted") completedItems.add(event.item.id)
      break
    case "assistantDelta": {
      if (turn.status !== "inProgress" || completedItems.has(event.itemId))
        return live
      const before =
        turn.items.find((item) => item.id === event.itemId)?.text ?? ""
      next = mergeTurns(turn, {
        ...turn,
        items: [
          {
            id: event.itemId,
            kind: "assistant",
            text: `${before}${event.delta}`.slice(0, maxStreamCharacters),
          },
        ],
      })
      break
    }
    case "commandOutputDelta": {
      if (turn.status !== "inProgress" || completedItems.has(event.itemId))
        return live
      const current = turn.items.find((item) => item.id === event.itemId)
      const before = current?.output ?? ""
      const output = `${before}${event.delta}`
      next = mergeTurns(turn, {
        ...turn,
        items: [
          {
            id: event.itemId,
            kind: "command",
            output: output.slice(-maxStreamCharacters),
            truncated:
              current?.truncated ||
              event.truncated ||
              output.length > maxStreamCharacters,
          },
        ],
      })
      break
    }
    case "fileChangeUpdated":
      if (turn.status !== "inProgress" || completedItems.has(event.itemId))
        return live
      next = mergeTurns(turn, {
        ...turn,
        items: [
          {
            id: event.itemId,
            kind: "fileChange",
            changes: event.changes,
            paths: event.changes.map(
              (change) => change.movePath ?? change.path
            ),
            truncated: event.truncated,
          },
        ],
      })
      break
    case "turnDiffUpdated":
      if (turn.status !== "inProgress") return live
      next = {
        ...turn,
        diff: event.diff,
        truncated: event.truncated,
      }
      break
    case "planUpdated":
      next = turn
      plan = event.plan
      break
    case "tokenUsageUpdated":
      next = turn
      tokenUsage = event.tokenUsage
      break
  }
  const updated = {
    threadId: event.threadId,
    turn: next,
    completedItems,
    ...(plan ? { plan } : {}),
    ...(tokenUsage ? { tokenUsage } : {}),
    ...(existing?.acceptedFirstTurn || acceptedFirstTurn
      ? { acceptedFirstTurn: true }
      : {}),
  }
  const entries = existing
    ? live.map((entry) => (entry === existing ? updated : entry))
    : [...live, updated]
  return entries.filter(
    (entry, index, entries) =>
      entry.turn.status === "inProgress" ||
      index >= entries.length - maxRecentTurns
  )
}

export function applyLocalTurnEvents(
  live: readonly LocalLiveTurn[],
  events: readonly LocalCodexEvent[],
  acceptedFirstTurn = false
): readonly LocalLiveTurn[] {
  return events.reduce(
    (current, event, index) =>
      applyLocalTurnEvent(
        current,
        event,
        acceptedFirstTurn && index === events.length - 1
      ),
    live
  )
}

// Keep memoized transcript rows stable without retaining either immutable source.
const visibleTurnMerges = new WeakMap<
  LocalCodexTurn,
  WeakMap<LocalCodexTurn, LocalCodexTurn>
>()

function mergeVisibleTurn(
  persisted: LocalCodexTurn,
  live: LocalCodexTurn
): LocalCodexTurn {
  let byLive = visibleTurnMerges.get(persisted)
  if (!byLive) {
    byLive = new WeakMap()
    visibleTurnMerges.set(persisted, byLive)
  }
  const cached = byLive.get(live)
  if (cached) return cached

  const merged =
    persisted.status === "inProgress"
      ? mergeTurns(persisted, live)
      : mergeTurns(live, persisted)
  byLive.set(live, merged)
  return merged
}

export function visibleLocalTurns(
  history: readonly LocalCodexTurn[],
  live: readonly LocalLiveTurn[],
  threadId: string
): LocalCodexTurn[] {
  const all = new Map(history.map((turn) => [turn.id, turn]))
  for (const entry of live) {
    if (entry.threadId !== threadId) continue
    const { turn } = entry
    const persisted = all.get(turn.id)
    all.set(turn.id, persisted ? mergeVisibleTurn(persisted, turn) : turn)
  }
  return [...all.values()]
}
