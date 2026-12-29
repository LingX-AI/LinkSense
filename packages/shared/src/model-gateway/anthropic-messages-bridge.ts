import { randomBytes } from "node:crypto";

import type { ResponsesStreamEvent } from "./chat-completions-bridge.js";

type JsonObject = Record<string, unknown>;
type ThinkingOptions = { thinkingSignature?: string };

export type AnthropicStreamEvent = {
  event: string;
  data: JsonObject;
};

export type ModelProtocolErrorCode =
  | "invalid_request"
  | "unsupported_tool"
  | "unsupported_image"
  | "unsupported_format"
  | "unsupported_content"
  | "unsupported_effort"
  | "invalid_response";

export class ModelProtocolError extends Error {
  constructor(readonly code: ModelProtocolErrorCode) {
    super(code);
    this.name = "ModelProtocolError";
  }
}

const anthropicImageTypes = new Set([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

const defaultAnthropicMaxTokens = 8_192;

function fail(code: ModelProtocolErrorCode): never {
  throw new ModelProtocolError(code);
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function requiredString(value: unknown, code: ModelProtocolErrorCode): string {
  const result = stringValue(value);
  if (!result) fail(code);
  return result;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
    ? value
    : undefined;
}

function generatedId(prefix: string): string {
  return `${prefix}_${randomBytes(12).toString("hex")}`;
}

function argumentsObject(
  value: unknown,
  code: "invalid_request" | "invalid_response",
): JsonObject {
  if (isRecord(value)) return value;
  if (typeof value === "string") {
    if (value === "") return {};
    try {
      const parsed: unknown = JSON.parse(value);
      if (isRecord(parsed)) return parsed;
    } catch {
      // The stable protocol error below is safer than forwarding malformed JSON.
    }
  }
  fail(code);
}

function responsesImageSource(part: JsonObject): JsonObject {
  const raw = part.image_url;
  const url =
    typeof raw === "string"
      ? raw
      : isRecord(raw)
        ? stringValue(raw.url)
        : stringValue(part.url) ?? stringValue(part.image);
  if (!url) fail("unsupported_image");
  if (url.startsWith("data:")) {
    const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/u.exec(url);
    const mediaType = match?.[1]?.toLowerCase();
    if (!match || !mediaType || !anthropicImageTypes.has(mediaType)) {
      fail("unsupported_image");
    }
    return {
      type: "base64",
      media_type: mediaType,
      data: match[2]?.replace(/\s+/gu, "") ?? "",
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    fail("unsupported_image");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    fail("unsupported_image");
  }
  return { type: "url", url: parsed.toString() };
}

function responsesContentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .flatMap((part) => {
      if (typeof part === "string") return [part];
      if (!isRecord(part)) return [];
      if (
        part.type === "input_text" ||
        part.type === "output_text" ||
        part.type === "text"
      ) {
        return typeof part.text === "string" ? [part.text] : [];
      }
      return [];
    })
    .join("\n");
}

function responsesContentToAnthropicBlocks(
  value: unknown,
  role: "user" | "assistant",
): JsonObject[] {
  if (typeof value === "string") {
    return value === "" ? [] : [{ type: "text", text: value }];
  }
  if (!Array.isArray(value)) fail("invalid_request");
  const blocks: JsonObject[] = [];
  for (const part of value) {
    if (typeof part === "string") {
      if (part !== "") blocks.push({ type: "text", text: part });
      continue;
    }
    if (!isRecord(part)) fail("invalid_request");
    const type = stringValue(part.type);
    if (type === "input_text" || type === "output_text" || type === "text") {
      const text = stringValue(part.text);
      if (text === undefined) fail("invalid_request");
      if (text !== "") blocks.push({ type: "text", text });
      continue;
    }
    if (type === "input_image") {
      if (role !== "user") fail("unsupported_image");
      blocks.push({ type: "image", source: responsesImageSource(part) });
      continue;
    }
    if (type === "refusal") {
      const refusal = stringValue(part.refusal);
      if (refusal) blocks.push({ type: "text", text: refusal });
      continue;
    }
    fail("unsupported_content");
  }
  return blocks;
}

function responsesToolResultToAnthropic(value: unknown): string | JsonObject[] {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  if (isRecord(value)) return JSON.stringify(value);
  if (!Array.isArray(value)) fail("unsupported_content");
  return responsesContentToAnthropicBlocks(value, "user");
}

function responsesToolToAnthropic(value: unknown): JsonObject {
  if (!isRecord(value)) fail("invalid_request");
  const type = stringValue(value.type) ?? "function";
  if (type !== "function") fail("unsupported_tool");
  const name = requiredString(value.name, "invalid_request");
  return {
    name,
    ...(typeof value.description === "string"
      ? { description: value.description }
      : {}),
    input_schema: isRecord(value.parameters)
      ? value.parameters
      : { type: "object", properties: {} },
    ...(typeof value.strict === "boolean" ? { strict: value.strict } : {}),
  };
}

function responsesToolChoiceToAnthropic(
  value: unknown,
  parallelToolCalls: unknown,
): JsonObject | undefined {
  let choice: JsonObject | undefined;
  if (value === undefined) {
    if (parallelToolCalls === false) {
      return { type: "auto", disable_parallel_tool_use: true };
    }
    return undefined;
  }
  if (value === "auto") choice = { type: "auto" };
  else if (value === "none") choice = { type: "none" };
  else if (value === "required") choice = { type: "any" };
  else if (
    isRecord(value) &&
    value.type === "function" &&
    typeof value.name === "string"
  ) {
    choice = { type: "tool", name: value.name };
  } else {
    fail("unsupported_tool");
  }
  if (parallelToolCalls === false && choice.type !== "none") {
    choice.disable_parallel_tool_use = true;
  }
  return choice;
}

function anthropicEffort(value: string): string | undefined {
  switch (value) {
    case "none":
      return undefined;
    case "minimal":
      return "low";
    case "low":
    case "medium":
    case "high":
    case "xhigh":
    case "max":
      return value;
    case "ultra":
      return "max";
    default:
      fail("unsupported_effort");
  }
}

function responsesOutputConfig(source: JsonObject): JsonObject | undefined {
  const config: JsonObject = {};
  if (isRecord(source.reasoning)) {
    const effort = stringValue(source.reasoning.effort);
    if (effort) {
      const mapped = anthropicEffort(effort);
      if (mapped) config.effort = mapped;
    }
  }
  const text = isRecord(source.text) ? source.text : undefined;
  const format = isRecord(text?.format) ? text.format : undefined;
  if (format) {
    const type = stringValue(format.type);
    if (type === "json_schema") {
      if (!isRecord(format.schema)) fail("unsupported_format");
      config.format = { type: "json_schema", schema: format.schema };
    } else if (type === "json_object") {
      fail("unsupported_format");
    } else if (type !== "text") {
      fail("unsupported_format");
    }
  }
  return Object.keys(config).length > 0 ? config : undefined;
}

function responsesStopSequences(value: unknown): string[] {
  if (typeof value === "string") return value === "" ? [] : [value];
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is string => typeof item === "string" && item !== "",
  );
}

// Compaction can remove either half of a tool exchange. Anthropic requires
// every surviving call to be answered in the immediately following message.
function pairedToolHistory(items: JsonObject[], keepToolGroupsTogether = false): JsonObject[] {
  const history: (JsonObject | JsonObject[])[] = [];
  const pending = new Map<string, JsonObject>();
  const paired = new Map<JsonObject, JsonObject>();
  let results: JsonObject[] | undefined;
  for (const item of items) {
    if (item.type === "function_call_output") {
      const id = requiredString(item.call_id ?? item.id, "invalid_request");
      const call = pending.get(id);
      if (!call) continue;
      paired.set(call, item);
      pending.delete(id);
      if (!results) {
        results = [];
        history.push(results);
      }
      results.push(item);
      continue;
    }
    const newBatch = item.type === "function_call"
      ? results !== undefined
      : item.type !== "reasoning" && item.role !== "assistant";
    if (newBatch) {
      pending.clear();
      results = undefined;
    }
    if (item.type === "function_call") {
      const id = requiredString(item.call_id ?? item.id, "invalid_request");
      if (pending.has(id)) fail("invalid_request");
      pending.set(id, item);
    }
    history.push(item);
  }
  if (!keepToolGroupsTogether) {
    return history.flat().filter((item) => item.type !== "function_call" || paired.has(item));
  }
  // DeepSeek requires each contiguous call group to be followed by its outputs.
  let groupResults: JsonObject[] = [];
  return history.flatMap((item) => {
    if (!Array.isArray(item) && item.type === "function_call") {
      const output = paired.get(item);
      if (!output) return [];
      groupResults.push(output);
      return [item];
    }
    const buffered = groupResults;
    groupResults = [];
    if (!Array.isArray(item)) buffered.push(item);
    return buffered;
  });
}

export function responsesRequestToAnthropicMessages(
  source: JsonObject,
  options: { defaultMaxTokens?: number } = {},
): JsonObject {
  const model = requiredString(source.model, "invalid_request");
  if (
    source.max_output_tokens != null &&
    positiveInteger(source.max_output_tokens) === undefined
  ) {
    fail("invalid_request");
  }
  const system: JsonObject[] = [];
  const instructions = stringValue(source.instructions);
  if (instructions?.trim()) system.push({ type: "text", text: instructions });

  const messages: Array<{ role: "user" | "assistant"; content: JsonObject[] }> = [];
  const appendMessage = (
    role: "user" | "assistant",
    blocks: JsonObject[],
  ): void => {
    if (blocks.length === 0) return;
    const previous = messages.at(-1);
    if (previous?.role === role) previous.content.push(...blocks);
    else messages.push({ role, content: blocks });
  };

  const input = source.input;
  const items: JsonObject[] =
    typeof input === "string"
      ? [{ role: "user", content: input }]
      : Array.isArray(input)
        ? input.map((item) => {
            if (!isRecord(item)) fail("invalid_request");
            if (item.type !== "function_call") return item;
            return {
              ...item,
              name: requiredString(item.name, "invalid_request"),
              arguments: argumentsObject(item.arguments, "invalid_request"),
            };
          })
        : fail("invalid_request");
  if (items.length === 0) fail("invalid_request");

  for (const item of pairedToolHistory(items)) {
    const type = stringValue(item.type);
    if (type === "function_call") {
      appendMessage("assistant", [
        {
          type: "tool_use",
          id: item.call_id ?? item.id,
          name: item.name,
          input: item.arguments,
        },
      ]);
      continue;
    }
    if (type === "function_call_output") {
      appendMessage("user", [
        {
          type: "tool_result",
          tool_use_id: item.call_id ?? item.id,
          content: responsesToolResultToAnthropic(item.output),
        },
      ]);
      continue;
    }
    if (type === "reasoning") continue;
    const role = stringValue(item.role);
    if (type === "message" || role) {
      if (role === "system" || role === "developer") {
        const text = responsesContentText(item.content);
        if (text.trim()) system.push({ type: "text", text });
        continue;
      }
      if (role !== "user" && role !== "assistant") fail("unsupported_content");
      appendMessage(
        role,
        responsesContentToAnthropicBlocks(item.content, role),
      );
      continue;
    }
    fail("unsupported_content");
  }
  if (messages.length === 0) fail("invalid_request");

  if (source.tools !== undefined && !Array.isArray(source.tools)) {
    fail("invalid_request");
  }
  const tools = Array.isArray(source.tools)
    ? source.tools.map(responsesToolToAnthropic)
    : [];
  const body: JsonObject = {
    model,
    messages,
    max_tokens:
      positiveInteger(source.max_output_tokens) ??
      positiveInteger(options.defaultMaxTokens) ??
      defaultAnthropicMaxTokens,
    stream: source.stream === true,
  };
  if (system.length > 0) body.system = system;
  if (tools.length > 0) {
    body.tools = tools;
    const choice = responsesToolChoiceToAnthropic(
      source.tool_choice,
      source.parallel_tool_calls,
    );
    if (choice) body.tool_choice = choice;
  } else if (
    source.tool_choice !== undefined &&
    source.tool_choice !== "auto" &&
    source.tool_choice !== "none"
  ) {
    fail("unsupported_tool");
  }
  for (const key of ["temperature", "top_p"] as const) {
    const value = numberValue(source[key]);
    if (value !== undefined) body[key] = value;
  }
  const stop = responsesStopSequences(source.stop);
  if (stop.length > 0) body.stop_sequences = stop;
  const outputConfig = responsesOutputConfig(source);
  if (outputConfig) body.output_config = outputConfig;
  return body;
}

function anthropicSystemText(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() ? value : undefined;
  if (!Array.isArray(value)) return undefined;
  const parts: string[] = [];
  for (const block of value) {
    if (!isRecord(block) || block.type !== "text") fail("unsupported_content");
    const text = stringValue(block.text);
    if (text === undefined) fail("invalid_request");
    if (text !== "") parts.push(text);
  }
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

function anthropicTextContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) fail("invalid_request");
  const parts: string[] = [];
  for (const block of value) {
    if (!isRecord(block) || block.type !== "text") fail("unsupported_content");
    const text = stringValue(block.text);
    if (text === undefined) fail("invalid_request");
    if (text !== "") parts.push(text);
  }
  return parts.join("\n");
}

function anthropicImageUrl(block: JsonObject): string {
  const source = isRecord(block.source) ? block.source : undefined;
  if (!source) fail("unsupported_image");
  if (source.type === "base64") {
    const mediaType = stringValue(source.media_type)?.toLowerCase();
    const data = stringValue(source.data);
    if (
      !mediaType ||
      !anthropicImageTypes.has(mediaType) ||
      !data ||
      !/^[A-Za-z0-9+/=\s]+$/u.test(data)
    ) {
      fail("unsupported_image");
    }
    return `data:${mediaType};base64,${data.replace(/\s+/gu, "")}`;
  }
  if (source.type === "url") {
    const raw = stringValue(source.url);
    if (!raw) fail("unsupported_image");
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      fail("unsupported_image");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      fail("unsupported_image");
    }
    return parsed.toString();
  }
  fail("unsupported_image");
}

