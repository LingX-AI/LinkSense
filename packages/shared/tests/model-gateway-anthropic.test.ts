import { describe, expect, it } from "vitest";

import {
  ModelProtocolError,
  anthropicMessagesRequestToResponses,
  anthropicMessagesResponseToResponses,
  anthropicMessagesStreamToResponses,
  chatCompletionStreamToResponses,
  responsesRequestToAnthropicMessages,
  responsesResponseToAnthropicMessages,
  responsesStreamToAnthropicMessages,
  type ResponsesStreamEvent,
} from "../src/model-gateway/index.js";
import { isContextLengthExceededError } from "../src/index.js";

async function collect<T>(
  events: AsyncIterable<T>,
): Promise<T[]> {
  const result: T[] = [];
  for await (const event of events) result.push(event);
  return result;
}

async function* stream<T>(items: T[]): AsyncIterable<T> {
  for (const item of items) yield item;
}

describe("Responses to Anthropic request conversion", () => {
  it("maps system text, images, tool calls, tool results and generation options", () => {
    const converted = responsesRequestToAnthropicMessages(
      {
        model: "fixture-model",
        instructions: "Follow the task.",
        input: [
          {
            role: "user",
            content: [
              { type: "input_text", text: "Read the image." },
              {
                type: "input_image",
                image_url: "data:image/png;base64,AAAA",
              },
            ],
          },
          {
            type: "function_call",
            call_id: "call_1",
            name: "Read",
            arguments: '{"path":"guide.txt"}',
          },
          {
            type: "function_call_output",
            call_id: "call_1",
            output: [
              { type: "input_text", text: "File contents" },
              {
                type: "input_image",
                image_url: "https://files.example.test/result.png",
              },
            ],
          },
        ],
        tools: [
          {
            type: "function",
            name: "Read",
            description: "Read a file",
            parameters: {
              type: "object",
              properties: { path: { type: "string" } },
            },
            strict: false,
          },
        ],
        tool_choice: "auto",
        parallel_tool_calls: false,
        max_output_tokens: 2048,
        reasoning: { effort: "minimal" },
        text: {
          format: {
            type: "json_schema",
            name: "result",
            schema: { type: "object", properties: {} },
          },
        },
        stream: true,
      },
      { defaultMaxTokens: 8192 },
    );

    expect(converted).toEqual({
      model: "fixture-model",
      system: [{ type: "text", text: "Follow the task." }],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Read the image." },
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: "AAAA" },
            },
          ],
        },
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "call_1",
              name: "Read",
              input: { path: "guide.txt" },
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "call_1",
              content: [
                { type: "text", text: "File contents" },
                {
                  type: "image",
                  source: {
                    type: "url",
                    url: "https://files.example.test/result.png",
                  },
                },
              ],
            },
          ],
        },
      ],
      tools: [
        {
          name: "Read",
          description: "Read a file",
          input_schema: {
            type: "object",
            properties: { path: { type: "string" } },
          },
          strict: false,
        },
      ],
      tool_choice: { type: "auto", disable_parallel_tool_use: true },
      max_tokens: 2048,
      stream: true,
      output_config: {
        effort: "low",
        format: {
          type: "json_schema",
          schema: { type: "object", properties: {} },
        },
      },
    });
  });

  it("keeps parallel results together across assistant notes after compaction", () => {
    const call = (id: string) => ({
      type: "function_call", call_id: id, name: "Read", arguments: "{}",
    });
    const result = (id: string) => ({
      type: "function_call_output", call_id: id, output: id,
    });
    const converted = responsesRequestToAnthropicMessages({
      model: "fixture-model",
      input: [
        { role: "user", content: "read" },
        { ...result("orphan"), output: [{ type: "input_image", image_url: "https://example.test/old.png" }] },
        call("a"), call("b"), call("lost"),
        result("b"), { role: "assistant", content: "checking" },
        { type: "reasoning" }, result("b"), result("a"),
        { role: "user", content: "next" }, result("lost"),
      ],
    });
    expect(converted.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "read" }] },
      { role: "assistant", content: [
        { type: "tool_use", id: "a", name: "Read", input: {} },
        { type: "tool_use", id: "b", name: "Read", input: {} },
      ] },
      { role: "user", content: [
        { type: "tool_result", tool_use_id: "b", content: "b" },
        { type: "tool_result", tool_use_id: "a", content: "a" },
      ] },
      { role: "assistant", content: [{ type: "text", text: "checking" }] },
      { role: "user", content: [{ type: "text", text: "next" }] },
    ]);
  });

  it("starts a separate tool batch even when the new call carries an assistant role", () => {
    const input = ["a", "b"].flatMap((id) => [
      { type: "function_call", role: "assistant", call_id: id, name: "Read", arguments: "{}" },
      { type: "function_call_output", call_id: id, output: id },
    ]);
    const converted = responsesRequestToAnthropicMessages({ model: "fixture-model", input });
    expect(converted.messages).toMatchObject([
      { role: "assistant", content: [{ id: "a" }] },
      { role: "user", content: [{ tool_use_id: "a" }] },
      { role: "assistant", content: [{ id: "b" }] },
      { role: "user", content: [{ tool_use_id: "b" }] },
    ]);
  });

  it("still rejects malformed calls even when their results are missing", () => {
    expect(() => responsesRequestToAnthropicMessages({
      model: "fixture-model",
      input: [
        { role: "user", content: "read" },
        { type: "function_call", call_id: "a", name: "Read", arguments: "{" },
      ],
    })).toThrowError(expect.objectContaining({ code: "invalid_request" }));
  });

  it("rejects provider-specific tools instead of silently dropping them", () => {
    expect(() =>
      responsesRequestToAnthropicMessages({
        model: "fixture-model",
        input: "hello",
        tools: [{ type: "web_search" }],
      }),
    ).toThrowError(
      expect.objectContaining<Partial<ModelProtocolError>>({
        code: "unsupported_tool",
      }),
    );
  });
});

