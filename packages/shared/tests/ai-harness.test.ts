import { describe, expect, it } from "vitest";

import { aiHarnessCapabilities, completedHarnessGoal, PUBLIC_KNOWLEDGE_AI_HARNESS } from "../src/ai-harness.js";
import { runnerHarnessRecoveryRuntimeSchema, runnerStartResultSchema } from "../src/runner.js";

it("accepts old Harness receipts and validates the available catalog without exposing server definitions", () => {
  const receipt = { harness: "pi", codexThreadId: null, codexTurnId: null };
  const available = {
    ...receipt,
    availableCapabilityIds: ["builtin:capability:linksense-docs"],
    availableMcpServerIds: ["10000000-0000-4000-8000-000000000001"],
  };
  expect(runnerStartResultSchema.parse(receipt)).toEqual(receipt);
  expect(runnerStartResultSchema.parse(available)).toEqual(available);
  expect(runnerStartResultSchema.safeParse({ ...available, availableCapabilityIds: ["unknown"] }).success).toBe(false);
  expect(runnerStartResultSchema.safeParse({ ...available, environment: {} }).success).toBe(false);
});

it("requires a complete scoped runtime when recovering with credentials", () => {
  const base = {
    model: "test-model", reasoningEffort: "medium", appServerProcessLimit: 1,
    modelProvider: {
      revision: 1, baseUrl: "https://models.example.test/v1",
      protocolMode: "native_responses", apiKey: "fixture",
    },
  };
  const source = "LINKSENSE_CREDENTIAL_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const runtime = {
    ...base, capabilityGeneration: "a".repeat(64), mcpGeneration: "b".repeat(64),
    capabilities: [{
      id: "10000000-0000-4000-8000-000000000001", name: "reports", type: "plugin",
      revision: "2026-07-01T00:00:00.000Z", credentialEnvironment: { API_KEY: source },
    }],
    mcpServers: [], environment: { [source]: "fixture" },
  };
  expect(runnerHarnessRecoveryRuntimeSchema.parse(base)).toEqual(base);
  expect(runnerHarnessRecoveryRuntimeSchema.parse(runtime)).toEqual(runtime);
  expect(runnerHarnessRecoveryRuntimeSchema.safeParse({ ...base, environment: runtime.environment }).success).toBe(false);
  expect(runnerHarnessRecoveryRuntimeSchema.safeParse({ ...runtime, environment: { PATH: "unexpected" } }).success).toBe(false);
});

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