function anthropicToolResultOutput(
  block: JsonObject,
): string | JsonObject[] {
  const content = block.content;
  let output: string | JsonObject[];
  if (typeof content === "string") {
    output = content;
  } else if (content === undefined || content === null) {
    output = "";
  } else if (Array.isArray(content)) {
    const parts: JsonObject[] = [];
    for (const part of content) {
      if (!isRecord(part)) fail("unsupported_content");
      if (part.type === "text") {
        const text = stringValue(part.text);
        if (text === undefined) fail("invalid_request");
        if (text !== "") parts.push({ type: "input_text", text });
        continue;
      }
      if (part.type === "image") {
        parts.push({
          type: "input_image",
          image_url: anthropicImageUrl(part),
        });
        continue;
      }
      fail("unsupported_content");
    }
    output = parts;
  } else {
    fail("unsupported_content");
  }
  if (block.is_error !== true) return output;
  if (typeof output === "string") {
    return JSON.stringify({ is_error: true, content: output });
  }
  return [{ type: "input_text", text: '{"is_error":true}' }, ...output];
}

function anthropicToolToResponses(value: unknown): JsonObject {
  if (!isRecord(value)) fail("invalid_request");
  const type = stringValue(value.type);
  if (type !== undefined && type !== "custom") fail("unsupported_tool");
  const name = requiredString(value.name, "invalid_request");
  const schema = isRecord(value.input_schema)
    ? value.input_schema
    : { type: "object", properties: {} };
  return {
    type: "function",
    name,
    ...(typeof value.description === "string"
      ? { description: value.description }
      : {}),
    parameters: schema,
    // Responses otherwise tries to make optional parameters required.
    strict: value.strict === true,
  };
}