describe("Anthropic to Responses request conversion", () => {
  it("preserves explicit continuations, additional instructions, and replies without a paired tool result", () => {
    const text = { type: "text", text: "Continue from where you left off." };
    const result = { type: "tool_result", tool_use_id: "call_read", content: "fixture output" };
    const convert = (turns: Record<string, unknown>[]) => anthropicMessagesRequestToResponses({
      model: "fixture-model",
      messages: [{ role: "user", content: "Read the fixture" }, ...turns],
    }, { omitRedundantToolContinuation: true }).input;
    const assistant = {
      role: "assistant", content: [{ type: "tool_use", id: "call_read", name: "Read", input: {} }],
    };
    const outputs = { role: "user", content: [result] };
    const userText = { role: "user", content: [{ type: "input_text", text: text.text }] };
    expect(convert([assistant, outputs, { role: "user", content: [text] }])).toHaveProperty("[3]", userText);
    expect(convert([{ role: "user", content: [result, text] }])).toHaveProperty("[1]", userText);
    expect(convert([assistant, {
      role: "user", content: [result, text, { type: "text", text: "Include accessibility checks." }],
    }])).toHaveProperty("[3]", {
      role: "user", content: [...userText.content, { type: "input_text", text: "Include accessibility checks." }],
    });
  });

  it("does not reintroduce a redundant continuation during a later tool round", () => {
    const call = (id: string) => ({ type: "tool_use", id, name: "Read", input: {} });
    const result = (id: string) => ({ type: "tool_result", tool_use_id: id, content: id });
    const converted = anthropicMessagesRequestToResponses({
      model: "fixture-model",
      messages: [
        { role: "user", content: "Read both fixtures" },
        { role: "assistant", content: [call("first")] },
        { role: "user", content: [result("first"), { type: "text", text: "Continue from where you left off." }] },
        { role: "assistant", content: [call("second")] },
        { role: "user", content: [result("second")] },
      ],
    }, { omitRedundantToolContinuation: true });
    expect(converted.input).toMatchObject([
      { role: "user", content: "Read both fixtures" },
      { type: "function_call", call_id: "first" },
      { type: "function_call_output", call_id: "first", output: "first" },
      { type: "function_call", call_id: "second" },
      { type: "function_call_output", call_id: "second", output: "second" },
    ]);
  });

  it("keeps each tool group together when assistant thinking separates calls", () => {
    const thinkingSignature = "fixture-route";
    const thinking = (text: string) => ({ type: "thinking", thinking: text, signature: thinkingSignature });
    const call = (id: string) => ({ type: "tool_use", id, name: "Read", input: {} });
    const result = (id: string) => ({ type: "tool_result", tool_use_id: id, content: id });
    const converted = anthropicMessagesRequestToResponses({
      model: "fixture-model",
      messages: [
        { role: "user", content: "read" },
        { role: "assistant", content: [thinking("first"), call("a"), call("b"), thinking("then"), call("c")] },
        { role: "user", content: [result("c"), result("b"), result("a")] },
        { role: "assistant", content: [call("d")] },
        { role: "user", content: [result("d"), { type: "text", text: "continue" }] },
      ],
    }, { thinkingSignature });
    const responseCall = (id: string) => ({ type: "function_call", call_id: id, name: "Read", arguments: "{}" });
    const responseResult = (id: string) => ({ type: "function_call_output", call_id: id, output: id });
    const reasoning = (text: string) => ({ type: "reasoning", summary: [], content: [{ type: "reasoning_text", text }] });
    expect(converted.input).toEqual([
      { role: "user", content: "read" },
      reasoning("first"),
      responseCall("a"), responseCall("b"), responseResult("a"), responseResult("b"),
      reasoning("then"),
      responseCall("c"), responseResult("c"),
      responseCall("d"), responseResult("d"),
      { role: "user", content: [{ type: "input_text", text: "continue" }] },
    ]);
  });

  it("keeps the original order for tool history without replayed thinking", () => {
    const call = (id: string) => ({ type: "tool_use", id, name: "Read", input: {} });
    const result = (id: string) => ({ type: "tool_result", tool_use_id: id, content: id });
    const converted = anthropicMessagesRequestToResponses({
      model: "fixture-model",
      messages: [
        { role: "user", content: "read" },
        { role: "assistant", content: [call("a"), { type: "text", text: "checking" }, call("b")] },
        { role: "user", content: [result("a"), result("b")] },
      ],
    }, { thinkingSignature: "fixture-route" });
    expect(converted.input).toMatchObject([
      { role: "user" },
      { type: "function_call", call_id: "a" },
      { role: "assistant", content: [{ type: "output_text", text: "checking" }] },
      { type: "function_call", call_id: "b" },
      { type: "function_call_output", call_id: "a" },
      { type: "function_call_output", call_id: "b" },
    ]);
  });

  it("drops unpaired Claude history without crossing user or tool batch boundaries", () => {
    const call = (id: string) => ({ type: "tool_use", id, name: "Read", input: {} });
    const result = (id: string) => ({ type: "tool_result", tool_use_id: id, content: id });
    const converted = anthropicMessagesRequestToResponses({
      model: "fixture-model",
      messages: [
        { role: "user", content: [result("old"), { type: "text", text: "start" }] },
        { role: "assistant", content: [call("a"), call("b")] },
        { role: "user", content: [result("a"), result("a")] },
        { role: "assistant", content: [call("c")] },
        { role: "user", content: [result("b"), result("c")] },
        { role: "assistant", content: [call("d")] },
        { role: "user", content: "next" },
        { role: "user", content: [result("d")] },
      ],
    });
    expect(converted.input).toEqual([
      { role: "user", content: [{ type: "input_text", text: "start" }] },
      { type: "function_call", call_id: "a", name: "Read", arguments: "{}" },
      { type: "function_call_output", call_id: "a", output: "a" },
      { type: "function_call", call_id: "c", name: "Read", arguments: "{}" },
      { type: "function_call_output", call_id: "c", output: "c" },
      { role: "user", content: "next" },
    ]);
  });

  it("keeps Claude history client-managed and preserves opt-in tool strictness", () => {
    const input_schema = { type: "object", properties: { optional: { type: "string" } } };
    const result = anthropicMessagesRequestToResponses({
      model: "fixture-model",
      messages: [{ role: "user", content: "hello" }],
      tools: [{ name: "Read", input_schema }, { name: "Check", input_schema, strict: true }],
    });
    expect(result).toMatchObject({
      store: false,
      tools: [{ name: "Read", strict: false }, { name: "Check", strict: true }],
    });
  });

  it("maps Claude Code system, message, image, tool and effort fields", () => {
    const converted = anthropicMessagesRequestToResponses({
      model: "fixture-model",
      system: [
        { type: "text", text: "Follow the task." },
        { type: "text", text: "Be concise." },
      ],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Read the image." },
            {
              type: "image",
              source: {
                type: "base64",
                media_type: "image/png",
                data: "AAAA",
              },
            },
          ],
        },
        {
          role: "system",
          content: [{ type: "text", text: "Available agents" }],
        },
        {
          role: "assistant",
          content: [
            { type: "text", text: "Checking." },
            {
              type: "tool_use",
              id: "call_1",
              name: "Read",
              input: { path: "guide.txt" },
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "call_1",
              content: [
                { type: "text", text: "File contents" },
                {
                  type: "image",
                  source: {
                    type: "url",
                    url: "https://files.example.test/result.png",
                  },
                },
              ],
            },
          ],
        },
      ],
      tools: [
        {
          name: "Read",
          description: "Read a file",
          input_schema: {
            type: "object",
            properties: { path: { type: "string" } },
          },
          strict: false,
        },
      ],
      tool_choice: { type: "auto", disable_parallel_tool_use: true },
      max_tokens: 2048,
      output_config: { effort: "high" },
      thinking: { type: "adaptive", display: "omitted" },
      stream: true,
    });

    expect(converted).toEqual({
      model: "fixture-model",
      instructions: "Follow the task.\n\nBe concise.",
      store: false,
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: "Read the image." },
            {
              type: "input_image",
              image_url: "data:image/png;base64,AAAA",
            },
          ],
        },
        { role: "system", content: "Available agents" },
        {
          role: "assistant",
          content: [{ type: "output_text", text: "Checking." }],
        },
        {
          type: "function_call",
          call_id: "call_1",
          name: "Read",
          arguments: '{"path":"guide.txt"}',
        },
        {
          type: "function_call_output",
          call_id: "call_1",
          output: [
            { type: "input_text", text: "File contents" },
            {
              type: "input_image",
              image_url: "https://files.example.test/result.png",
            },
          ],
        },
      ],
      tools: [
        {
          type: "function",
          name: "Read",
          description: "Read a file",
          parameters: {
            type: "object",
            properties: { path: { type: "string" } },
          },
          strict: false,
        },
      ],
      tool_choice: "auto",
      parallel_tool_calls: false,
      max_output_tokens: 2048,
      reasoning: { effort: "high" },
      stream: true,
    });
  });

  it("rejects server tools and preserves tool-result errors as structured content", () => {
    expect(() =>
      anthropicMessagesRequestToResponses({
        model: "fixture-model",
        messages: [{ role: "user", content: "hello" }],
        tools: [{ type: "web_search_20250305", name: "web_search" }],
      }),
    ).toThrowError(
      expect.objectContaining<Partial<ModelProtocolError>>({
        code: "unsupported_tool",
      }),
    );

    const converted = anthropicMessagesRequestToResponses({
      model: "fixture-model",
      messages: [
        {
          role: "assistant",
          content: [
            { type: "tool_use", id: "call_1", name: "Read", input: {} },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "call_1",
              is_error: true,
              content: "permission denied",
            },
          ],
        },
      ],
    });
    expect(converted.input).toContainEqual({
      type: "function_call_output",
      call_id: "call_1",
      output: '{"is_error":true,"content":"permission denied"}',
    });
  });
});

