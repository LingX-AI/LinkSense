import { describe, expect, it } from "vitest"

import type { LocalCodexEvent, LocalCodexTurn } from "./local-codex-bridge"
import { applyLocalTurnEvent, visibleLocalTurns } from "./local-live-turns"

const threadId = "fixture-thread"
const turn = {
  id: "fixture-turn",
  status: "inProgress",
  items: [],
} satisfies LocalCodexTurn
const identity = { threadId, turnId: turn.id }
const delta = {
  ...identity,
  kind: "assistantDelta",
  itemId: "fixture-item",
  delta: "Draft",
} satisfies LocalCodexEvent

describe("local turn events", () => {
  it("keeps the native terminal turn when its start RPC arrives after streaming and completion", () => {
    const final = {
      ...turn,
      status: "completed",
      items: [{ id: delta.itemId, kind: "assistant", text: "Final text" }],
    } satisfies LocalCodexTurn
    const events: LocalCodexEvent[] = [
      delta,
      { ...identity, kind: "turnCompleted", turn: final },
      { ...identity, kind: "turnStarted", turn },
      { ...delta, delta: " Late text" },
    ]
    const live = events.reduce<ReturnType<typeof applyLocalTurnEvent>>(
      (current, event) => applyLocalTurnEvent(current, event),
      []
    )
    expect(visibleLocalTurns([turn], live, threadId)).toEqual([final])
    expect(visibleLocalTurns([], live, "another-thread")).toEqual([])
  })

  it("keeps a native terminal status when the accepted first turn arrives after completion", () => {
    const final = { ...turn, status: "completed" } satisfies LocalCodexTurn
    const live = applyLocalTurnEvent(
      applyLocalTurnEvent([], {
        ...identity,
        kind: "turnCompleted",
        turn: final,
      }),
      { ...identity, kind: "turnStarted", turn },
      true
    )
    expect(live).toMatchObject([
      {
        threadId,
        turn: { id: turn.id, status: "completed" },
        acceptedFirstTurn: true,
      },
    ])
    expect(
      live.some(
        (entry) => entry.acceptedFirstTurn && entry.turn.status === "inProgress"
      )
    ).toBe(false)
  })

  it("uses final persisted items when a current turn outlives its first transcript read", () => {
    const live = applyLocalTurnEvent([], delta)
    const final = {
      ...turn,
      status: "interrupted",
      items: [{ id: delta.itemId, kind: "assistant", text: "Persisted text" }],
    } satisfies LocalCodexTurn
    expect(visibleLocalTurns([final], live, threadId)).toEqual([final])
  })
})
