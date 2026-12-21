import { expect, it } from "vitest";
import { readDshContextUsage } from "../src/dsh-session.js";

it("projects only DSH's ACP context occupancy, without session cost or aggregate usage", () => {
  expect(readDshContextUsage({
    sessionUpdate: "usage_update", used: 500, size: 128_000, cost: { amount: 1, currency: "USD" },
  })).toEqual({ type: "context-usage", usedTokens: 500, modelContextWindow: 128_000 });
  expect(readDshContextUsage({ usage: { inputTokens: 500, outputTokens: 100 } })).toBeNull();
  expect(readDshContextUsage({ sessionUpdate: "usage_update", used: 500, size: 0 })).toBeNull();
});
