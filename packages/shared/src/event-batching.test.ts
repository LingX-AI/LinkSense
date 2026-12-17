import { describe, expect, it } from "vitest";

import {
  isRunnerTextDeltaEvent,
  runnerCodexEventSchema,
  runnerTextDeltaBatchKey,
} from "./events.js";

const notification = { method: "item/agentMessage/delta", params: { threadId: "thread", turnId: "turn", itemId: "item", delta: "原文" } };

describe("text delta batch eligibility", () => {
  it.each(["item/agentMessage/delta", "item/plan/delta", "item/reasoning/summaryTextDelta", "item/reasoning/textDelta"])("recognizes %s without incorporating or changing its text", method => {
    const input = { ...notification, method, params: { ...notification.params, summaryIndex: 0, contentIndex: 0 } };
    expect(runnerTextDeltaBatchKey(input)).not.toBeNull();
    expect(runnerTextDeltaBatchKey(input)).toBe(runnerTextDeltaBatchKey({ ...input, params: { ...input.params, delta: "下一段" } }));
    expect(input.params.delta).toBe("原文");
  });

  it.each([
    "item/agentMessage/delta",
    "item/plan/delta",
    "item/reasoning/summaryTextDelta",
    "item/reasoning/textDelta",
  ])("narrows an already validated %s without reparsing its text", method => {
    const event = runnerCodexEventSchema.parse({
      ...notification,
      method,
      visibility: "user_visible",
      params: {
        ...notification.params,
        ...(method === "item/reasoning/summaryTextDelta" ? { summaryIndex: 0 } : {}),
        ...(method === "item/reasoning/textDelta" ? { contentIndex: 0 } : {}),
      },
    });
    expect(isRunnerTextDeltaEvent(event)).toBe(true);
    expect(runnerTextDeltaBatchKey(event)).not.toBeNull();
  });

  it("keeps validated lifecycle events as batch boundaries", () => {
    const event = runnerCodexEventSchema.parse({
      method: "turn/completed",
      visibility: "user_visible",
      params: { threadId: "thread", turn: { id: "turn", status: "completed" } },
    });
    expect(isRunnerTextDeltaEvent(event)).toBe(false);
    expect(runnerTextDeltaBatchKey(event)).toBeNull();
  });

  it("separates full reasoning content sections from summaries and from each other", () => {
    const full = { ...notification, method: "item/reasoning/textDelta", params: { ...notification.params, contentIndex: 0 } };
    const key = runnerTextDeltaBatchKey(full);
    expect(key).not.toBeNull();
    expect(runnerTextDeltaBatchKey({ ...full, params: { ...full.params, contentIndex: 1 } })).not.toBe(key);
    expect(runnerTextDeltaBatchKey({ ...full, method: "item/reasoning/summaryTextDelta", params: { ...full.params, summaryIndex: 0 } })).not.toBe(key);
    expect(runnerTextDeltaBatchKey({ ...notification, method: "item/reasoning/textDelta" })).toBeNull();
  });

  it.each(["item/completed", "turn/completed", "error", "item/tool/requestUserInput", "serverRequest/resolved", "thread/started", "item/reasoning/summaryPartAdded", "a/new/future/event"])("treats %s as a boundary by default", method => {
    expect(runnerTextDeltaBatchKey({ ...notification, method })).toBeNull();
  });

  it("separates methods, threads, turns, items and summary sections", () => {
    const key = runnerTextDeltaBatchKey(notification);
    for (const field of ["threadId", "turnId", "itemId"] as const) {
      expect(runnerTextDeltaBatchKey({ ...notification, params: { ...notification.params, [field]: "changed" } })).not.toBe(key);
    }
    const reasoning = { ...notification, method: "item/reasoning/summaryTextDelta", params: { ...notification.params, summaryIndex: 0 } };
    expect(runnerTextDeltaBatchKey(reasoning)).not.toBe(key);
    expect(runnerTextDeltaBatchKey({ ...reasoning, params: { ...reasoning.params, summaryIndex: 1 } })).not.toBe(runnerTextDeltaBatchKey(reasoning));
  });

  it.each([null, {}, { ...notification, preparation: { turnId: "local-turn" } }, { ...notification, params: {} }, { ...notification, params: { ...notification.params, delta: 7 } }, { ...notification, method: "item/reasoning/summaryTextDelta" }])("rejects invalid or preparation input %# from batching", input => {
    expect(runnerTextDeltaBatchKey(input)).toBeNull();
  });
});
