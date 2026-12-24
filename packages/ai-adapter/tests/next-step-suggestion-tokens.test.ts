import { expect, it, vi } from "vitest";

const { generateText } = vi.hoisted(() => ({ generateText: vi.fn() }));

vi.mock("ai", () => ({ generateText }));
vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: () => ({ responses: (model: string) => model }),
}));

import { generateNextStepSuggestion } from "../src/next-step-suggestion.js";

it("gives reasoning models enough output tokens to finish thinking and emit a suggestion", async () => {
  generateText.mockResolvedValueOnce({ text: "Run the focused tests" });
  const suggestion = await generateNextStepSuggestion({
    apiKey: "test-key",
    baseUrl: "http://127.0.0.1:3425/v1",
    messages: [
      { role: "user", text: "Fix the failing test" },
      { role: "assistant", text: "The failing test is fixed." },
    ],
    model: "workbuddy/hy4.1-flash",
    signal: AbortSignal.timeout(5_000),
  });

  expect(suggestion).toBe("Run the focused tests");
  expect(generateText).toHaveBeenCalledOnce();
  const options = generateText.mock.calls[0]?.[0] as { maxOutputTokens?: number };
  expect(options.maxOutputTokens).toBeGreaterThanOrEqual(512);
});