describe("Anthropic and Responses response conversion", () => {
  it("recognizes Anthropic prompt-length errors as context overflow", () => {
    expect(
      isContextLengthExceededError(
        {
          type: "error",
          error: {
            type: "invalid_request_error",
            message: "prompt is too long: 210000 tokens > 200000 maximum",
          },
        },
        400,
      ),
    ).toBe(true);
  });

  it("maps a Responses tool call into an Anthropic message", () => {
    const message = responsesResponseToAnthropicMessages(
      {
        id: "resp_1",
        model: "fixture-model",
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: "Checking." }],
          },
          {
            type: "function_call",
            call_id: "call_1",
            name: "Read",
            arguments: '{"path":"guide.txt"}',
          },
        ],
        usage: {
          input_tokens: 30,
          output_tokens: 7,
          input_tokens_details: { cached_tokens: 5, cache_write_tokens: 3 },
        },
      },
      "fixture-model",
    );
    expect(message).toMatchObject({
      type: "message",
      role: "assistant",
      model: "fixture-model",
      content: [
        { type: "text", text: "Checking." },
        {
          type: "tool_use",
          id: "call_1",
          name: "Read",
          input: { path: "guide.txt" },
        },
      ],
      stop_reason: "tool_use",
      usage: {
        input_tokens: 22,
        output_tokens: 7,
        cache_read_input_tokens: 5,
        cache_creation_input_tokens: 3,
      },
    });
  });

  it("maps an Anthropic tool call into Responses", () => {
    const response = anthropicMessagesResponseToResponses(
      {
        id: "msg_1",
        model: "fixture-model",
        content: [
          { type: "text", text: "Checking." },
          {
            type: "tool_use",
            id: "call_1",
            name: "Read",
            input: { path: "guide.txt" },
          },
        ],
        stop_reason: "tool_use",
        usage: {
          input_tokens: 30,
          output_tokens: 7,
          cache_read_input_tokens: 5,
          cache_creation_input_tokens: 3,
        },
      },
      "fixture-model",
    );
    expect(response).toMatchObject({
      object: "response",
      status: "completed",
      model: "fixture-model",
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: "Checking." }],
        },
        {
          type: "function_call",
          call_id: "call_1",
          name: "Read",
          arguments: '{"path":"guide.txt"}',
        },
      ],
      output_text: "Checking.",
      usage: {
        input_tokens: 38,
        output_tokens: 7,
        total_tokens: 45,
        input_tokens_details: { cached_tokens: 5, cache_write_tokens: 3 },
      },
    });
  });

  it("withholds tool calls from truncated non-streaming responses", () => {
    const anthropic = responsesResponseToAnthropicMessages(
      {
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [{
          type: "function_call",
          call_id: "call_1",
          name: "Read",
          arguments: '{"path":',
        }],
      },
      "fixture-model",
    );
    expect(anthropic).toMatchObject({
      content: [{ type: "text", text: "" }],
      stop_reason: "max_tokens",
    });

    const responses = anthropicMessagesResponseToResponses(
      {
        stop_reason: "max_tokens",
        content: [
          { type: "text", text: "Partial" },
          { type: "tool_use", id: "call_1", name: "Read", input: { path: "guide" } },
        ],
      },
      "fixture-model",
    );
    expect(responses).toMatchObject({
      status: "incomplete",
      output: [{
        type: "message",
        content: [{ type: "output_text", text: "Partial" }],
      }],
    });
  });
});

