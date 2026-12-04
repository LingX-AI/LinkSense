import type { LocalCodexEvent, LocalCodexTurn } from "./local-codex-bridge"

export type LocalLiveTurn = {
  threadId: string
  turn: LocalCodexTurn
  completedItems: ReadonlySet<string>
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
  }
  const updated = {
    threadId: event.threadId,
    turn: next,
    completedItems,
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
    if (!persisted) all.set(turn.id, turn)
    else if (persisted.status === "inProgress")
      all.set(turn.id, mergeTurns(persisted, turn))
    else all.set(turn.id, mergeTurns(turn, persisted))
  }
  return [...all.values()]
}
