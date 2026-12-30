import { defaultProtectionPolicy } from "@linksense/shared";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import { modelImageOmittedPlaceholder, type RunnerHarnessUsage } from "@linksense/shared";
import { ModelGateway, type ModelGatewayLeaseInput } from "../src/model-gateway/model-gateway.js";
import { parseSseStream } from "../src/model-gateway/sse.js";
import { noisePng } from "./fixtures/model-image.js";

const gateways: ModelGateway[] = [];
const request = {
  model: "fixture-model",
  system: [{ type: "text", text: "Follow the task" }],
  messages: [
    { role: "user", content: [{ type: "text", text: "Read the file" }] },
    { role: "system", content: "Budget" },
  ],
  max_tokens: 2048,
  metadata: { user_id: "private-device" },
  output_config: { effort: "low" },
};
const tool = (name: string) => ({
  name, description: name, input_schema: { type: "object", properties: { file_path: { type: "string" } } },
});
const fileInput = { file_path: "guide.txt" };
const call = { type: "function_call", call_id: "call_a", name: "Read", arguments: JSON.stringify(fileInput) };
const toolUse = { type: "tool_use", id: "call_a", name: "Read", input: fileInput };
const usage = { input_tokens: 30, input_tokens_details: { cached_tokens: 5 }, output_tokens: 7 };
const toolResponse = { status: "completed", output: [call], usage };
const completed = { status: "completed", output_text: "Done", usage };

afterEach(async () => {
  await Promise.all(gateways.splice(0).map(gateway => gateway.close()));
});

async function start(
  overrides: Partial<ModelGatewayLeaseInput> = {},
  options: Partial<ConstructorParameters<typeof ModelGateway>[0]> = {},
) {
  const upstream = vi.fn<typeof fetch>();
  const gateway = new ModelGateway({ logger: pino({ enabled: false }), fetch: upstream, ...options });
  gateways.push(gateway);
  await gateway.start();
  const meter = vi.fn<(capture: RunnerHarnessUsage, status: "completed" | "incomplete") => Promise<void>>()
    .mockResolvedValue(undefined);
  const leaseInput: ModelGatewayLeaseInput = {
    conversationId: "claude-fixture", ownerId: "fixture-owner", revision: 1,
    model: request.model, upstreamBaseUrl: "https://provider.example.test/v1", apiKey: "provider-fixture",
    pricing: { input_price_per_million: "1", cached_input_price_per_million: "0.1", output_price_per_million: "2" },
    protocolMode: "native_responses", harness: "claude", reasoningEffort: "high", toolPolicy: "harness-builtin",
    onHarnessUsage: meter,
    ...overrides,
  };
  const lease = gateway.issueLease(leaseInput);
  const send = (body: unknown, path = "/messages?beta=true", token = lease.token) =>
    fetch(gateway.baseUrl + path, {
      method: "POST",
      headers: {
        "content-type": "application/json", authorization: "Bearer " + token,
        "anthropic-version": "2023-06-01", "x-private-header": "private-device",
      },
      body: JSON.stringify(body),
    });
  return { upstream, gateway, leaseInput, lease, meter, send };
}

function sse(...events: unknown[]): Response {
  return new Response(events.map(data => "data: " + JSON.stringify(data) + "\n\n").join(""),
    { headers: { "content-type": "text/event-stream" } });
}

async function readEvents(response: Response): Promise<unknown[]> {
  if (!response.body) throw new Error("No response stream");
  const events: unknown[] = [];
  for await (const { event, data } of parseSseStream(response.body)) {
    const payload: unknown = JSON.parse(data);
    expect(payload).toMatchObject({ type: event });
    events.push(payload);
  }
  return events;
}