describe("Anthropic and Responses streaming conversion", () => {
  const tool = {
    type: "function_call", call_id: "call_1", name: "Read", arguments: "{}",
  };
  const toolBlock = { type: "tool_use", id: "call_1", name: "Read", input: {} };
  const asSse = (data: unknown) => ({ data: JSON.stringify(data) });
  const asResponseEvent = (data: { type: string; [key: string]: unknown }) =>
    ({ event: data.type, data });

  it.each(["max_tokens", "model_context_window_exceeded", "refusal"])(
    "does not complete Anthropic tools when a closed block ends in %s",
    async (stop_reason) => {
      const output = await collect(anthropicMessagesStreamToResponses(stream([
        { type: "message_start", message: { id: "msg_1" } },
        { type: "content_block_start", index: 0, content_block: toolBlock },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason } },
        { type: "message_stop" },
      ].map(asSse)), "model"));
      expect(output.map(({ event }) => event)).not.toContain("response.output_item.done");
      expect(output.at(-1)?.event).toBe("response.failed");
      const result = anthropicMessagesResponseToResponses({ stop_reason, content: [toolBlock] }, "model");
      expect(result.output).not.toContainEqual(expect.objectContaining({ type: "function_call" }));
    },
  );

  it("does not release a closed tool when the Anthropic stream disconnects before message_stop", async () => {
    const seen: string[] = [];
    const read = async () => {
      for await (const { event } of anthropicMessagesStreamToResponses(stream([
        { type: "message_start", message: { id: "msg_1" } },
        { type: "content_block_start", index: 0, content_block: toolBlock },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "tool_use" } },
      ].map(asSse)), "model")) seen.push(event);
    };
    await expect(read()).rejects.toMatchObject({ code: "invalid_response" });
    expect(seen).not.toContain("response.output_item.done");
  });

  it.each([true, false])("withholds incomplete Responses tools with preceding item.done=%s", async (done) => {
    const output = await collect(responsesStreamToAnthropicMessages(stream([
      ...(done ? [{ type: "response.output_item.done", output_index: 0, item: tool }] : []),
      { type: "response.incomplete", response: { output: [tool] } },
    ].map(asResponseEvent)), "model"));
    expect(output.map(({ event }) => event)).not.toContain("content_block_stop");
    expect(output.at(-1)?.event).toBe("error");
  });

  it("withholds an entire parallel tool batch if any item is incomplete", async () => {
    const response = { status: "completed", output: [
      tool, { ...tool, call_id: "call_2", status: "incomplete" },
    ] };
    const message = responsesResponseToAnthropicMessages(response, "model");
    expect(message.content).not.toContainEqual(expect.objectContaining({ type: "tool_use" }));
    expect(message.stop_reason).toBe("max_tokens");
    const upstream = [{ type: "response.completed", response }].map(asResponseEvent);
    const output = await collect(responsesStreamToAnthropicMessages(stream(upstream), "model"));
    expect(output.map(({ event }) => event)).toEqual(["message_start", "error"]);
  });

  it("rejects malformed Anthropic tool input instead of substituting an empty object", async () => {
    const upstream = [
      { type: "message_start", message: { id: "msg_1" } },
      { type: "content_block_start", index: 0, content_block: { ...toolBlock, input: [] } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "tool_use" } },
      { type: "message_stop" },
    ].map(asSse);
    await expect(collect(anthropicMessagesStreamToResponses(stream(upstream), "model")))
      .rejects.toMatchObject({ code: "invalid_response" });
  });

  it("keeps interleaved Chat tools in separate sequential Claude blocks with stable IDs", async () => {
    const upstream = chatCompletionStreamToResponses(stream([
      { choices: [{ delta: { content: "Checking." } }] },
      { choices: [{ delta: { tool_calls: [
        { index: 0, id: "a", function: { name: "A", arguments: '{"n":' } },
        { index: 1, id: "b", function: { name: "B", arguments: '{"n":' } },
      ] } }] },
      { choices: [{ delta: { tool_calls: [
        { index: 1, function: { arguments: "2}" } },
        { index: 0, function: { arguments: "1}" } },
      ] }, finish_reason: "tool_calls" }] },
    ].map(asSse)), "model");
    const output = await collect(responsesStreamToAnthropicMessages(upstream, "model"));
    const boundaries = output.filter(({event}) => event === "content_block_start" || event === "content_block_stop");
    expect(boundaries.map(({data}) => data.index)).toEqual([0, 0, 1, 1, 2, 2]);
    expect(boundaries[2]?.data).toMatchObject({ content_block: { type: "tool_use", id: "a", name: "A" } });
    expect(boundaries[4]?.data).toMatchObject({ content_block: { type: "tool_use", id: "b", name: "B" } });
    for (const index of [1, 2]) {
      const args = output.filter(({ data }) => data.index === index && data.type === "content_block_delta")
        .map(({ data: { delta } }) => {
          if (!delta || typeof delta !== "object" || !("partial_json" in delta)) throw new Error("Missing tool delta");
          return delta.partial_json;
        }).join("");
      expect(JSON.parse(args)).toEqual({ n: index });
    }
  });

  it("does not merge different tool IDs at the same output index", async () => {
    const upstream = [
      { type: "response.output_item.added", output_index: 0, item: tool },
      { type: "response.output_item.done", output_index: 0, item: { ...tool, call_id: "other" } },
      { type: "response.completed", response: { output: [] } },
    ].map(asResponseEvent);
    await expect(collect(responsesStreamToAnthropicMessages(stream(upstream), "model")))
      .rejects.toMatchObject({ code: "invalid_response" });
  });

  it("rejects duplicate Anthropic tool IDs before releasing any calls", async () => {
    const upstream = [
      { type: "message_start", message: { id: "msg_1" } },
      { type: "content_block_start", index: 0, content_block: toolBlock },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: toolBlock },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "tool_use" } },
      { type: "message_stop" },
    ].map(asSse);
    await expect(collect(anthropicMessagesStreamToResponses(stream(upstream), "model")))
      .rejects.toMatchObject({ code: "invalid_response" });
    expect(() => anthropicMessagesResponseToResponses({
      stop_reason: "tool_use", content: [toolBlock, toolBlock],
    }, "model")).toThrowError(expect.objectContaining({ code: "invalid_response" }));
  });

  it.each([
    { status: "cancelled", output: [tool] },
    { status: "completed", output: [tool, tool] },
    { status: "completed", output: [{ ...tool, status: "in_progress" }] },
    { status: "completed", output: [tool], error: { code: "upstream_error" } },
  ])("rejects contradictory or duplicated terminal tool calls in JSON and SSE: %j", async (response) => {
    expect(() => responsesResponseToAnthropicMessages(response, "model"))
      .toThrowError(expect.objectContaining({ code: "invalid_response" }));
    const upstream = [{ type: "response.completed", response }].map(asResponseEvent);
    await expect(collect(responsesStreamToAnthropicMessages(stream(upstream), "model")))
      .rejects.toMatchObject({ code: "invalid_response" });
  });

  it.each([null, undefined, " ", "{", "[]"])("rejects invalid Responses arguments %j without fabricating a call", async (args) => {
    const response = { status: "completed", output: [{ ...tool, arguments: args }] };
    expect(() => responsesResponseToAnthropicMessages(response, "model"))
      .toThrowError(expect.objectContaining({ code: "invalid_response" }));
    const upstream = [{ type: "response.completed", response }].map(asResponseEvent);
    await expect(collect(responsesStreamToAnthropicMessages(stream(upstream), "model")))
      .rejects.toMatchObject({ code: "invalid_response" });
  });

  it("merges per-content done events without repeating text", async () => {
    const output = await collect(responsesStreamToAnthropicMessages(stream([
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "a" },
      { type: "response.output_text.done", output_index: 0, content_index: 0, text: "a" },
      { type: "response.output_text.delta", output_index: 0, content_index: 1, delta: "b" },
      { type: "response.output_text.done", output_index: 0, content_index: 1, text: "b" },
      { type: "response.completed", response: { output: [{ type: "message", content: [
        { type: "output_text", text: "a" }, { type: "output_text", text: "b" },
      ] }] } },
    ].map(asResponseEvent)), "model"));
    expect(output.filter(({event}) => event === "content_block_delta").map(({data}) => data.delta))
      .toEqual([{ type: "text_delta", text: "a" }, { type: "text_delta", text: "b" }]);
  });

  it("keeps tool call IDs stable while converting Anthropic SSE to Responses", async () => {
    const events = await collect(
      anthropicMessagesStreamToResponses(
        stream([
          {
            data: JSON.stringify({
              type: "message_start",
              message: {
                id: "msg_1",
                model: "fixture-model",
                usage: { input_tokens: 20, output_tokens: 0 },
              },
            }),
          },
          {
            data: JSON.stringify({
              type: "content_block_start",
              index: 0,
              content_block: {
                type: "tool_use",
                id: "toolu_1",
                name: "Read",
                input: {},
              },
            }),
          },
          {
            data: JSON.stringify({
              type: "content_block_delta",
              index: 0,
              delta: { type: "input_json_delta", partial_json: '{"path":' },
            }),
          },
          {
            data: JSON.stringify({
              type: "content_block_delta",
              index: 0,
              delta: { type: "input_json_delta", partial_json: '"guide.txt"}' },
            }),
          },
          {
            data: JSON.stringify({ type: "content_block_stop", index: 0 }),
          },
          {
            data: JSON.stringify({
              type: "message_delta",
              delta: { stop_reason: "tool_use" },
              usage: { output_tokens: 7 },
            }),
          },
          { data: JSON.stringify({ type: "message_stop" }) },
        ]),
        "fixture-model",
      ),
    );

    expect(events.map((event) => event.event)).toEqual([
      "response.created",
      "response.in_progress",
      "response.output_item.added",
      "response.function_call_arguments.delta",
      "response.function_call_arguments.delta",
      "response.function_call_arguments.done",
      "response.output_item.done",
      "response.completed",
    ]);
    expect(events[2]?.data).toMatchObject({
      item: { type: "function_call", call_id: "toolu_1", name: "Read" },
    });
    expect(events.at(-1)?.data).toMatchObject({
      response: {
        status: "completed",
        output: [
          {
            type: "function_call",
            call_id: "toolu_1",
            name: "Read",
            arguments: '{"path":"guide.txt"}',
          },
        ],
        usage: { input_tokens: 20, output_tokens: 7 },
      },
    });
  });

  it("emits Anthropic text and tool blocks with matching IDs from Responses SSE", async () => {
    const upstream: ResponsesStreamEvent[] = [
      {
        event: "response.created",
        data: {
          type: "response.created",
          response: { id: "resp_1", model: "fixture-model", usage: null },
        },
      },
      {
        event: "response.output_item.added",
        data: {
          type: "response.output_item.added",
          output_index: 0,
          item: {
            id: "msg_1",
            type: "message",
            role: "assistant",
            content: [],
          },
        },
      },
      {
        event: "response.content_part.added",
        data: {
          type: "response.content_part.added",
          output_index: 0,
          content_index: 0,
          part: { type: "output_text", text: "" },
        },
      },
      {
        event: "response.output_text.delta",
        data: {
          type: "response.output_text.delta",
          output_index: 0,
          content_index: 0,
          delta: "Checking.",
        },
      },
      {
        event: "response.output_item.done",
        data: {
          type: "response.output_item.done",
          output_index: 0,
          item: {
            id: "msg_1",
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "Checking." }],
          },
        },
      },
      {
        event: "response.output_item.added",
        data: {
          type: "response.output_item.added",
          output_index: 1,
          item: {
            id: "fc_1",
            type: "function_call",
            call_id: "call_1",
            name: "Read",
            arguments: "",
          },
        },
      },
      {
        event: "response.function_call_arguments.delta",
        data: {
          type: "response.function_call_arguments.delta",
          output_index: 1,
          delta: '{"path":"guide.txt"}',
        },
      },
      {
        event: "response.output_item.done",
        data: {
          type: "response.output_item.done",
          output_index: 1,
          item: {
            id: "fc_1",
            type: "function_call",
            call_id: "call_1",
            name: "Read",
            arguments: '{"path":"guide.txt"}',
          },
        },
      },
      {
        event: "response.completed",
        data: {
          type: "response.completed",
          response: {
            id: "resp_1",
            model: "fixture-model",
            status: "completed",
            output: [],
            usage: {
              input_tokens: 20,
              output_tokens: 7,
              total_tokens: 27,
            },
          },
        },
      },
    ];

    const events = await collect(
      responsesStreamToAnthropicMessages(stream(upstream), "fixture-model"),
    );
    expect(events.map((event) => event.event)).toEqual([
      "message_start",
      "content_block_start",
      "content_block_delta",
      "content_block_stop",
      "content_block_start",
      "content_block_delta",
      "content_block_stop",
      "message_delta",
      "message_stop",
    ]);
    expect(events[4]?.data).toMatchObject({
      content_block: {
        type: "tool_use",
        id: "call_1",
        name: "Read",
      },
    });
    expect(events[7]?.data).toMatchObject({
      delta: { stop_reason: "tool_use" },
      usage: { output_tokens: 7 },
    });
  });

  it("surfaces a provider error as a Responses failure event", async () => {
    const events = await collect(
      anthropicMessagesStreamToResponses(
        stream([
          {
            data: JSON.stringify({
              type: "error",
              error: { type: "api_error", message: "private provider detail" },
            }),
          },
        ]),
        "fixture-model",
      ),
    );
    expect(events.at(-1)).toMatchObject({
      event: "response.failed",
      data: {
        response: {
          status: "failed",
          error: { code: "model_provider_error" },
        },
      },
    });
    expect(JSON.stringify(events)).not.toContain("private provider detail");
  });

  it("fails closed when a streamed tool call is truncated before completion", async () => {
    const responses = await collect(
      anthropicMessagesStreamToResponses(
        stream([
          {
            data: JSON.stringify({
              type: "message_start",
              message: { id: "msg_1", model: "fixture-model", usage: {} },
            }),
          },
          {
            data: JSON.stringify({
              type: "content_block_start",
              index: 0,
              content_block: {
                type: "tool_use",
                id: "toolu_1",
                name: "Read",
                input: {},
              },
            }),
          },
          {
            data: JSON.stringify({
              type: "content_block_delta",
              index: 0,
              delta: { type: "input_json_delta", partial_json: '{"path":' },
            }),
          },
          {
            data: JSON.stringify({
              type: "message_delta",
              delta: { stop_reason: "max_tokens" },
              usage: { output_tokens: 2 },
            }),
          },
          { data: JSON.stringify({ type: "message_stop" }) },
        ]),
        "fixture-model",
      ),
    );
    expect(responses.at(-1)).toMatchObject({
      event: "response.failed",
      data: { response: { status: "failed" } },
    });

    const anthropic = await collect(
      responsesStreamToAnthropicMessages(
        stream([
          {
            event: "response.created",
            data: {
              type: "response.created",
              response: { id: "resp_1", model: "fixture-model" },
            },
          },
          {
            event: "response.output_item.added",
            data: {
              type: "response.output_item.added",
              output_index: 0,
              item: {
                type: "function_call",
                call_id: "call_1",
                name: "Read",
                arguments: "",
              },
            },
          },
          {
            event: "response.incomplete",
            data: {
              type: "response.incomplete",
              response: {
                id: "resp_1",
                model: "fixture-model",
                status: "incomplete",
                output: [],
                usage: {},
              },
            },
          },
        ]),
        "fixture-model",
      ),
    );
    expect(anthropic.at(-1)).toMatchObject({
      event: "error",
      data: { type: "error", error: { type: "api_error" } },
    });
  });
});
