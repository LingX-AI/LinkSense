import { describe, expect, it } from "vitest";

import {
  chatCompletionStreamToResponses,
  chatCompletionToResponse,
} from "../src/model-gateway/index.js";

async function collect(frames: unknown[], seen: string[] = [], desktopProxy = false) {
  async function* stream() {
    for (const frame of frames) yield { data: JSON.stringify(frame) };
    yield { data: "[DONE]" };
  }
  let terminal: unknown;
  for await (const { event, data } of chatCompletionStreamToResponses(stream(), "model", desktopProxy)) {
    seen.push(event);
    terminal = data.response;
  }
  return terminal;
}

describe("Chat Completions response validation", () => {
  const call = { id: "a", function: { name: "Read", arguments: "{}" } };
  const choice = (delta: Record<string, unknown>) => ({ choices: [{ delta }] });

  it("keeps a refusal separate from provider reasoning in JSON and streamed replies", async () => {
    const message = { reasoning_content: "Checking", refusal: "Cannot answer" };
    const expected = { output_text: message.refusal, output: [
      { type: "reasoning", content: [{ type: "reasoning_text", text: message.reasoning_content }] },
      { type: "message", content: [{ type: "output_text", text: message.refusal }] },
    ] };
    expect(chatCompletionToResponse({ choices: [{ message }] }, "model")).toMatchObject(expected);
    await expect(collect([choice(message), { choices: [{ delta: {}, finish_reason: "stop" }] }])).resolves.toMatchObject(expected);
  });

  it.each([{}, { choices: [] }, { choices: [null] }, { choices: [{}] }])(
    "does not turn a broken JSON response into a completed answer: %j",
    (response) => expect(() => chatCompletionToResponse(response, "model")).toThrow(),
  );

  it.each([
    {},
    { content: null },
    { reasoning_content: "No final answer", content: null },
    { content: { unexpected: true } },
    { tool_calls: [null] },
    { tool_calls: [{}] },
    { tool_calls: [{ ...call, type: "custom" }] },
    { tool_calls: [{ id: "a", function: { arguments: "{}" } }] },
    { tool_calls: [{ function: { name: "Read", arguments: "{}" } }] },
    { tool_calls: [{ id: "a", function: { name: "Read", arguments: "null" } }] },
    { tool_calls: [{ ...call, index: 0 }, { ...call, index: 1 }] },
  ])("never releases malformed output as a completed item: %j", async (message) => {
    expect(() => chatCompletionToResponse({ choices: [{ message }] }, "model")).toThrow();
    const events: string[] = [];
    await expect(collect([choice(message)], events)).rejects.toThrow();
    expect(events).not.toContain("response.output_item.done");
    expect(events).not.toContain("response.completed");
  });

  it("preserves a streamed context limit without forwarding private provider details", async () => {
    const error = { code: "context_length_exceeded", message: "private provider details" };
    const events: string[] = [];
    const response = await collect([{ error }], events);
    expect(events.at(-1)).toBe("response.failed");
    expect(response).toMatchObject({
      status: "failed",
      error: { code: error.code, message: "The request exceeded the model context window." },
    });
    expect(JSON.stringify(response)).not.toContain(error.message);
  });

  it("accepts nested native failures only for the desktop proxy and strips provider details", async () => {
    const error = { code: "insufficient_quota", message: "private account details" };
    const frame = { type: "response.failed", response: { error } };
    await expect(collect([frame])).rejects.toThrow();
    const response = await collect([frame], [], true);
    expect(response).toMatchObject({ status: "failed", error: { code: error.code } });
    expect(JSON.stringify(response)).not.toContain(error.message);
  });

  it("does not count [DONE] alone or a usage-only stream as content", async () => {
    await expect(collect([])).rejects.toThrow();
    await expect(collect([{ choices: [], usage: { prompt_tokens: 20 } }])).rejects.toThrow();
  });

  it("keeps a repeated function name stable and rejects a change in call ID", async () => {
    const first = choice({ tool_calls: [{ id: "a", function: { name: "Read", arguments: "{" } }] });
    const end = (id: string) => choice({ tool_calls: [{ id, function: { name: "Read", arguments: "}" } }] });
    await expect(collect([first, end("a")])).resolves.toMatchObject({
      output: [{ call_id: "a", name: "Read", arguments: "{}" }],
    });
    await expect(collect([first, end("b")])).rejects.toThrow();
  });

  it("retains refusal content and accepts a trailing usage chunk without choices", async () => {
    const message = { content: null, refusal: "Cannot comply." };
    const expected = { output_text: message.refusal };
    expect(chatCompletionToResponse({ choices: [{ message }] }, "model")).toMatchObject(expected);
    const details = { cached_tokens: 2, cache_write_tokens: 1 };
    const usage = { prompt_tokens: 5, prompt_tokens_details: details };
    await expect(collect([choice(message), { choices: [], usage }]))
      .resolves.toMatchObject({ ...expected, usage: { input_tokens: 5, input_tokens_details: details } });
  });
});
