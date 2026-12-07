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

  it("keeps bounded command output, file patches, turn diff, and token usage on the native turn", () => {
    const output = "x".repeat(70 * 1024)
    const events: LocalCodexEvent[] = [
      {
        ...identity,
        kind: "commandOutputDelta",
        itemId: "command",
        delta: output,
      },
      {
        ...identity,
        kind: "fileChangeUpdated",
        itemId: "files",
        changes: [
          {
            path: "before.txt",
            movePath: "after.txt",
            kind: "update",
            diff: "@@ -1 +1 @@\n-old\n+new\n",
          },
        ],
      },
      {
        ...identity,
        kind: "turnDiffUpdated",
        diff: "diff --git a/before.txt b/after.txt",
      },
      {
        ...identity,
        kind: "tokenUsageUpdated",
        tokenUsage: { usedTokens: 800, contextWindow: 1_000 },
      },
    ]
    const [live] = events.reduce<ReturnType<typeof applyLocalTurnEvent>>(
      (current, event) => applyLocalTurnEvent(current, event),
      []
    )
    expect(live?.turn.diff).toContain("diff --git")
    expect(live?.turn.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "command",
          kind: "command",
          output: output.slice(-64 * 1024),
        }),
        expect.objectContaining({
          id: "files",
          paths: ["after.txt"],
          changes: [expect.objectContaining({ kind: "update" })],
        }),
      ])
    )
    expect(live?.tokenUsage).toEqual({
      usedTokens: 800,
      contextWindow: 1_000,
    })
  })

  it("keeps duplicate, reordered, and late lifecycle events terminal and bounded", () => {
    let live: ReturnType<typeof applyLocalTurnEvent> = []
    for (let index = 0; index < 1000; index++) {
      const id = `turn-${index}`
      const current = {
        id,
        status: "inProgress",
        items: [],
      } satisfies LocalCodexTurn
      const final = { ...current, status: "completed" } satisfies LocalCodexTurn
      const identity = { threadId, turnId: id }
      for (const event of [
        { ...identity, kind: "turnStarted", turn: current },
        { ...identity, kind: "turnStarted", turn: current },
        { ...identity, kind: "turnCompleted", turn: final },
        { ...identity, kind: "turnCompleted", turn: final },
        {
          ...identity,
          kind: "assistantDelta",
          itemId: "late",
          delta: "must be ignored",
        },
        { ...identity, kind: "turnStarted", turn: current },
      ] satisfies LocalCodexEvent[])
        live = applyLocalTurnEvent(live, event)
    }
    expect(live).toHaveLength(32)
    expect(live.every((entry) => entry.turn.status === "completed")).toBe(true)
    expect(
      live.some((entry) =>
        entry.turn.items.some((item) => item.text?.includes("must be ignored"))
      )
    ).toBe(false)
  })
})