function anthropicToolChoiceToResponses(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (!isRecord(value)) fail("unsupported_tool");
  if (value.type === "auto") return "auto";
  if (value.type === "any") return "required";
  if (value.type === "none") return "none";
  if (value.type === "tool") {
    return {
      type: "function",
      name: requiredString(value.name, "invalid_request"),
    };
  }
  fail("unsupported_tool");
}

function effortFromThinking(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  if (value.type === "adaptive") return "medium";
  if (value.type === "enabled") {
    const budget = numberValue(value.budget_tokens);
    if (budget === undefined) return "medium";
    if (budget <= 2_048) return "low";
    if (budget <= 8_192) return "medium";
    if (budget <= 16_384) return "high";
    return "xhigh";
  }
  return undefined;
}

function anthropicReasoning(source: JsonObject): JsonObject | undefined {
  const outputConfig = isRecord(source.output_config)
    ? source.output_config
    : undefined;
  const requestedEffort = stringValue(outputConfig?.effort);
  if (
    requestedEffort &&
    !["low", "medium", "high", "xhigh", "max"].includes(requestedEffort)
  ) {
    fail("unsupported_effort");
  }
  const effort = requestedEffort ?? effortFromThinking(source.thinking);
  return effort ? { effort } : undefined;
}

function anthropicOutputFormat(source: JsonObject): JsonObject | undefined {
  const outputConfig = isRecord(source.output_config)
    ? source.output_config
    : undefined;
  const format = isRecord(outputConfig?.format)
    ? outputConfig.format
    : undefined;
  if (!format) return undefined;
  if (format.type !== "json_schema" || !isRecord(format.schema)) {
    fail("unsupported_format");
  }
  return { type: "json_schema", name: "response", schema: format.schema };
}

