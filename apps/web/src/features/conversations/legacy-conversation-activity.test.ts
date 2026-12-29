// @vitest-environment node

import { describe, expect, it } from "vitest"

import { harnessToolActivity, recoveredArtifactCalls } from "@/features/conversations/harness-tool-activity"
import type { ConversationEvent } from "@/api/contracts"
import {
  appendLiveActivity,
  collapseActivityLifecycle,
  mapLegacyConversationActivity,
} from "@/features/conversations/legacy-conversation-activity"

describe("legacy conversation activity mapping", () => {
  it("recovers a failed website only for the same turn, entry and complete website across replay", () => {
    const calls = [
      ["a", true, "failed", "turn"],
      ["b", true, "completed", "turn"],
      ["a", false, "completed", "turn"],
      ["a", true, "completed", "another"],
      ["a", true, "completed", "turn"],
    ] as const
    const events = calls.flatMap(([key, site, outcome, turn], index) =>
      ["started", "completed"].map((stage, offset) => ({
        ...legacyCapabilityUsedEvent({
          item_id: "harness-tool:" + index,
          tool_activity: "artifact",
          ...(offset
            ? { tool_outcome: outcome }
            : {
                artifact_ref: {
                  key: key.repeat(64),
                  ...(site ? { web_bundle: true } : {}),
                },
              }),
        }),
        id: index + "-" + stage,
        turn_id: turn,
        type: "conversation.tool." + stage,
        sequence_no: index * 2 + offset + 1,
      }))
    )
    const live = events.reduce(
      appendLiveActivity,
      [] as ReturnType<typeof mapLegacyConversationActivity>[]
    )
    const history = collapseActivityLifecycle(
      events
        .map((event) => mapLegacyConversationActivity(event, event.id))
        .reverse()
    )
    for (const list of [live, history]) {
      expect([...recoveredArtifactCalls(list)]).toEqual(["4-completed"])
    }
  })

  it("opens the viewed image after live completion and history replay", () => {
    const fileId = "40000000-0000-4000-8000-000000000001"
    const events = ["started", "completed"].map((stage, index) => ({
      ...legacyCapabilityUsedEvent({
        item_id: "harness-tool:picture",
        tool_activity: "read",
        ...(index
          ? { tool_outcome: "completed", image_file_id: fileId }
          : { tool_preview: { type: "imageView", path: "chart.png" } }),
      }),
      id: stage,
      type: "conversation.tool." + stage,
      sequence_no: index + 1,
    }))
    for (const ordered of [events, [...events].reverse()]) {
      const items = ordered.reduce(
        appendLiveActivity,
        [] as ReturnType<typeof mapLegacyConversationActivity>[]
      )
      expect(items).toHaveLength(1)
      expect(harnessToolActivity(items[0], false).item).toMatchObject({
        type: "imageView", path: "chart.png", fileId,
      })
    }
  })

  it("preserves the validated start preview after completion and reverse-order replay", () => {
    const tool_preview = {
      type: "commandExecution",
      command: "pnpm build",
      commandActions: [],
    }
    const events = ["started", "completed"].map((stage, index) => ({
      ...legacyCapabilityUsedEvent({
        item_id: "harness-tool:one",
        tool_activity: "command",
        ...(index ? { tool_outcome: "failed" } : { tool_preview }),
      }),
      id: stage,
      type: "conversation.tool." + stage,
      sequence_no: index + 1,
    }))
    const settled = events.reduce(
      appendLiveActivity,
      [] as ReturnType<typeof mapLegacyConversationActivity>[]
    )
    const reversed = collapseActivityLifecycle(
      events
        .map((event) => mapLegacyConversationActivity(event, event.id))
        .reverse()
    )
    for (const result of [settled, reversed]) {
      expect(result).toMatchObject([
        {
          type: "tool_completed",
          tool_outcome: "failed",
          tool_preview,
          sequence_no: 1,
        },
      ])
    }
  })

  it("keeps calls from long turns and never regresses on overlapping history and live events", () => {
    let live: ReturnType<typeof mapLegacyConversationActivity>[] = []
    for (let index = 0; index < 40; index++) {
      for (const stage of ["started", "completed"]) {
        const completed = stage === "completed"
        live = appendLiveActivity(live, {
          ...legacyCapabilityUsedEvent({
            item_id: "harness-tool:" + index,
            tool_activity: "search",
            ...(completed ? { tool_outcome: "failed" } : {}),
          }),
          id: stage + index,
          type: "conversation.tool." + stage,
          sequence_no: index * 2 + (completed ? 2 : 1),
        })
      }
    }
    const first = live[0]!
    const merged = collapseActivityLifecycle([
      ...live,
      {
        ...first,
        id: "replay",
        type: "tool_started",
        status: "running",
        tool_outcome: undefined,
      },
      { ...first, id: "new-turn", turn_id: "other" },
    ])
    expect(merged).toHaveLength(41)
    expect(merged[0]).toMatchObject({
      tool_outcome: "failed",
      tool_activity: "search",
      sequence_no: 1,
      type: "tool_completed",
    })
    expect(merged.at(-1)?.turn_id).toBe("other")
  })

  it("falls back to payload.name for a legacy capability name", () => {
    const activity = mapLegacyConversationActivity(
      legacyCapabilityUsedEvent({
        capability_type: "skill",
        name: "Presentations",
      }),
      "fallback-id"
    )

    expect(activity.capability_name).toBe("Presentations")
    expect(activity.type).toBe("skill_use")
  })

  it("marks a legacy capability used event as completed", () => {
    const activity = mapLegacyConversationActivity(
      legacyCapabilityUsedEvent({
        capability_type: "plugin",
        name: "GitHub",
      }),
      "fallback-id"
    )

    expect(activity.status).toBe("completed")
  })
})

function legacyCapabilityUsedEvent(
  payload: Record<string, unknown>
): ConversationEvent {
  return {
    id: "conversation-1:7",
    type: "conversation.capability.used",
    turn_id: "40000000-0000-4000-8000-000000000001",
    sequence_no: 7,
    created_at: "2026-07-19T08:00:00.000Z",
    payload,
  }
}
