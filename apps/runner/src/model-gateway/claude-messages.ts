import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";
import { z } from "zod";

import { coreMcpServerKey, harnessCapabilityTools, type ReasoningEffort, type RunnerHarnessUsage } from "@linksense/shared";
import { coreMcpToolNamesFor } from "../mcp/core-service-registry.js";
import { harnessPlanToolNames } from "../harness/plan-tools.js";
import { beginSseResponse, writeSseEvent } from "./sse.js";

type JsonObject = Record<string, unknown>;
type Usage = RunnerHarnessUsage["token_usage"];

const readOnlyTools = ["Read", "Grep", "Glob"];
const planTools = new Set([...readOnlyTools, ...harnessPlanToolNames]);
const availableTools = new Set([
  ...readOnlyTools, "Write", "Edit",
  ...[...coreMcpToolNamesFor("default"), ...Object.values(harnessCapabilityTools)]
    .map(name => `mcp__${coreMcpServerKey}__${name}`),
]);

const text = z.object({ type: z.literal("text"), text: z.string() });
const thinking = z.object({ type: z.literal("thinking"), thinking: z.string() });
const image = z.object({
  type: z.literal("image"),
  source: z.object({
    type: z.literal("base64"),
    media_type: z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]),
    data: z.base64().min(1),
  }),
});
const callId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/u);
const hostToolPrefix = "mcp__harness__";
const normalizeClaudeToolName = (name: string): string =>
  name.startsWith(hostToolPrefix) ? name.slice(hostToolPrefix.length) : name;
const toolName = z.string().refine(name => availableTools.has(normalizeClaudeToolName(name)));
const argumentsSchema = z.record(z.string(), z.unknown());
const toolUse = z.object({ type: z.literal("tool_use"), id: callId, name: toolName, input: argumentsSchema });
const toolResult = z.object({
  type: z.literal("tool_result"), tool_use_id: callId, is_error: z.boolean().optional(),
  content: z.union([z.string(), z.array(z.discriminatedUnion("type", [text, image]))]).default(""),
});
const message = z.discriminatedUnion("role", [
  z.object({
    role: z.literal("user"),
    content: z.union([z.string(), z.array(z.discriminatedUnion("type", [text, image, toolResult])).min(1)]),
  }),
  z.object({
    role: z.literal("assistant"),
    content: z.union([z.string(), z.array(z.discriminatedUnion("type", [text, toolUse, thinking])).min(1)]),
  }),
  z.object({ role: z.literal("system"), content: z.union([z.string(), z.array(text).min(1)]) }),
]);
const requestSchema = z.object({
  model: z.string().min(1),
  messages: z.array(message).min(1),
  system: z.union([z.string(), z.array(text)]).optional(),
  max_tokens: z.int().positive().optional(),
  stream: z.boolean().default(false),
  tools: z.array(z.object({
    type: z.literal("custom").optional(),
    name: toolName,
    description: z.string().optional(),
    input_schema: z.looseObject({ type: z.literal("object") }),
    strict: z.boolean().optional(),
  })).default([]),
  tool_choice: z.discriminatedUnion("type", [
    z.object({ type: z.literal("tool"), name: toolName, disable_parallel_tool_use: z.boolean().optional() }),
    z.object({ type: z.enum(["auto", "any", "none"]), disable_parallel_tool_use: z.boolean().optional() }),
  ]).optional(),
  temperature: z.number().optional(),
  top_p: z.number().optional(),
});

function inputPart(block: z.infer<typeof text | typeof image>): JsonObject {
  return block.type === "text" ? { type: "input_text", text: block.text } : {
    type: "input_image", detail: "auto", image_url: `data:${block.source.media_type};base64,${block.source.data}`,
  };
}