describe("Claude Code Messages gateway", () => {
  it("counts direct and tool_result images locally and forwards both intact with the requested output budget", async () => {
    const { send, upstream, meter } = await start({ modelContextWindow: 16_384, maxOutputTokens: 4096, supportsImageInput: true });
    const url = await noisePng(640, 496);
    const image = { type: "image", source: { type: "base64", media_type: "image/png", data: url.split(",")[1] } };
    const body = { ...request, messages: [
      { role: "user", content: [image] },
      { role: "assistant", content: [toolUse] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: toolUse.id, content: [image] }] },
    ] };
    const counted = await send(body, "/messages/count_tokens");
    expect(counted.status).toBe(200);
    const { input_tokens } = await counted.json();
    expect(input_tokens).toBeGreaterThan(500);
    expect(input_tokens).toBeLessThan(4096);
    expect(upstream).not.toHaveBeenCalled();
    expect(meter).not.toHaveBeenCalled();
    upstream.mockResolvedValueOnce(Response.json(completed));
    const result = await send(body);
    expect(result.status).toBe(200);
    expect(upstream).toHaveBeenCalledOnce();
    const wire = JSON.parse(String(upstream.mock.calls[0]?.[1]?.body));
    expect(wire.max_output_tokens).toBe(request.max_tokens);
    expect(wire.input[0].content[0].image_url === url).toBe(true);
    expect(wire.input[2].output[0].image_url === url).toBe(true);
    expect(meter.mock.calls[0]?.[0]).toMatchObject({ measurement_method: "provider", token_usage: { input_tokens: 30, output_tokens: 7 } });
  });

  it("reports context overflow and malformed image data locally in the Messages error envelope", async () => {
    const { send, upstream } = await start({ modelContextWindow: 512, maxOutputTokens: 256 });
    const over = await send({ ...request, system: "long text ".repeat(600), stream: true });
    expect(over.status).toBe(400);
    expect(await over.json()).toMatchObject({ type: "error", error: { code: "context_length_exceeded", type: "invalid_request_error" } });
    const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
    const invalid = await send({ ...request, messages: [{ role: "user", content: [image] }] }, "/messages/count_tokens");
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { code: "model_request_image_invalid" } });
    const broken = { ...image, source: { ...image.source, data: "invalid base64" } };
    const malformed = await send({ ...request, messages: [{ role: "user", content: [broken] }] });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ error: { code: "model_request_image_invalid" } });
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each(["native_responses", "chat_completions_bridge"] as const)(
    "preserves the provider context error when the %s stream fails after headers", async protocolMode => {
      const onHarnessFailure = vi.fn().mockResolvedValue(undefined);
      const { send, upstream, meter } = await start({ protocolMode, onHarnessFailure });
      const error = { code: "context_length_exceeded", message: "private-provider-data" };
      upstream.mockResolvedValueOnce(sse(protocolMode === "native_responses"
        ? { type: "response.failed", response: { status: "failed", error } } : { error }));
      const events = await readEvents(await send({ ...request, stream: true }));
      expect(events).toMatchObject([{ type: "message_start" },
        { type: "error", error: { code: "context_length_exceeded", type: "invalid_request_error" } }]);
      expect(JSON.stringify(events)).not.toContain("private-provider-data");
      expect(onHarnessFailure).toHaveBeenCalledExactlyOnceWith("context_length_exceeded");
      expect(meter).not.toHaveBeenCalled();
    },
  );

  it("limits both endpoints to live Claude leases and the exact selected model", async () => {
    const { gateway, leaseInput, lease, upstream, send, meter } = await start();
    const plain = { ...leaseInput };
    delete plain.harness;
    const other = gateway.issueLease(plain);
    const unmetered = { ...leaseInput };
    delete unmetered.onHarnessUsage;
    const noMeter = gateway.issueLease(unmetered);
    for (const path of ["/messages", "/messages/count_tokens?beta=true"]) {
      for (const token of ["unknown", other.token, noMeter.token]) {
        const result = await send(request, path, token);
        expect(result.status).toBe(401);
        expect(await result.json()).toMatchObject({ type: "error", error: { type: "authentication_error" } });
      }
      expect((await send({ ...request, model: "override" }, path)).status).toBe(403);
    }
    expect((await send(request, "/messages?route=provider")).status).toBe(404);
    expect((await send({ model: request.model, input: "bypass" }, "/responses")).status).toBe(401);
    const counted = await send({ model: request.model, messages: request.messages }, "/messages/count_tokens");
    expect(await counted.json()).toMatchObject({ input_tokens: expect.any(Number) });
    lease.release();
    expect((await send(request)).status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
    expect(meter).not.toHaveBeenCalled();
  });

  it.each(["native_responses", "responses_tool_compat", "chat_completions_bridge"] as const)(
    "bridges an authorized Read call and result through %s without forwarding client credentials or metadata",
    async protocolMode => {
      const { send, upstream, meter, lease } = await start({ protocolMode });
      const chat = protocolMode === "chat_completions_bridge";
      upstream.mockResolvedValueOnce(Response.json(chat ? {
        choices: [{ finish_reason: "tool_calls", message: { tool_calls: [
          { id: "call_a", function: { name: "Read", arguments: call.arguments } },
        ] } }], usage,
      } : toolResponse)).mockResolvedValueOnce(Response.json(chat ? {
        choices: [{ finish_reason: "stop", message: { content: "Done" } }], usage,
      } : completed));
      const first = await send({ ...request, tools: [tool("Read")] });
      expect(first.status).toBe(200);
      expect(await first.json()).toMatchObject({
        type: "message", role: "assistant", model: request.model, content: [toolUse], stop_reason: "tool_use",
        usage: { input_tokens: 25, cache_read_input_tokens: 5, output_tokens: 7 },
      });
      const [url, init] = upstream.mock.calls[0] ?? [];
      expect(String(url)).toBe("https://provider.example.test/v1/" + (chat ? "chat/completions" : "responses"));
      expect(init?.headers).toMatchObject({ authorization: "Bearer provider-fixture" });
      expect(JSON.stringify(init)).not.toContain(lease.token);
      expect(JSON.stringify(init)).not.toContain("private-device");
      const input: unknown = JSON.parse(String(init?.body));
      expect(input).toMatchObject(chat ? {
        model: request.model, max_tokens: 2048, reasoning_effort: "high",
        messages: [{ role: "system", content: "Follow the task" }, { role: "user" }, { role: "system" }],
        tools: [{ type: "function", function: { name: "Read", parameters: tool("Read").input_schema } }],
      } : {
        model: request.model, store: false, max_output_tokens: 2048, reasoning: { effort: "high" },
        instructions: "Follow the task", input: [{ role: "user" }, { role: "system" }],
        tools: [{ type: "function", name: "Read", parameters: tool("Read").input_schema }],
      });
      const next = await send({ ...request, tools: [tool("Read")], messages: [
        ...request.messages,
        { role: "assistant", content: [toolUse] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "call_a", content: "file contents" }] },
      ] });
      expect(await next.json()).toMatchObject({ content: [{ type: "text", text: "Done" }], stop_reason: "end_turn" });
      expect(JSON.parse(String(upstream.mock.calls[1]?.[1]?.body))).toMatchObject(chat ? {
        messages: expect.arrayContaining([
          expect.objectContaining({ role: "tool", tool_call_id: "call_a", content: "file contents" }),
        ]),
      } : {
        input: expect.arrayContaining([call, { type: "function_call_output", call_id: "call_a", output: "file contents" }]),
      });
      expect(meter).toHaveBeenCalledTimes(2);
      expect(meter).toHaveBeenCalledWith(expect.objectContaining({
        model: request.model, measurement_method: "provider", token_usage: expect.objectContaining({ input_tokens: 30 }),
      }), "completed");
    },
  );

  it.each(["response.reasoning_text.delta", "response.reasoning_summary_text.delta"])(
    "keeps %s separate from answers, tool blocks, and subsequent provider input",
    async (type) => {
      const { send, upstream, meter } = await start();
      upstream.mockResolvedValueOnce(sse(
        { type: "response.output_item.added", item: { type: "reasoning", encrypted_content: "hidden field" } },
        { type, delta: "Checking ", encrypted_content: "hidden field" },
        { type, delta: "files" },
        { type: "response.output_text.delta", delta: "Hi" },
        { type: "response.completed", response: toolResponse },
      ));
      const events = await readEvents(await send({ ...request, stream: true, tools: [tool("Read")] }));
      expect(events.slice(1, 9)).toMatchObject([
        { type: "content_block_start", index: 0, content_block: { type: "thinking" } },
        { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Checking " } },
        { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "files" } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { type: "text" } },
        { type: "content_block_delta", index: 1, delta: { text: "Hi" } },
        { type: "content_block_stop", index: 1 },
        { type: "content_block_start", index: 2, content_block: { type: "tool_use" } },
      ]);
      expect(JSON.stringify(events)).not.toContain("hidden field");
      expect(meter).toHaveBeenCalledTimes(1);
      upstream.mockResolvedValueOnce(Response.json(completed));
      const next = await send({ ...request, messages: [
        ...request.messages,
        { role: "assistant", content: [{ type: "thinking", thinking: "Checking files" }, { type: "text", text: "Hi" }] },
        { role: "user", content: "Next" },
      ] });
      expect(next.status).toBe(200);
      expect(upstream.mock.calls[1]?.[1]?.body).not.toContain("Checking files");
    },
  );

  it("streams text before the provider finishes, emits tool input only after metering, and closes the message", async () => {
    const { send, upstream, meter } = await start();
    const stream = new TransformStream<Uint8Array, Uint8Array>();
    const writer = stream.writable.getWriter();
    upstream.mockResolvedValueOnce(new Response(stream.readable, { headers: { "content-type": "text/event-stream" } }));
    const response = await send({ ...request, stream: true, tools: [tool("Read")] });
    if (!response.body) throw new Error("Missing stream");
    const events = parseSseStream(response.body);
    await writer.write(Buffer.from('data: {"type":"response.output_text.delta","delta":"Hi"}\n\n'));
    expect((await events.next()).value).toMatchObject({ event: "message_start" });
    expect((await events.next()).value).toMatchObject({ event: "content_block_start" });
    expect((await events.next()).value).toMatchObject({ event: "content_block_delta", data: expect.stringContaining("Hi") });
    expect(meter).not.toHaveBeenCalled();
    await writer.write(Buffer.from("data: " + JSON.stringify({ type: "response.completed", response: toolResponse }) + "\n\n"));
    await writer.close();
    const tail: unknown[] = [];
    for await (const event of events) tail.push(JSON.parse(event.data));
    expect(tail).toMatchObject([
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { ...toolUse, input: {} } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: call.arguments } },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 7 } },
      { type: "message_stop" },
    ]);
    expect(meter).toHaveBeenCalledTimes(1);
  });

  it("reconciles a streamed prefix across final text blocks and delivers remaining text before a tool", async () => {
    const { send, upstream } = await start();
    upstream.mockResolvedValueOnce(sse(
      { type: "response.output_text.delta", delta: "Hello " },
      { type: "response.output_text.delta", delta: "世" },
      { type: "response.completed", response: { ...toolResponse, output: [
        { type: "message", content: [
          { type: "output_text", text: "Hello " }, { type: "output_text", text: "世界!" },
          { type: "output_text", text: "Checking." },
        ] },
        call,
      ] } },
    ));
    const events = await readEvents(await send({ ...request, stream: true, tools: [tool("Read")] }));
    expect(events).toMatchObject([
      { type: "message_start" }, { type: "content_block_start", index: 0 },
      { type: "content_block_delta", index: 0, delta: { text: "Hello " } },
      { type: "content_block_delta", index: 0, delta: { text: "世" } },
      { type: "content_block_delta", index: 0, delta: { text: "界!" } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1 },
      { type: "content_block_delta", index: 1, delta: { text: "Checking." } },
      { type: "content_block_stop", index: 1 },
      { type: "content_block_start", index: 2, content_block: { name: "Read" } },
      { type: "content_block_delta", index: 2, delta: { partial_json: call.arguments } },
      { type: "content_block_stop", index: 2 },
      { type: "message_delta", delta: { stop_reason: "tool_use" } }, { type: "message_stop" },
    ]);
  });

  it("does not repeat complete text or suppress a terminal refusal", async () => {
    const { send, upstream } = await start();
    const delta = { type: "response.output_text.delta", delta: "Done" };
    upstream.mockResolvedValueOnce(sse(delta, { type: "response.completed", response: completed }))
      .mockResolvedValueOnce(sse(delta, { type: "response.completed", response: {
        status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "Cannot continue." }] }],
      } }));
    const prefix = [
      { type: "message_start" }, { type: "content_block_start", index: 0 },
      { type: "content_block_delta", index: 0, delta: { text: "Done" } }, { type: "content_block_stop", index: 0 },
    ];
    expect(await readEvents(await send({ ...request, stream: true }))).toMatchObject([
      ...prefix, { type: "message_delta", delta: { stop_reason: "end_turn" } }, { type: "message_stop" },
    ]);
    expect(await readEvents(await send({ ...request, stream: true }))).toMatchObject([
      ...prefix, { type: "content_block_start", index: 1 },
      { type: "content_block_delta", index: 1, delta: { text: "Cannot continue." } },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "refusal" } }, { type: "message_stop" },
    ]);
  });

  it.each(["", "Hi", "Other text"])("rejects a conflicting terminal '%s' before sending any tool", async output_text => {
    const { send, upstream } = await start();
    upstream.mockResolvedValueOnce(sse(
      { type: "response.output_text.delta", delta: "Hi there" },
      { type: "response.completed", response: { ...toolResponse, output_text } },
    ));
    const events = await readEvents(await send({ ...request, stream: true, tools: [tool("Read")] }));
    expect(events).toMatchObject([
      { type: "message_start" }, { type: "content_block_start" },
      { type: "content_block_delta", delta: { text: "Hi there" } }, { type: "error" },
    ]);
  });

  it("finishes a metered Chat message when [DONE] arrives before the HTTP body closes", async () => {
    const { send, upstream, meter } = await start({ protocolMode: "chat_completions_bridge" });
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const terminal = { choices: [{ delta: { content: "Done" }, finish_reason: "stop" }], usage };
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(terminal)}\n\ndata: [DONE]\n\n`));
      },
      cancel,
    });
    upstream.mockResolvedValueOnce(new Response(body, { headers: { "content-type": "text/event-stream" } }));
    const events = await readEvents(await send({ ...request, stream: true }));
    expect(events).toMatchObject([
      { type: "message_start" }, { type: "content_block_start" },
      { type: "content_block_delta", delta: { text: "Done" } }, { type: "content_block_stop" },
      { type: "message_delta", delta: { stop_reason: "end_turn" } }, { type: "message_stop" },
    ]);
    expect(cancel).toHaveBeenCalledOnce();
    expect(meter).toHaveBeenCalledOnce();
    expect(upstream).toHaveBeenCalledOnce();
  });

  it("withholds a Chat tool if the Claude lease is released during terminal metering", async () => {
    const { send, upstream, meter, lease } = await start({ protocolMode: "chat_completions_bridge" });
    upstream.mockResolvedValueOnce(sse({
      choices: [{ delta: { tool_calls: [{ index: 0, id: call.call_id, function: { name: call.name, arguments: call.arguments } }] },
        finish_reason: "tool_calls" }], usage,
    }));
    meter.mockImplementationOnce(async () => lease.release());
    const events = await readEvents(await send({ ...request, stream: true, tools: [tool("Read")] }));
    expect(events).toMatchObject([{ type: "message_start" }, { type: "error" }]);
    expect(meter).toHaveBeenCalledOnce();
  });

  it("bridges streamed Chat tool fragments and strips tools unavailable in plan mode", async () => {
    const { send, upstream, meter } = await start({ protocolMode: "chat_completions_bridge", toolPolicy: "harness-plan" });
    upstream.mockResolvedValueOnce(sse(
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_a", function: { name: "Read", arguments: '{"file_' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'path":"guide.txt"}' } }] }, finish_reason: "tool_calls" }] },
      { choices: [], usage },
    ));
    const response = await send({ ...request, stream: true, tools: [
      tool("Read"), tool("Write"), tool("mcp__linksense_core__search_knowledge_base"), tool("mcp__linksense_core__register_artifact"),
    ] });
    expect(JSON.parse(String(upstream.mock.calls[0]?.[1]?.body))).toMatchObject({
      tools: [{ function: { name: "Read" } }, { function: { name: "mcp__linksense_core__search_knowledge_base" } }],
    });
    expect(await readEvents(response)).toMatchObject([
      { type: "message_start" }, { type: "content_block_start", content_block: { name: "Read", id: "call_a" } },
      { type: "content_block_delta", delta: { type: "input_json_delta", partial_json: call.arguments } },
      { type: "content_block_stop" }, { type: "message_delta", delta: { stop_reason: "tool_use" } }, { type: "message_stop" },
    ]);
    expect(meter).toHaveBeenCalledTimes(1);
  });

  it("accepts authorized core forms and image tools in default mode", async () => {
    const { send, upstream } = await start({});
    upstream.mockResolvedValueOnce(Response.json(completed));
    expect((await send({ ...request, tools: [tool("mcp__linksense_core__request_user_form"), tool("mcp__linksense_core__view_image")] })).status).toBe(200);
  });

  it("rejects shell tools, unknown MCP tools, unsupported blocks and oversized requests before provider access", async () => {
    const { send, upstream, meter } = await start({}, { incomingRequestBodyLimit: 1024 });
    for (const name of ["Bash", "mcp__other__read", "mcp__linksense_core__unknown", "mcp__untrusted__request_user_form"]) {
      expect((await send({ ...request, tools: [tool(name)] })).status).toBe(400);
    }
    for (const block of [
      { type: "document", source: { type: "url", url: "https://secret.example.test" } },
      { type: "image", source: { type: "url", url: "https://secret.example.test" } },
      { type: "tool_use", name: "Read", id: "call-123", input: {} },
    ]) {
      const result = await send({ ...request, messages: [{ role: "user", content: [block] }] });
      expect(result.status).toBe(400);
    }
    expect((await send({ ...request, tools: [{ ...tool("Read"), type: "server_tool" }] })).status).toBe(400);
    expect((await send({ ...request, tool_choice: { type: "tool", name: "Read" } })).status).toBe(400);
    expect((await send({ ...request, system: "x".repeat(1024) })).status).toBe(413);
    expect(upstream).not.toHaveBeenCalled();
    expect(meter).not.toHaveBeenCalled();
  });

  it("never emits undeclared, malformed or truncated tool calls, even with a valid streaming response", async () => {
    const { send, upstream, meter } = await start({ toolPolicy: "harness-plan" });
    for (const bad of [
      { ...call, name: "Write" }, { ...call, arguments: "[]" }, { ...call, name: "Bash" }, { ...call, status: "incomplete" },
    ]) {
      upstream.mockResolvedValueOnce(sse({ type: "response.completed", response: { ...toolResponse, output: [bad] } }));
      const events = await readEvents(await send({ ...request, stream: true, tools: [tool("Read"), tool("Write")] }));
      expect(events).toMatchObject([{ type: "message_start" }, { type: "error", error: { type: "api_error" } }]);
    }
    upstream.mockResolvedValueOnce(Response.json({
      ...toolResponse, status: "incomplete", incomplete_details: { reason: "max_output_tokens" },
    }));
    const cut = await send({ ...request, stream: true, tools: [tool("Read")] });
    expect(await readEvents(cut)).toMatchObject([
      { type: "message_start" }, { type: "message_delta", delta: { stop_reason: "max_tokens" } }, { type: "message_stop" },
    ]);
    expect(meter).toHaveBeenLastCalledWith(expect.objectContaining({ model: request.model }), "incomplete");
  });

  it("fails closed on a missing stream terminal, terminal errors and interrupted metering", async () => {
    const { send, upstream, meter } = await start();
    const partial = { type: "response.output_item.done", item: call };
    upstream.mockResolvedValueOnce(sse(partial))
      .mockResolvedValueOnce(sse(partial, { type: "response.completed", response: { ...toolResponse, error: { message: "hidden" } } }))
      .mockResolvedValueOnce(sse(partial, { type: "response.completed", response: toolResponse }));
    for (const step of ["no-terminal", "malformed", "metering-failed"]) {
      if (step === "metering-failed") meter.mockRejectedValueOnce(new Error("billing failed"));
      const events = await readEvents(await send({ ...request, stream: true, tools: [tool("Read")] }));
      expect(events).toMatchObject([{ type: "message_start" }, { type: "error" }]);
    }
  });

  it("masks user and tool data before routing, restores split text and JSON, and meters the approved local model", async () => {
    const sensitive = "sk-proj-" + "j".repeat(32);
    const inspected: unknown[] = [];
    const { send, upstream, meter } = await start({
      privacyMasking: {
        organization: defaultProtectionPolicy, policy_revision: 1,
        revision: 1, secrets: true, personal: false, kinds: {}, words: [], words_any_case: true,
        words_whole: true, actions: {}, allow: [], placeholder_key: "d".repeat(64),
      },
    }, {
      sensitiveDataRelay: async (_owner, input) => {
        inspected.push(input);
        return { action: "local", runtime: {
          model: "local-fixture", baseUrl: "http://local.example.test/v1", apiKey: "local-fixture-key",
          protocolMode: "responses_tool_compat", revision: 2, reasoningEffort: "medium",
          pricing: { input_price_per_million: "3", cached_input_price_per_million: "0.3", output_price_per_million: "4" },
        } };
      },
    });
    upstream.mockImplementationOnce(async (_url, init) => {
      const value = String(init?.body).match(/\{\{[A-Z][A-Z0-9_]*_[0-9a-f]{16,32}\}\}/u)?.[0];
      if (!value) throw new Error("Expected a masked value");
      return sse(
        { type: "response.output_text.delta", delta: value.slice(0, 8) },
        { type: "response.output_text.delta", delta: value.slice(8) },
        { type: "response.completed", response: {
          ...toolResponse, output_text: value + " restored", output: [{ ...call, arguments: JSON.stringify({ file_path: value }) }],
        } },
      );
    });
    const response = await send({ ...request, tools: [tool("Read")], stream: true, messages: [
      { role: "user", content: sensitive },
      { role: "assistant", content: [{ ...toolUse, input: { file_path: sensitive } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: toolUse.id, content: sensitive }] },
    ] });
    const events = await readEvents(response);
    expect(events).toContainEqual(expect.objectContaining({ delta: { type: "text_delta", text: sensitive } }));
    expect(events).toContainEqual(expect.objectContaining({ delta: { type: "text_delta", text: " restored" } }));
    expect(events).toContainEqual(expect.objectContaining({
      delta: { type: "input_json_delta", partial_json: JSON.stringify({ file_path: sensitive }) },
    }));
    expect(JSON.stringify(inspected)).not.toContain(sensitive);
    expect(String(upstream.mock.calls[0]?.[0])).toBe("http://local.example.test/v1/responses");
    expect(String(upstream.mock.calls[0]?.[1]?.body)).not.toContain(sensitive);
    expect(meter).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      model: "local-fixture", pricing: expect.objectContaining({ input_price_per_million: "3" }),
    }), "completed");
  });

  it("omits images on text-only routes and refuses to finish if accounting fails", async () => {
    const { send, upstream, meter } = await start({ supportsImageInput: false });
    upstream.mockResolvedValueOnce(Response.json(toolResponse));
    meter.mockRejectedValueOnce(new Error("private metering diagnostics"));
    const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
    const result = await send({ ...request, tools: [tool("Read")], messages: [
      { role: "user", content: [image] },
      { role: "assistant", content: [toolUse] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: toolUse.id, content: [image] }] },
    ] });
    const body = String(upstream.mock.calls[0]?.[1]?.body);
    expect(body).toContain(modelImageOmittedPlaceholder);
    expect(body).not.toContain("AAAA");
    expect(result.status).toBe(502);
    expect(await result.json()).toMatchObject({ type: "error", error: { code: "model_gateway_error" } });
  });

  it("redacts provider failures, including headers and stream errors", async () => {
    let logs = "";
    const { send, upstream } = await start({}, { logger: pino({}, { write: chunk => { logs += chunk; } }) });
    const error = { message: "private response", code: "private provider diagnostics" };
    upstream.mockResolvedValueOnce(Response.json({ error }, {
      status: 429, headers: { "x-request-id": "private-id", "x-provider-secret": "private" },
    })).mockResolvedValueOnce(sse({ type: "response.failed", response: { status: "failed", error } }));
    const response = await send(request);
    expect(response.status).toBe(429);
    const result: unknown = await response.json();
    expect(result).toMatchObject({ type: "error", error: { type: "rate_limit_error" } });
    const events = await readEvents(await send({ ...request, stream: true }));
    expect(events).toMatchObject([{ type: "message_start" }, { type: "error" }]);
    expect(JSON.stringify([logs, result, ...response.headers, events])).not.toContain("private");
  });

  it.each(["timeout", "release"])("cancels a pending upstream request on %s", async reason => {
    const { send, upstream, lease, meter } = await start({}, { upstreamHeaderTimeoutMs: reason === "timeout" ? 50 : 1000 });
    const started = new Promise<void>(resolve => {
      upstream.mockImplementationOnce((_input, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("cancelled")));
        resolve();
      }));
    });
    const pending = send(request);
    await started;
    if (reason === "release") lease.release();
    const result = await pending;
    expect(result.status).toBe(502);
    expect(await result.json()).toMatchObject({
      type: "error", error: { code: reason === "timeout" ? "model_provider_timeout" : "model_gateway_error" },
    });
    expect(meter).not.toHaveBeenCalled();
    expect(upstream).toHaveBeenCalledTimes(1);
  });
});
