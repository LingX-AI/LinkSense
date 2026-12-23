import { describe, expect, it } from "vitest";

import { aiHarnessCapabilities, completedHarnessGoal, PUBLIC_KNOWLEDGE_AI_HARNESS } from "../src/ai-harness.js";

it("pins public Q&A to the restricted Agent that owns existing Codex V2 checkpoints", () => {
  expect(PUBLIC_KNOWLEDGE_AI_HARNESS).toBe("codex");
  expect(aiHarnessCapabilities(PUBLIC_KNOWLEDGE_AI_HARNESS).tasks.publicKnowledge).toBe(true);
});

describe("alternative harness Goal receipts", () => {
  it.each(["continue", "complete", "blocked"])("accepts a single final %s marker", (outcome) => {
    expect(completedHarnessGoal(`Done.\r\n<goal_outcome>${outcome}</goal_outcome>\n`))
      .toEqual({ text: "Done.", outcome });
  });

  it.each([
    "Done.",
    "Done. <goal_outcome>complete</goal_outcome>",
    "Done.\n<goal_outcome>CONTINUE</goal_outcome>",
    "Done.\n<goal_outcome>unknown</goal_outcome>",
    "Done.\n<goal_outcome>complete</goal_outcome>\nextra",
    "Done.\n<goal_outcome>blocked</goal_outcome>\n<goal_outcome>continue</goal_outcome>",
    "Done.\n<linksense_goal_round>metadata</linksense_goal_round>\n<goal_outcome>continue</goal_outcome>",
  ])("does not advance a goal on ambiguous output %s", (raw) => {
    expect(completedHarnessGoal(raw)).toEqual({ text: "Done.", outcome: "blocked" });
  });

  it.each(["", "  ", "<goal_outcome>continue</goal_outcome>"])("requires a human-readable result", (raw) => {
    expect(() => completedHarnessGoal(raw)).toThrow(/Missing goal response/u);
  });
});