function messageInput({ role, content }: z.infer<typeof message>): JsonObject[] {
  if (typeof content === "string") return [{ role, content }];
  const items: JsonObject[] = [];
  let parts: JsonObject[] = [];
  const flush = () => {
    if (parts.length) items.push({ role, content: role === "assistant" ? parts.map(part => part.text).join("") : parts });
    parts = [];
  };
  for (const block of content) {
    // Claude returns its previous thinking blocks with tool follow-ups. They
    // are display-only and must not be sent back as model input.
    if (block.type === "thinking") continue;
    if (block.type === "text" || block.type === "image") {
      parts.push(inputPart(block));
      continue;
    }
    flush();
    if (block.type === "tool_use") {
      items.push({
        type: "function_call", call_id: block.id, name: block.name, arguments: JSON.stringify(block.input),
      });
    } else {
      const output = typeof block.content === "string" ? block.content : block.content.map(inputPart);
      items.push({
        type: "function_call_output", call_id: block.tool_use_id,
        output: !block.is_error ? output : typeof output === "string"
          ? JSON.stringify({ is_error: true, content: output })
          : [{ type: "input_text", text: '{"is_error":true}' }, ...output],
      });
    }
  }
  flush();
  return items;
}

function invalidImagePart(part: unknown): boolean {
  return isRecord(part) && part.type === "image" && !image.safeParse(part).success;
}