export function anthropicMessagesRequestToResponses(
  source: JsonObject,
  options: ThinkingOptions & { includeReasoning?: boolean; omitRedundantToolContinuation?: boolean } = {},
): JsonObject {
  const model = requiredString(source.model, "invalid_request");
  const rawMessages = source.messages;
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    fail("invalid_request");
  }
  const input: JsonObject[] = [];
  const instructions = anthropicSystemText(source.system);
  const toolContinuations = options.omitRedundantToolContinuation
    ? new Map<JsonObject, JsonObject[]>()
    : undefined;

  for (const raw of rawMessages) {
    if (!isRecord(raw)) fail("invalid_request");
    const role = stringValue(raw.role);
    if (role === "system") {
      const text = anthropicTextContent(raw.content);
      if (text.trim()) input.push({ role: "system", content: text });
      continue;
    }
    if (role !== "user" && role !== "assistant") fail("unsupported_content");
    if (typeof raw.content === "string") {
      input.push({ role, content: raw.content });
      continue;
    }
    if (!Array.isArray(raw.content)) fail("invalid_request");

    if (role === "user") {
      const parts: JsonObject[] = [];
      const toolResults: JsonObject[] = [];
      for (const block of raw.content) {
        if (!isRecord(block)) fail("invalid_request");
        if (block.type === "text") {
          const text = stringValue(block.text);
          if (text === undefined) fail("invalid_request");
          parts.push({ type: "input_text", text });
          continue;
        }
        if (block.type === "image") {
          parts.push({
            type: "input_image",
            image_url: anthropicImageUrl(block),
          });
          continue;
        }
        if (block.type === "tool_result") {
          const toolUseId = requiredString(
            block.tool_use_id,
            "invalid_request",
          );
          toolResults.push({
            type: "function_call_output",
            call_id: toolUseId,
            output: anthropicToolResultOutput(block),
          });
          continue;
        }
        fail("unsupported_content");
      }
      if (toolResults.length > 0) input.push(...toolResults);
      if (parts.length > 0) {
        const message = { role: "user", content: parts };
        input.push(message);
        if (toolContinuations && toolResults.length > 0 && parts.length === 1 &&
            parts[0]?.type === "input_text" && parts[0].text === "Continue from where you left off.") {
          toolContinuations.set(message, toolResults);
        }
      }
      continue;
    }

    let textParts: JsonObject[] = [];
    const flush = (): void => {
      if (textParts.length === 0) return;
      input.push({ role: "assistant", content: textParts });
      textParts = [];
    };
    for (const block of raw.content) {
      if (!isRecord(block)) fail("invalid_request");
      if (block.type === "text") {
        const text = stringValue(block.text);
        if (text === undefined) fail("invalid_request");
        textParts.push({ type: "output_text", text });
        continue;
      }
      if (block.type === "tool_use") {
        flush();
        const callId = requiredString(block.id, "invalid_request");
        const name = requiredString(block.name, "invalid_request");
        if (!isRecord(block.input)) fail("invalid_request");
        input.push({
          type: "function_call",
          call_id: callId,
          name,
          arguments: JSON.stringify(block.input),
        });
        continue;
      }
      if (block.type === "thinking" || block.type === "redacted_thinking") {
        if (options.thinkingSignature && block.type === "thinking" &&
            block.signature === options.thinkingSignature) {
          const text = stringValue(block.thinking);
          if (text) {
            flush();
            input.push({ type: "reasoning", summary: [], content: [{ type: "reasoning_text", text }] });
          }
        }
        continue;
      }
      fail("unsupported_content");
    }
    flush();
  }
  let history = pairedToolHistory(input, input.some(item => item.type === "reasoning"));
  if (toolContinuations?.size) {
    // Paired tool results resume inference, including when replayed in later rounds.
    const included = new Set(history);
    history = history.filter(item => !toolContinuations.get(item)?.some(output => included.has(output)));
  }
  if (history.length === 0) fail("invalid_request");

  const body: JsonObject = {
    model,
    input: history,
    store: false,
    stream: source.stream === true,
  };
  if (instructions) body.instructions = instructions;
  if (
    source.max_tokens != null &&
    positiveInteger(source.max_tokens) === undefined
  ) {
    fail("invalid_request");
  }
  if (typeof source.max_tokens === "number") {
    body.max_output_tokens = source.max_tokens;
  }
  if (typeof source.temperature === "number") {
    body.temperature = source.temperature;
  }
  if (typeof source.top_p === "number") body.top_p = source.top_p;
  if (source.tools !== undefined && !Array.isArray(source.tools)) {
    fail("invalid_request");
  }
  const tools = Array.isArray(source.tools)
    ? source.tools.map(anthropicToolToResponses)
    : [];
  if (tools.length > 0) body.tools = tools;
  const choice = anthropicToolChoiceToResponses(source.tool_choice);
  if (tools.length > 0) {
    if (choice !== undefined) body.tool_choice = choice;
  } else if (choice !== undefined && choice !== "auto" && choice !== "none") {
    fail("unsupported_tool");
  }
  if (
    isRecord(source.tool_choice) &&
    source.tool_choice.disable_parallel_tool_use === true
  ) {
    body.parallel_tool_calls = false;
  }
  if (options.includeReasoning !== false) {
    const reasoning = anthropicReasoning(source);
    if (reasoning) body.reasoning = reasoning;
  }
  const format = anthropicOutputFormat(source);
  if (format) body.text = { format };
  return body;
}

function anthropicUsageFromResponses(value: unknown): JsonObject {
  const usage = isRecord(value) ? value : {};
  const details = isRecord(usage.input_tokens_details) ? usage.input_tokens_details : {};
  const cached = numberValue(details.cached_tokens) ?? 0;
  const written = numberValue(details.cache_write_tokens) ?? 0;
  // Responses counts cache reads and writes in input_tokens. Messages separates them.
  return {
    input_tokens: Math.max(0, (numberValue(usage.input_tokens) ?? 0) - cached - written),
    output_tokens: numberValue(usage.output_tokens) ?? 0,
    cache_creation_input_tokens: written,
    cache_read_input_tokens: cached,
  };
}

function responsesUsageFromAnthropic(value: unknown): JsonObject {
  const usage = isRecord(value) ? value : {};
  const cached = numberValue(usage.cache_read_input_tokens) ?? 0;
  const written = numberValue(usage.cache_creation_input_tokens) ?? 0;
  const inputTokens = (numberValue(usage.input_tokens) ?? 0) + cached + written;
  const outputTokens = numberValue(usage.output_tokens) ?? 0;
  return {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    total_tokens: inputTokens + outputTokens,
    input_tokens_details: { cached_tokens: cached, cache_write_tokens: written },
    output_tokens_details: { reasoning_tokens: 0 },
  };
}