export function claudeRequestDiagnostics(raw: unknown): {
  hasMaxTokens: boolean;
  invalidImage: boolean;
  issues: Array<{ path: string; code: string }>;
} {
  const result = requestSchema.safeParse(raw);
  const invalidImage = !result.success && isRecord(raw) && Array.isArray(raw.messages) &&
    raw.messages.some((item: unknown) => isRecord(item) && Array.isArray(item.content) &&
      item.content.some((part: unknown) => invalidImagePart(part) || (isRecord(part) && part.type === "tool_result" &&
        Array.isArray(part.content) && part.content.some(invalidImagePart))));
  return {
    hasMaxTokens: isRecord(raw) && raw.max_tokens !== undefined,
    invalidImage,
    issues: result.success
      ? []
      : result.error.issues.slice(0, 6).map((issue) => ({
          path: issue.path.join("."),
          code: issue.code,
        })),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Convert only the client-tool subset Claude Code uses. Never spread a client request into provider options. */
export function claudeMessagesRequest(
  raw: unknown, countOnly: boolean, planning: boolean, effort: ReasoningEffort | undefined,
): JsonObject | null {
  const result = requestSchema.safeParse(raw);
  if (!result.success || (!countOnly && !result.data.max_tokens)) return null;
  const { model, messages, system, stream, max_tokens, tools, tool_choice, temperature, top_p } = result.data;
  const instructions = typeof system === "string" ? system : system?.map(block => block.text).join("\n\n");
  const functions = tools.filter(({ name }) =>
    !planning ||
    planTools.has(name) ||
    planTools.has(normalizeClaudeToolName(name))
  ).map(tool => ({
    type: "function", name: tool.name, description: tool.description, parameters: tool.input_schema,
    ...(tool.strict !== undefined ? { strict: tool.strict } : {}),
  }));
  const names = new Set(functions.map(tool => tool.name));
  if (names.size !== functions.length || (tool_choice?.type === "tool" && !names.has(tool_choice.name)) ||
      (tool_choice?.type === "any" && !functions.length)) return null;
  const choice = tool_choice?.type === "tool" ? { type: "function", name: tool_choice.name }
    : tool_choice?.type === "any" ? "required" : tool_choice?.type ?? "auto";
  return {
    model, input: messages.flatMap(messageInput), stream, store: false, max_output_tokens: max_tokens,
    ...(instructions ? { instructions } : {}),
    ...(effort ? { reasoning: { effort } } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(top_p !== undefined ? { top_p } : {}),
    ...(functions.length ? {
      tools: functions, tool_choice: choice,
      ...(tool_choice?.disable_parallel_tool_use ? { parallel_tool_calls: false } : {}),
    } : {}),
  };
}

const errorTypes = new Map([
  [401, "authentication_error"], [402, "billing_error"], [403, "permission_error"],
  [404, "not_found_error"], [409, "conflict_error"], [413, "request_too_large"],
  [429, "rate_limit_error"], [504, "timeout_error"], [529, "overloaded_error"],
]);

export function claudeError(status: number, code: string, message: string, requestId: string): JsonObject {
  const type = code === "model_provider_timeout" ? "timeout_error" :
    errorTypes.get(status) ?? (status < 500 ? "invalid_request_error" : "api_error");
  return { type: "error", error: { type, code, message }, request_id: requestId };
}

const resultSchema = z.object({
  error: z.null().optional(),
  status: z.enum(["completed", "incomplete"]).optional(),
  incomplete_details: z.object({ reason: z.string() }).nullish(),
  output_text: z.string().optional(),
  output: z.array(z.discriminatedUnion("type", [
    z.object({ type: z.literal("reasoning") }),
    z.object({
      type: z.literal("message"), content: z.array(z.discriminatedUnion("type", [
        z.object({ type: z.literal("output_text"), text: z.string() }),
        z.object({ type: z.literal("refusal"), refusal: z.string() }),
      ])),
    }),
    z.object({
      type: z.literal("function_call"), call_id: callId, name: toolName, arguments: z.string(),
      status: z.enum(["completed", "incomplete"]).optional(),
    }),
  ])).default([]),
});

function messageUsage(usage?: Usage): JsonObject {
  const cached = usage?.cached_input_tokens ?? 0;
  return {
    input_tokens: (usage?.input_tokens ?? 0) - cached,
    cache_read_input_tokens: cached, cache_creation_input_tokens: 0, output_tokens: usage?.output_tokens ?? 0,
  };
}

/** Stream only restored text. Claude may execute a tool on block_stop, so hold calls until the metered terminal. */
export class ClaudeMessage {
  private readonly message: JsonObject;
  private readonly allowedTools: Set<string>;
  // Hash the restored UTF-16 code units so even a split surrogate pair matches without retaining the stream.
  private readonly streamedHash = createHash("sha256");
  private streamedLength = 0;
  private thinkingOpen = false;
  private textIndex = 0;

  constructor(
    private readonly response: ServerResponse,
    requestId: string,
    model: string,
    request: JsonObject,
  ) {
    this.message = {
      id: `msg_${requestId.replaceAll("-", "")}`, type: "message", role: "assistant", model,
      content: [], stop_reason: null, stop_sequence: null, usage: messageUsage(),
    };
    const tools = z.array(z.object({ name: toolName })).parse(request.tools ?? []);
    const choice = request.tool_choice;
    const forced = typeof choice === "object" ? z.object({ name: toolName }).parse(choice).name : null;
    this.allowedTools = new Set(tools.map(tool => tool.name)
      .filter(name => choice !== "none" && (forced === null || forced === name)));
  }

  async start(): Promise<void> {
    beginSseResponse(this.response);
    await this.event("message_start", { message: this.message });
    // Keep the SDK alive between visible blocks and while waiting for complete tools.
    const heartbeat = setInterval(() => {
      if (!this.response.writableNeedDrain && !this.response.writableEnded && !this.response.destroyed) {
        void this.event("ping", {}).catch(() => this.response.destroy());
      }
    }, 15_000);
    heartbeat.unref();
    this.response.once("close", () => clearInterval(heartbeat));
  }

  async thinkingDelta(value: string): Promise<void> {
    if (!value || this.streamedLength) return;
    if (!this.thinkingOpen) {
      await this.event("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } });
      this.thinkingOpen = true;
    }
    await this.event("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: value } });
  }

  private async closeThinking(): Promise<void> {
    if (!this.thinkingOpen) return;
    await this.event("content_block_stop", { index: 0 });
    this.thinkingOpen = false;
    this.textIndex = 1;
  }

  async textDelta(value: string): Promise<void> {
    if (!value) return;
    if (!this.streamedLength) {
      await this.closeThinking();
      await this.event("content_block_start", { index: this.textIndex, content_block: { type: "text", text: "" } });
    }
    this.streamedHash.update(value, "utf16le");
    this.streamedLength += value.length;
    await this.event("content_block_delta", { index: this.textIndex, delta: { type: "text_delta", text: value } });
  }

  async finish(payload: JsonObject, usage: Usage, incomplete: boolean): Promise<JsonObject | null> {
    const result = resultSchema.parse(payload);
    const truncated = incomplete || result.status === "incomplete" || !!result.incomplete_details;
    let refused = result.incomplete_details?.reason === "content_filter";
    const content: Array<z.infer<typeof text | typeof toolUse>> = [];
    const ids = new Set<string>();
    const terminalHash = createHash("sha256");
    let remaining = this.streamedLength;
    let hasOutputText = false;
    let continuation = "";
    const appendText = (value: string) => {
      hasOutputText = true;
      if (remaining) {
        const consumed = Math.min(remaining, value.length);
        terminalHash.update(value.slice(0, consumed), "utf16le");
        remaining -= consumed;
        continuation = value.slice(consumed);
      } else if (value) {
        content.push({ type: "text", text: value });
      }
    };
    for (const item of result.output) {
      if (item.type === "message") {
        for (const part of item.content) {
          if (part.type === "output_text") appendText(part.text);
          else {
            refused = true;
            if (part.refusal) content.push({ type: "text", text: part.refusal });
          }
        }
      }
      if (item.type === "function_call" && !truncated) {
        if (item.status === "incomplete" || !this.allowedTools.has(item.name) || ids.has(item.call_id)) {
          throw new Error("Unexpected tool call");
        }
        ids.add(item.call_id);
        content.push({
          type: "tool_use", id: item.call_id, name: item.name,
          input: argumentsSchema.parse(JSON.parse(item.arguments)),
        });
      }
    }
    if (!hasOutputText && result.output_text !== undefined && !content.some(block => block.type === "text")) {
      appendText(result.output_text);
    }
    // A tool-only terminal can omit previously streamed text. An explicit transcript must match it.
    if (this.streamedLength && hasOutputText && (remaining || !terminalHash.digest().equals(this.streamedHash.digest()))) {
      throw new Error("Model stream and terminal text disagree");
    }
    // A confirmed, empty stop is meaningful. The task may have produced
    // files, and the final projection distinguishes those from no output.
    if ((!content.length && !this.streamedLength && !truncated && result.status !== "completed") ||
        (refused && ids.size)) {
      throw new Error("Invalid model response");
    }
    const stop = refused ? "refusal" : truncated ? "max_tokens" : ids.size ? "tool_use" : "end_turn";
    const counts = messageUsage(usage);
    if (!this.response.headersSent) return { ...this.message, content, usage: counts, stop_reason: stop };
    await this.closeThinking();
    let index = this.textIndex;
    if (continuation) await this.event("content_block_delta", { index, delta: { type: "text_delta", text: continuation } });
    if (this.streamedLength) await this.event("content_block_stop", { index: index++ });
    for (const block of content) {
      const isText = block.type === "text";
      await this.event("content_block_start", {
        index, content_block: isText ? { type: "text", text: "" } : { ...block, input: {} },
      });
      await this.event("content_block_delta", {
        index, delta: isText ? { type: "text_delta", text: block.text } :
          { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
      });
      await this.event("content_block_stop", { index: index++ });
    }
    await this.event("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: counts });
    await this.event("message_stop", {});
    this.response.end();
    return null;
  }

  private event(type: string, body: JsonObject): Promise<void> {
    return writeSseEvent(this.response, type, { type, ...body });
  }
}