function assertTerminalStatus(item: JsonObject): void {
  if (item.error != null ||
      (item.status != null && item.status !== "completed" && item.status !== "incomplete")) {
    fail("invalid_response");
  }
}

function uniqueCallId(value: unknown, seen: Set<string>): string {
  const id = requiredString(value, "invalid_response");
  if (seen.has(id)) fail("invalid_response");
  seen.add(id);
  return id;
}

export function responsesResponseToAnthropicMessages(
  source: JsonObject,
  fallbackModel: string,
  options: ThinkingOptions = {},
): JsonObject {
  assertTerminalStatus(source);
  if (!Array.isArray(source.output)) fail("invalid_response");
  const callIds = new Set<string>();
  const incomplete =
    source.status === "incomplete" || isRecord(source.incomplete_details) ||
    source.output.some(item => isRecord(item) && item.status === "incomplete");
  const incompleteReason = isRecord(source.incomplete_details)
    ? stringValue(source.incomplete_details.reason)
    : undefined;
  const content: JsonObject[] = [];
  for (const item of source.output) {
    if (!isRecord(item)) fail("invalid_response");
    if (item.type === "reasoning") {
      const signature = options.thinkingSignature;
      const thinking = signature ? responseThinkingText(item) : "";
      if (thinking) content.push({ type: "thinking", thinking, signature });
      continue;
    }
    if (item.type === "message") {
      const parts = Array.isArray(item.content)
        ? item.content.map((part) => {
            if (!isRecord(part)) fail("invalid_response");
            return part;
          })
        : [];
      for (const part of parts) {
        if (part.type === "output_text" || part.type === "text") {
          const text = stringValue(part.text);
          if (text !== undefined) content.push({ type: "text", text });
          continue;
        }
        if (part.type === "refusal") {
          const refusal = stringValue(part.refusal);
          if (refusal !== undefined) {
            content.push({ type: "text", text: refusal });
          }
          continue;
        }
        fail("invalid_response");
      }
      continue;
    }
    if (item.type === "function_call") {
      if (incomplete) continue;
      assertTerminalStatus(item);
      content.push({
        type: "tool_use",
        id: uniqueCallId(item.call_id ?? item.id, callIds),
        name: requiredString(item.name, "invalid_response"),
        input: argumentsObject(item.arguments, "invalid_response"),
      });
      continue;
    }
    fail("invalid_response");
  }
  if (content.length === 0) content.push({ type: "text", text: "" });

  const stopReason = incomplete
    ? incompleteReason === "content_filter"
      ? "refusal"
      : "max_tokens"
    : callIds.size
      ? "tool_use"
      : "end_turn";
  const sourceId = stringValue(source.id);
  return {
    id: sourceId?.startsWith("msg_") ? sourceId : generatedId("msg"),
    type: "message",
    role: "assistant",
    model: stringValue(source.model) ?? fallbackModel,
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: anthropicUsageFromResponses(source.usage),
  };
}

function incompleteReasonForStop(stop: string | undefined): string | undefined {
  if (stop === "max_tokens" || stop === "model_context_window_exceeded") return "max_output_tokens";
  if (stop === "refusal") return "content_filter";
  return undefined;
}

export function anthropicMessagesResponseToResponses(
  source: JsonObject,
  fallbackModel: string,
): JsonObject {
  if (!Array.isArray(source.content)) fail("invalid_response");
  const callIds = new Set<string>();
  const output: JsonObject[] = [];
  let pendingText = "";
  let outputText = "";
  const stopReason = stringValue(source.stop_reason);
  const incomplete = incompleteReasonForStop(stopReason);
  const flushText = (): void => {
    if (pendingText === "") return;
    output.push({
      id: generatedId("msg"),
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text: pendingText, annotations: [] }],
    });
    outputText += pendingText;
    pendingText = "";
  };
  for (const block of source.content) {
    if (!isRecord(block)) fail("invalid_response");
    if (block.type === "text") {
      const text = stringValue(block.text);
      if (text === undefined) fail("invalid_response");
      pendingText += text;
      continue;
    }
    if (block.type === "tool_use") {
      if (incomplete) continue;
      if (stopReason !== "tool_use") fail("invalid_response");
      flushText();
      const callId = uniqueCallId(block.id, callIds);
      const name = requiredString(block.name, "invalid_response");
      if (!isRecord(block.input)) fail("invalid_response");
      output.push({
        id: generatedId("fc"),
        type: "function_call",
        status: "completed",
        call_id: callId,
        name,
        arguments: JSON.stringify(block.input),
      });
      continue;
    }
    if (block.type === "thinking" || block.type === "redacted_thinking") {
      continue;
    }
    fail("invalid_response");
  }
  flushText();
  if (output.length === 0) {
    output.push({
      id: generatedId("msg"),
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text: "", annotations: [] }],
    });
  }
  return {
    id: generatedId("resp"),
    object: "response",
    created_at: Math.floor(Date.now() / 1_000),
    status: incomplete ? "incomplete" : "completed",
    ...(incomplete
      ? { incomplete_details: { reason: incomplete } }
      : {}),
    model: stringValue(source.model) ?? fallbackModel,
    output,
    output_text: outputText,
    usage: responsesUsageFromAnthropic(source.usage),
  };
}

type AnthropicContentState =
  | {
      kind: "text";
      outputIndex: number;
      itemId: string;
      text: string;
      done: boolean;
    }
  | {
      kind: "tool";
      outputIndex: number;
      itemId: string;
      callId: string;
      name: string;
      arguments: string;
      done: boolean;
    }
  | { kind: "ignored" };

type OutputState = Exclude<AnthropicContentState, { kind: "ignored" }>;

function responseItemForState(state: OutputState): JsonObject {
  if (state.kind === "text") {
    return {
      id: state.itemId,
      type: "message",
      status: "completed",
      role: "assistant",
      content: [
        { type: "output_text", text: state.text, annotations: [] },
      ],
    };
  }
  return {
    id: state.itemId,
    type: "function_call",
    status: "completed",
    call_id: state.callId,
    name: state.name,
    arguments: state.arguments,
  };
}

export async function* anthropicMessagesStreamToResponses(
  events: AsyncIterable<{ data: string }>,
  fallbackModel: string,
): AsyncGenerator<ResponsesStreamEvent> {
  let responseId = generatedId("resp");
  let model = fallbackModel;
  const createdAt = Math.floor(Date.now() / 1_000);
  let sequence = 0;
  let nextOutputIndex = 0;
  let started = false;
  let stopReason: string | undefined;
  let usage: JsonObject | undefined;
  const states = new Map<number, AnthropicContentState>();
  const callIds = new Set<string>();
  const pending: ResponsesStreamEvent[] = [];

  const queue = (event: string, data: JsonObject): void => {
    pending.push({
      event,
      data: { type: event, sequence_number: sequence++, ...data },
    });
  };
  const flush = function* (): Generator<ResponsesStreamEvent> {
    yield* pending;
    pending.length = 0;
  };
  const startResponse = (): void => {
    if (started) return;
    started = true;
    const response = {
      id: responseId,
      object: "response",
      created_at: createdAt,
      status: "in_progress",
      model,
      output: [],
    };
    queue("response.created", { response });
    queue("response.in_progress", { response });
  };
  const ensureText = (index: number): Extract<AnthropicContentState, { kind: "text" }> => {
    const existing = states.get(index);
    if (existing?.kind === "text" && !existing.done) return existing;
    if (existing) fail("invalid_response");
    const state: Extract<AnthropicContentState, { kind: "text" }> = {
      kind: "text",
      outputIndex: nextOutputIndex++,
      itemId: generatedId("msg"),
      text: "",
      done: false,
    };
    states.set(index, state);
    queue("response.output_item.added", {
      output_index: state.outputIndex,
      item: {
        id: state.itemId,
        type: "message",
        status: "in_progress",
        role: "assistant",
        content: [],
      },
    });
    queue("response.content_part.added", {
      item_id: state.itemId,
      output_index: state.outputIndex,
      content_index: 0,
      part: { type: "output_text", text: "", annotations: [] },
    });
    return state;
  };
  const startTool = (index: number, block: JsonObject): void => {
    if (!isRecord(block.input)) fail("invalid_response");
    const callId = uniqueCallId(block.id, callIds);
    const name = requiredString(block.name, "invalid_response");
    const state: Extract<AnthropicContentState, { kind: "tool" }> = {
      kind: "tool",
      outputIndex: nextOutputIndex++,
      itemId: generatedId("fc"),
      callId,
      name,
      arguments: "",
      done: false,
    };
    states.set(index, state);
    queue("response.output_item.added", {
      output_index: state.outputIndex,
      item: {
        id: state.itemId,
        type: "function_call",
        status: "in_progress",
        call_id: state.callId,
        name: state.name,
        arguments: "",
      },
    });
    if (Object.keys(block.input).length > 0) {
      const initial = JSON.stringify(block.input);
      state.arguments = initial;
      queue("response.function_call_arguments.delta", {
        item_id: state.itemId,
        output_index: state.outputIndex,
        delta: initial,
      });
    }
  };
  const closeState = (state: OutputState): void => {
    if (state.kind === "text") {
      if (state.done) return;
      state.done = true;
      const part = { type: "output_text", text: state.text, annotations: [] };
      queue("response.output_text.done", {
        item_id: state.itemId,
        output_index: state.outputIndex,
        content_index: 0,
        text: state.text,
      });
      queue("response.content_part.done", {
        item_id: state.itemId,
        output_index: state.outputIndex,
        content_index: 0,
        part,
      });
    } else {
      if (!state.arguments) {
        state.arguments = "{}";
        queue("response.function_call_arguments.delta", {
          item_id: state.itemId,
          output_index: state.outputIndex,
          delta: state.arguments,
        });
      }
      argumentsObject(state.arguments, "invalid_response");
      queue("response.function_call_arguments.done", {
        item_id: state.itemId,
        output_index: state.outputIndex,
        arguments: state.arguments,
      });
    }
    queue("response.output_item.done", {
      output_index: state.outputIndex,
      item: responseItemForState(state),
    });
  };
  const finish = (): void => {
    const incomplete = incompleteReasonForStop(stopReason);
    const ordered = [...states.values()].filter((state) => state.kind !== "ignored");
    if (ordered.some((state) => state.kind === "tool" && (!state.done || stopReason !== "tool_use"))) {
      queue("response.failed", {
        response: {
          id: responseId,
          status: "failed",
          error: { code: "model_provider_error" },
        },
      });
      return;
    }
    for (const state of ordered) closeState(state);
    const output = ordered.map(responseItemForState);
    if (output.length === 0) {
      const empty: Extract<AnthropicContentState, { kind: "text" }> = {
        kind: "text",
        outputIndex: nextOutputIndex++,
        itemId: generatedId("msg"),
        text: "",
        done: true,
      };
      queue("response.output_item.added", {
        output_index: empty.outputIndex,
        item: {
          id: empty.itemId,
          type: "message",
          status: "in_progress",
          role: "assistant",
          content: [],
        },
      });
      const item = responseItemForState(empty);
      queue("response.output_item.done", { output_index: empty.outputIndex, item });
      output.push(item);
    }
    const outputText = ordered
      .filter(
        (state): state is Extract<AnthropicContentState, { kind: "text" }> =>
          state.kind === "text",
      )
      .map((state) => state.text)
      .join("");
    const terminal = incomplete ? "response.incomplete" : "response.completed";
    queue(terminal, {
      response: {
        id: responseId,
        object: "response",
        created_at: createdAt,
        status: incomplete ? "incomplete" : "completed",
        ...(incomplete
          ? { incomplete_details: { reason: incomplete } }
          : {}),
        model,
        output,
        output_text: outputText,
        usage: responsesUsageFromAnthropic(usage),
      },
    });
  };

  for await (const event of events) {
    if (event.data.trim() === "[DONE]") break;
    let payload: unknown;
    try {
      payload = JSON.parse(event.data);
    } catch {
      fail("invalid_response");
    }
    if (!isRecord(payload)) fail("invalid_response");
    const type = stringValue(payload.type);
    if (type === "ping") continue;
    if (type === "message_start") {
      const message = isRecord(payload.message) ? payload.message : undefined;
      const messageId = stringValue(message?.id);
      if (messageId) responseId = messageId;
      const messageModel = stringValue(message?.model);
      if (messageModel) model = messageModel;
      if (isRecord(message?.usage)) usage = message.usage;
      startResponse();
      yield* flush();
      continue;
    }
    if (type === "error") {
      startResponse();
      queue("response.failed", {
        response: {
          id: responseId,
          status: "failed",
          error: { code: "model_provider_error" },
        },
      });
      yield* flush();
      return;
    }
    startResponse();
    if (type === "content_block_start") {
      const index = numberValue(payload.index);
      const block = isRecord(payload.content_block)
        ? payload.content_block
        : undefined;
      if (index === undefined || !block || states.has(index)) fail("invalid_response");
      const blockType = stringValue(block.type);
      if (blockType === "text") {
        const state = ensureText(index);
        const text = stringValue(block.text);
        if (text) {
          state.text += text;
          queue("response.output_text.delta", {
            item_id: state.itemId,
            output_index: state.outputIndex,
            content_index: 0,
            delta: text,
          });
        }
      } else if (blockType === "tool_use") {
        startTool(index, block);
      } else if (
        blockType === "thinking" ||
        blockType === "redacted_thinking"
      ) {
        states.set(index, { kind: "ignored" });
      } else {
        fail("unsupported_content");
      }
    } else if (type === "content_block_delta") {
      const index = numberValue(payload.index);
      const delta = isRecord(payload.delta) ? payload.delta : undefined;
      if (index === undefined || !delta) fail("invalid_response");
      const deltaType = stringValue(delta.type);
      if (deltaType === "text_delta") {
        const state = ensureText(index);
        const text = stringValue(delta.text);
        if (text === undefined) fail("invalid_response");
        if (text !== "") {
          state.text += text;
          queue("response.output_text.delta", {
            item_id: state.itemId,
            output_index: state.outputIndex,
            content_index: 0,
            delta: text,
          });
        }
      } else if (deltaType === "input_json_delta") {
        const state = states.get(index);
        if (state?.kind !== "tool" || state.done) fail("invalid_response");
        const partial = stringValue(delta.partial_json);
        if (partial === undefined) fail("invalid_response");
        if (partial !== "") {
          state.arguments += partial;
          queue("response.function_call_arguments.delta", {
            item_id: state.itemId,
            output_index: state.outputIndex,
            delta: partial,
          });
        }
      } else if (
        deltaType !== "thinking_delta" &&
        deltaType !== "signature_delta"
      ) {
        fail("unsupported_content");
      }
    } else if (type === "content_block_stop") {
      const index = numberValue(payload.index);
      if (index === undefined) fail("invalid_response");
      const state = states.get(index);
      // Only message_stop confirms the final stop reason. A closed tool block can still be truncated.
      if (state?.kind === "tool") state.done = true;
      if (state?.kind === "text") closeState(state);
    } else if (type === "message_delta") {
      const delta = isRecord(payload.delta) ? payload.delta : undefined;
      const nextStop = stringValue(delta?.stop_reason);
      if (nextStop) stopReason = nextStop;
      if (isRecord(payload.usage)) {
        usage = { ...(usage ?? {}), ...payload.usage };
      }
    } else if (type === "message_stop") {
      finish();
      yield* flush();
      return;
    } else {
      fail("invalid_response");
    }
    yield* flush();
  }
  fail("invalid_response");
}

function responseThinkingText(item: JsonObject): string {
  return Array.isArray(item.content)
    ? item.content.map(part => isRecord(part) && part.type === "reasoning_text" ? stringValue(part.text) ?? "" : "").join("")
    : "";
}

type ResponsesTextState = {
  kind: "text" | "thinking";
  value: string;
  done: boolean;
  part: number;
  offset: number;
};

type ResponsesContentState =
  | ResponsesTextState
  | { kind: "tool"; value: string; done: boolean; callId: string; name: string }
  | { kind: "ignored" };

export async function* responsesStreamToAnthropicMessages(
  events: AsyncIterable<ResponsesStreamEvent>,
  fallbackModel: string,
  options: ThinkingOptions = {},
): AsyncGenerator<AnthropicStreamEvent> {
  const { thinkingSignature } = options;
  let started = false;
  let usage: JsonObject | undefined;
  const states = new Map<number, ResponsesContentState>();
  const callIds = new Set<string>();
  let incompleteTool = false;
  let nextOutput = 0;
  let nextBlock = 0;
  let emitted: number | undefined;

  const event = (type: string, data: JsonObject): AnthropicStreamEvent =>
    ({ event: type, data: { type, ...data } });

  const ensureText = (index: number, kind: ResponsesTextState["kind"] = "text"): ResponsesTextState => {
    const existing = states.get(index);
    if (existing?.kind === kind) return existing;
    if (existing) fail("invalid_response");
    const state: ResponsesTextState = { kind, value: "", done: false, part: 0, offset: 0 };
    states.set(index, state);
    return state;
  };

  const merge = (
    state: Exclude<ResponsesContentState, { kind: "ignored" }>,
    value: string,
  ): void => {
    if (value === "" || value === state.value) return;
    if (state.done || !value.startsWith(state.value)) fail("invalid_response");
    state.value = value;
  };

  const mergeItem = (index: number, item: unknown, done: boolean): void => {
    if (!isRecord(item)) fail("invalid_response");
    const existing = states.get(index);
    if (item.type === "reasoning") {
      if (thinkingSignature) {
        const state = ensureText(index, "thinking");
        merge(state, responseThinkingText(item));
        state.done ||= done;
      } else {
        if (existing && existing.kind !== "ignored") fail("invalid_response");
        states.set(index, { kind: "ignored" });
      }
    } else if (item.type === "message") {
      const state = ensureText(index);
      if (Array.isArray(item.content)) {
        const text = item.content.map((part) => {
          if (!isRecord(part)) fail("invalid_response");
          if (part.type === "refusal") return stringValue(part.refusal) ?? "";
          if (part.type === "output_text" || part.type === "text") return stringValue(part.text) ?? "";
          fail("unsupported_content");
        });
        merge(state, text.join(""));
      }
      state.done ||= done;
    } else if (item.type === "function_call") {
      if (done) assertTerminalStatus(item);
      const callId = existing
        ? requiredString(item.call_id ?? item.id, "invalid_response")
        : uniqueCallId(item.call_id ?? item.id, callIds);
      const name = requiredString(item.name, "invalid_response");
      if (existing && (existing.kind !== "tool" || existing.callId !== callId || existing.name !== name)) {
        fail("invalid_response");
      }
      const state = existing ?? { kind: "tool", value: "", done: false, callId, name };
      if (typeof item.arguments === "string") merge(state, item.arguments);
      else if (done && !state.value) fail("invalid_response");
      state.done ||= done;
      incompleteTool ||= item.status === "incomplete";
      states.set(index, state);
    } else {
      fail("unsupported_tool");
    }
  };

  // Chat can interleave multiple calls. Messages requires one block at a time.
  function* drain(final: boolean): Generator<AnthropicStreamEvent> {
    while (true) {
      const state = states.get(nextOutput);
      if (!state) return;
      if (state.kind === "ignored") {
        nextOutput++;
        continue;
      }
      if (state.kind === "thinking" && !state.value) {
        if (!final && !state.done) return;
        nextOutput++;
        continue;
      }
      const index = nextBlock;
      if (emitted === undefined) {
        yield event("content_block_start", {
          index,
          content_block: state.kind === "tool"
            ? { type: "tool_use", id: state.callId, name: state.name, input: {} }
            : state.kind === "thinking"
              ? { type: "thinking", thinking: "", signature: "" }
              : { type: "text", text: "" },
        });
        emitted = 0;
      }
      if (state.value.length > emitted) {
        const delta = state.value.slice(emitted);
        emitted = state.value.length;
        yield event("content_block_delta", {
          index,
          delta: state.kind === "tool"
            ? { type: "input_json_delta", partial_json: delta }
            : { type: `${state.kind}_delta`, [state.kind]: delta },
        });
      }
      // The stream can still fail or be truncated after output_item.done.
      if (!final && (state.kind === "tool" || !state.done)) return;
      if (state.kind === "thinking") {
        yield event("content_block_delta", { index, delta: { type: "signature_delta", signature: thinkingSignature } });
      }
      yield event("content_block_stop", { index });
      emitted = undefined;
      nextOutput++;
      nextBlock++;
    }
  }

  for await (const { data } of events) {
    const type = requiredString(data.type, "invalid_response");
    const response = isRecord(data.response) ? data.response : undefined;
    if (isRecord(response?.usage)) usage = response.usage;
    if (!started) {
      started = true;
      yield event("message_start", {
        message: {
          id: stringValue(response?.id) ?? generatedId("msg"),
          type: "message",
          role: "assistant",
          content: [],
          model: stringValue(response?.model) ?? fallbackModel,
          stop_reason: null,
          stop_sequence: null,
          usage: anthropicUsageFromResponses(usage),
        },
      });
    }
    if (type === "response.failed" || type === "error" || response?.status === "failed") {
      yield event("error", {
        error: {
          type: "api_error",
          code: "model_provider_error",
          message: "The model provider request failed.",
        },
      });
      return;
    }
    if (type === "response.completed" || type === "response.incomplete") {
      if (!response) fail("invalid_response");
      assertTerminalStatus(response);
      const details = isRecord(response.incomplete_details) ? response.incomplete_details : undefined;
      const incomplete = type === "response.incomplete" || response.status === "incomplete" || !!details;
      if (Array.isArray(response.output)) {
        for (const [index, item] of response.output.entries()) mergeItem(index, item, true);
      }
      const tools = [...states.values()].filter((state) => state.kind === "tool");
      if (tools.length && (incomplete || incompleteTool || tools.some((state) => !state.done))) {
        yield event("error", {
          error: {
            type: "api_error",
            code: "model_provider_incomplete_tool_call",
            message: "The model response ended before the tool call completed.",
          },
        });
        return;
      }
      for (const state of tools) {
        state.value ||= "{}";
        argumentsObject(state.value, "invalid_response");
      }
      yield* drain(true);
      if (nextOutput !== states.size) fail("invalid_response");
      const stop = details?.reason === "content_filter" ? "refusal"
        : incomplete ? "max_tokens" : tools.length ? "tool_use" : "end_turn";
      yield event("message_delta", {
        delta: { stop_reason: stop, stop_sequence: null },
        usage: anthropicUsageFromResponses(usage),
      });
      yield event("message_stop", {});
      return;
    }
    const index = numberValue(data.output_index);
    if (type === "response.output_item.added" || type === "response.output_item.done") {
      if (index === undefined) fail("invalid_response");
      mergeItem(index, data.item, type === "response.output_item.done");
    } else if (type === "response.output_text.delta" || type === "response.output_text.done" ||
               type === "response.refusal.delta" || type === "response.refusal.done" ||
               (thinkingSignature && (type === "response.reasoning_text.delta" || type === "response.reasoning_text.done"))) {
      if (index === undefined) fail("invalid_response");
      const state = ensureText(index, type.startsWith("response.reasoning_text.") ? "thinking" : "text");
      const part = numberValue(data.content_index) ?? 0;
      if (state.done || part < state.part) fail("invalid_response");
      if (part !== state.part) {
        state.part = part;
        state.offset = state.value.length;
      }
      if (type.endsWith(".delta")) state.value += stringValue(data.delta) ?? fail("invalid_response");
      else {
        const text = stringValue(data.text ?? data.refusal) ?? fail("invalid_response");
        merge(state, state.value.slice(0, state.offset) + text);
      }
    } else if (type === "response.function_call_arguments.delta" || type === "response.function_call_arguments.done") {
      if (index === undefined) fail("invalid_response");
      const state = states.get(index);
      if (state?.kind !== "tool" || state.done) fail("invalid_response");
      if (type.endsWith(".delta")) state.value += stringValue(data.delta) ?? fail("invalid_response");
      else merge(state, stringValue(data.arguments) ?? fail("invalid_response"));
    }
    yield* drain(false);
  }
  fail("invalid_response");
}
