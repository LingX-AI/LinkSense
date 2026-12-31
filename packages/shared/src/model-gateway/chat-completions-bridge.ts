import { randomBytes } from "node:crypto";
import { maxHarnessReasoningCharacters } from "../events.js";
import {
  CONTEXT_LENGTH_EXCEEDED,
  isContextLengthExceededError,
  modelGatewayErrorMessages,
  nativeProviderFailureCode,
  nativeProviderSpendLimitCode,
} from "../model-gateway-errors.js";
import { splitModelContentParts } from "../model-image-policy.js";

type JsonObject = Record<string, unknown>;

export type ResponsesStreamEvent = {
  event: string;
  data: JsonObject;
};

type IndexedOutput = {
  outputIndex: number;
  item: JsonObject;
};

type IncompleteReason = "max_output_tokens" | "content_filter";
type TerminalStatus = "completed" | "incomplete";
type ChatTerminal = "completed" | IncompleteReason;

type ToolStreamState = {
  outputIndex: number;
  itemId: string;
  callId: string;
  name: string;
  arguments: string;
  emittedArguments: number;
  added: boolean;
};

export function buildChatCompletionRequest(
  source: JsonObject,
  stream: boolean,
): JsonObject {
  const tools = Array.isArray(source.tools)
    ? source.tools.flatMap((tool) => {
        if (
          !isRecord(tool) ||
          tool.type !== "function" ||
          typeof tool.name !== "string"
        ) {
          return [];
        }
        return [
          {
            type: "function",
            function: {
              name: tool.name,
              description: stringValue(tool.description),
              parameters: isRecord(tool.parameters)
                ? tool.parameters
                : { type: "object", properties: {} },
              ...(typeof tool.strict === "boolean" ? { strict: tool.strict } : {}),
            },
          },
        ];
      })
    : [];
  const result: JsonObject = {
    model: source.model,
    messages: responsesInputToChatMessages(source),
    stream,
  };
  if (tools.length > 0) {
    result.tools = tools;
    const toolChoice = chatToolChoice(source.tool_choice);
    if (toolChoice !== undefined) result.tool_choice = toolChoice;
  }
  for (const key of [
    "temperature",
    "top_p",
    "seed",
    "presence_penalty",
    "frequency_penalty",
    "parallel_tool_calls",
  ]) {
    if (source[key] !== undefined) result[key] = source[key];
  }
  if (typeof source.max_output_tokens === "number") {
    result.max_tokens = source.max_output_tokens;
  }
  if (isRecord(source.reasoning) && typeof source.reasoning.effort === "string") {
    result.reasoning_effort = source.reasoning.effort;
  }
  if (isRecord(source.text) && isRecord(source.text.format)) {
    const { type, ...format } = source.text.format;
    result.response_format = type === "json_schema"
      ? { type, json_schema: format }
      : { type, ...format };
  }
  return result;
}

function reasoningItem(id: string, text: string, status: TerminalStatus): JsonObject {
  return { id, type: "reasoning", status, summary: [], content: [{ type: "reasoning_text", text }] };
}

export function chatCompletionToResponse(
  source: JsonObject,
  fallbackModel: string,
): JsonObject {
  const firstChoice: unknown = Array.isArray(source.choices) ? source.choices[0] : undefined;
  if (!isRecord(firstChoice) || !isRecord(firstChoice.message)) {
    throw new Error("model provider returned an invalid chat completion");
  }
  const terminal = chatTerminal(firstChoice.finish_reason) ?? "completed";
  const status = terminal === "completed" ? "completed" : "incomplete";
  const message = firstChoice.message;
  const output: JsonObject[] = [];
  if (typeof message.reasoning_content === "string" && message.reasoning_content) {
    output.push(reasoningItem(itemId("rs"), message.reasoning_content.slice(0, maxHarnessReasoningCharacters), status));
  }
  const callIds = new Set<string>();
  for (const call of chatToolCalls(message.tool_calls)) {
    output.push(chatToolCallToResponseItem(call, status, callIds));
  }
  const text = chatContentText(message.content) || stringValue(message.refusal);
  if (status === "completed" && !text && !callIds.size) {
    throw new Error("model provider returned an empty chat completion");
  }
  if (text !== "" || output.length === 0) {
    output.push(responseMessageItem(text, status));
  }
  return {
    id: responseId(),
    object: "response",
    created_at:
      typeof source.created === "number"
        ? source.created
        : Math.floor(Date.now() / 1_000),
    status,
    ...(terminal !== "completed" ? { incomplete_details: { reason: terminal } } : {}),
    model: stringValue(source.model) || fallbackModel,
    output,
    output_text: text,
    usage: normalizeUsage(source.usage),
  };
}

export async function* chatCompletionStreamToResponses(
  events: AsyncIterable<{ data: string }>,
  model: string,
  desktopProxy = false,
): AsyncGenerator<ResponsesStreamEvent> {
  const id = responseId();
  const createdAt = Math.floor(Date.now() / 1_000);
  let sequence = 0;
  let nextOutputIndex = 0;
  let textState:
    | {
        outputIndex: number;
        itemId: string;
        text: string;
      }
    | undefined;
  const toolStates = new Map<number, ToolStreamState>();
  const indexedOutput: IndexedOutput[] = [];
  let reasoning: { outputIndex: number; id: string; text: string } | undefined;
  let reasoningLength = 0;
  const reasoningEvent = (type: string, data: JsonObject): ResponsesStreamEvent => ({
    event: type, data: { type, sequence_number: sequence++, ...data },
  });
  function* closeReasoning(status: TerminalStatus): Generator<ResponsesStreamEvent> {
    if (!reasoning) return;
    const { outputIndex, id, text } = reasoning;
    reasoning = undefined;
    const item = reasoningItem(id, text, status);
    indexedOutput.push({ outputIndex, item });
    if (status === "incomplete") return;
    const location = { output_index: outputIndex, item_id: id, content_index: 0 };
    yield reasoningEvent("response.reasoning_text.done", { ...location, text });
    yield reasoningEvent("response.content_part.done", { ...location, part: { type: "reasoning_text", text } });
    yield reasoningEvent("response.output_item.done", { output_index: outputIndex, item });
  }
  let terminal: ChatTerminal | undefined;
  let usage: unknown;

  yield {
    event: "response.created",
    data: {
      type: "response.created",
      sequence_number: sequence++,
      response: inProgressResponse(id, createdAt, model),
    },
  };
  yield {
    event: "response.in_progress",
    data: {
      type: "response.in_progress",
      sequence_number: sequence++,
      response: inProgressResponse(id, createdAt, model),
    },
  };

  for await (const event of events) {
    if (event.data.trim() === "[DONE]") {
      terminal ??= "completed";
      break;
    }
    let payload: unknown;
    try {
      payload = JSON.parse(event.data);
    } catch {
      throw new Error("model provider returned malformed SSE JSON");
    }
    if (!isRecord(payload)) {
      throw new Error("model provider returned an invalid stream event");
    }
    if (isRecord(payload.error) || (desktopProxy && payload.type === "response.failed")) {
      const code = desktopProxy
        ? nativeProviderFailureCode(payload) ?? "model_provider_error"
        : isContextLengthExceededError(payload)
          ? CONTEXT_LENGTH_EXCEEDED
          : nativeProviderSpendLimitCode(payload);
      if (!code) throw new Error("model provider returned an invalid stream event");
      yield {
        event: "response.failed",
        data: {
          type: "response.failed",
          sequence_number: sequence,
          response: desktopProxy
            ? { id, status: "failed", error: { code } }
            : {
                ...inProgressResponse(id, createdAt, model),
                status: "failed",
                error: {
                  code,
                  message: code === CONTEXT_LENGTH_EXCEEDED
                    ? modelGatewayErrorMessages[code]
                    : modelGatewayErrorMessages.model_provider_rate_limited,
                },
              },
        },
      };
      return;
    }
    if (!Array.isArray(payload.choices)) {
      throw new Error("model provider returned an invalid stream event");
    }
    if (payload.usage !== undefined) usage = payload.usage;
    for (const choice of payload.choices) {
      if (!isRecord(choice)) throw new Error("model provider returned an invalid stream event");
      const finish = chatTerminal(choice.finish_reason);
      if (finish && (terminal === undefined || terminal === "completed" || finish === "content_filter")) {
        terminal = finish;
      }
      const delta = isRecord(choice.delta)
        ? choice.delta
        : isRecord(choice.message)
          ? choice.message
          : {};
      // Only explicit plain text belongs in the reasoning channel. It must
      // never become assistant output or count as a completed answer.
      const thought = typeof delta.reasoning_content === "string"
        ? delta.reasoning_content.slice(0, maxHarnessReasoningCharacters - reasoningLength) : "";
      if (thought) {
        reasoningLength += thought.length;
        if (!reasoning) {
          reasoning = { outputIndex: nextOutputIndex++, id: itemId("rs"), text: "" };
          yield reasoningEvent("response.output_item.added", {
            output_index: reasoning.outputIndex,
            item: { type: "reasoning", id: reasoning.id, status: "in_progress", content: [], summary: [] },
          });
          yield reasoningEvent("response.content_part.added", {
            output_index: reasoning.outputIndex, item_id: reasoning.id, content_index: 0,
            part: { type: "reasoning_text", text: "" },
          });
        }
        reasoning.text += thought;
        yield reasoningEvent("response.reasoning_text.delta", {
          item_id: reasoning.id, output_index: reasoning.outputIndex, content_index: 0, delta: thought,
        });
      }
      const content = chatContentText(delta.content) || stringValue(delta.refusal);
      if (reasoning && (content || (Array.isArray(delta.tool_calls) && delta.tool_calls.length))) {
        yield* closeReasoning("completed");
      }
      if (content !== "") {
        if (!textState) {
          textState = {
            outputIndex: nextOutputIndex++,
            itemId: itemId("msg"),
            text: "",
          };
          yield {
            event: "response.output_item.added",
            data: {
              type: "response.output_item.added",
              output_index: textState.outputIndex,
              sequence_number: sequence++,
              item: {
                id: textState.itemId,
                type: "message",
                status: "in_progress",
                role: "assistant",
                content: [],
              },
            },
          };
          yield {
            event: "response.content_part.added",
            data: {
              type: "response.content_part.added",
              item_id: textState.itemId,
              output_index: textState.outputIndex,
              content_index: 0,
              sequence_number: sequence++,
              part: { type: "output_text", text: "", annotations: [] },
            },
          };
        }
        textState.text += content;
        yield {
          event: "response.output_text.delta",
          data: {
            type: "response.output_text.delta",
            item_id: textState.itemId,
            output_index: textState.outputIndex,
            content_index: 0,
            sequence_number: sequence++,
            delta: content,
          },
        };
      }

      for (const rawCall of chatToolCalls(delta.tool_calls)) {
        const index =
          typeof rawCall.index === "number" && Number.isInteger(rawCall.index)
            ? rawCall.index
            : 0;
        let state = toolStates.get(index);
        if (!state) {
          state = {
            outputIndex: nextOutputIndex++,
            itemId: itemId("fc"),
            callId: "",
            name: "",
            arguments: "",
            emittedArguments: 0,
            added: false,
          };
          toolStates.set(index, state);
        }
        const callId = stringValue(rawCall.id);
        if (callId && state.callId && state.callId !== callId) {
          throw new Error("model provider changed a tool call ID");
        }
        state.callId ||= callId;
        const fn = isRecord(rawCall.function) ? rawCall.function : {};
        const name = stringValue(fn.name);
        if (name && name !== state.name) {
          if (state.added) throw new Error("model provider changed a tool name");
          state.name += name;
        }
        if (typeof fn.arguments === "string") {
          state.arguments += fn.arguments;
        } else if (isRecord(fn.arguments)) {
          state.arguments += JSON.stringify(fn.arguments);
        } else if (fn.arguments != null) {
          throw new Error("model provider returned invalid function arguments");
        }
        if (
          !state.added &&
          state.callId !== "" &&
          state.name !== "" &&
          state.arguments !== ""
        ) {
          state.added = true;
          yield {
            event: "response.output_item.added",
            data: {
              type: "response.output_item.added",
              output_index: state.outputIndex,
              sequence_number: sequence++,
              item: {
                id: state.itemId,
                type: "function_call",
                status: "in_progress",
                call_id: state.callId,
                name: state.name,
                arguments: "",
              },
            },
          };
        }
        if (
          state.added &&
          state.arguments.length > state.emittedArguments
        ) {
          const argumentDelta = state.arguments.slice(
            state.emittedArguments,
          );
          state.emittedArguments = state.arguments.length;
          yield {
            event: "response.function_call_arguments.delta",
            data: {
              type: "response.function_call_arguments.delta",
              item_id: state.itemId,
              output_index: state.outputIndex,
              sequence_number: sequence++,
              delta: argumentDelta,
            },
          };
        }
      }
    }
  }

  if (!terminal) {
    throw new Error("model provider stream closed before completion");
  }
  const incomplete = terminal !== "completed";
  if (!incomplete) {
    if (!textState && !toolStates.size) throw new Error("model provider returned an empty chat completion");
    const callIds = new Set<string>();
    for (const state of toolStates.values()) {
      assertValidFunctionCall(callIds, state.callId, state.name, state.arguments);
    }
  }
  const status = incomplete ? "incomplete" : "completed";
  yield* closeReasoning(status);
  for (const state of toolStates.values()) {
    const item = {
      id: state.itemId,
      type: "function_call",
      status,
      call_id: state.callId,
      name: state.name,
      arguments: incomplete ? state.arguments : state.arguments || "{}",
    };
    indexedOutput.push({ outputIndex: state.outputIndex, item });
    if (incomplete) continue;
    if (!state.added) {
      state.added = true;
      yield {
        event: "response.output_item.added",
        data: {
          type: "response.output_item.added",
          output_index: state.outputIndex,
          sequence_number: sequence++,
          item: {
            id: state.itemId,
            type: "function_call",
            status: "in_progress",
            call_id: state.callId,
            name: state.name,
            arguments: "",
          },
        },
      };
    }
    yield {
      event: "response.function_call_arguments.done",
      data: {
        type: "response.function_call_arguments.done",
        item_id: state.itemId,
        output_index: state.outputIndex,
        sequence_number: sequence++,
        arguments: item.arguments,
      },
    };
    yield {
      event: "response.output_item.done",
      data: {
        type: "response.output_item.done",
        output_index: state.outputIndex,
        sequence_number: sequence++,
        item,
      },
    };
  }

  if (textState) {
    const content = {
      type: "output_text",
      text: textState.text,
      annotations: [],
    };
    const item = {
      id: textState.itemId,
      type: "message",
      status,
      role: "assistant",
      content: [content],
    };
    indexedOutput.push({ outputIndex: textState.outputIndex, item });
    if (!incomplete) {
      yield {
        event: "response.output_text.done",
        data: {
          type: "response.output_text.done",
          item_id: textState.itemId,
          output_index: textState.outputIndex,
          content_index: 0,
          sequence_number: sequence++,
          text: textState.text,
        },
      };
      yield {
        event: "response.content_part.done",
        data: {
          type: "response.content_part.done",
          item_id: textState.itemId,
          output_index: textState.outputIndex,
          content_index: 0,
          sequence_number: sequence++,
          part: content,
        },
      };
      yield {
        event: "response.output_item.done",
        data: {
          type: "response.output_item.done",
          output_index: textState.outputIndex,
          sequence_number: sequence++,
          item,
        },
      };
    }
  }

  const output = indexedOutput
    .sort((left, right) => left.outputIndex - right.outputIndex)
    .map(({ item }) => item);
  const terminalEvent = incomplete ? "response.incomplete" : "response.completed";
  yield {
    event: terminalEvent,
    data: {
      type: terminalEvent,
      sequence_number: sequence,
      response: {
        id,
        object: "response",
        created_at: createdAt,
        status,
        ...(incomplete ? { incomplete_details: { reason: terminal } } : {}),
        model,
        output,
        output_text: textState?.text ?? "",
        usage: normalizeUsage(usage),
      },
    },
  };
}

function responsesInputToChatMessages(source: JsonObject): JsonObject[] {
  const messages: JsonObject[] = [];
  if (typeof source.instructions === "string" && source.instructions !== "") {
    messages.push({ role: "system", content: source.instructions });
  }
  if (typeof source.input === "string") {
    messages.push({ role: "user", content: source.input });
    return messages;
  }
  if (!Array.isArray(source.input)) {
    return messages.length > 0
      ? messages
      : [{ role: "user", content: "" }];
  }
  let pendingToolCalls: JsonObject[] = [];
  let pendingAssistantMessages: JsonObject[] = [];
  let pendingToolImageParts: JsonObject[] = [];
  let openToolCallIds = new Set<string>();
  const flushToolImages = () => {
    if (pendingToolImageParts.length === 0) return;
    messages.push({ role: "user", content: pendingToolImageParts });
    pendingToolImageParts = [];
  };
  const flushAssistant = () => {
    if (pendingToolCalls.length === 0 && pendingAssistantMessages.length === 0) return;
    flushToolImages();
    if (pendingToolCalls.length > 0) {
      // Responses emits text and calls as separate items in either order.
      // Chat Completions needs one assistant message before its tool results.
      messages.push({
        role: "assistant",
        content: pendingAssistantMessages
          .map((message) => stringValue(message.content))
          .filter((text) => text !== "")
          .join("\n\n"),
        tool_calls: pendingToolCalls,
      });
      openToolCallIds = new Set(pendingToolCalls.map((call) => stringValue(call.id)));
    } else {
      messages.push(...pendingAssistantMessages);
      openToolCallIds.clear();
    }
    pendingToolCalls = [];
    pendingAssistantMessages = [];
  };
  for (const item of source.input) {
    if (!isRecord(item)) continue;
    if (item.type === "function_call") {
      pendingToolCalls.push({
        id:
          typeof item.call_id === "string"
            ? item.call_id
            : typeof item.id === "string"
              ? item.id
              : itemId("call"),
        type: "function",
        function: {
          name: stringValue(item.name) || "unknown_tool",
          arguments:
            typeof item.arguments === "string"
              ? item.arguments
              : JSON.stringify(item.arguments ?? {}),
        },
      });
      continue;
    }
    if (item.type === "reasoning") continue;
    const role = stringValue(item.role);
    if (role === "assistant") {
      pendingAssistantMessages.push({
        role,
        content: contentText(item.content),
      });
      continue;
    }
    if (item.type === "function_call_output") {
      const callId = typeof item.call_id === "string"
        ? item.call_id
        : typeof item.id === "string" ? item.id : itemId("call");
      if (pendingToolCalls.some((call) => stringValue(call.id) === callId)) {
        flushAssistant();
      }
      // Compaction can retain a result after its call or batch boundary was
      // removed. Sending it as `tool` would make the Chat Completions history invalid.
      if (!openToolCallIds.has(callId)) continue;
      openToolCallIds.delete(callId);
      const toolOutput = splitModelContentParts(item.output);
      const imageParts = userContentForChat(toolOutput.images);
      messages.push({
        role: "tool",
        tool_call_id: callId,
        content: toolOutput.text || (Array.isArray(imageParts) ? "(see attached image)" : ""),
      });
      if (Array.isArray(imageParts)) {
        pendingToolImageParts.push(
          { type: "text", text: `Images returned by tool call ${JSON.stringify(callId)}:` },
          ...imageParts,
        );
      }
      continue;
    }
    flushAssistant();
    openToolCallIds.clear();
    if (role === "developer" || role === "system") {
      flushToolImages();
      messages.push({ role: "system", content: contentText(item.content) });
    } else if (role === "user") {
      flushToolImages();
      messages.push({
        role,
        content: userContentForChat(item.content),
      });
    }
  }
  flushAssistant();
  flushToolImages();
  return messages.length > 0
    ? messages
    : [{ role: "user", content: "" }];
}

function userContentForChat(value: unknown): string | JsonObject[] {
  if (!Array.isArray(value)) return contentText(value);
  const parts: JsonObject[] = [];
  for (const part of value) {
    if (typeof part === "string") {
      parts.push({ type: "text", text: part });
      continue;
    }
    if (!isRecord(part)) continue;
    if (
      part.type === "input_text" ||
      part.type === "output_text" ||
      part.type === "text"
    ) {
      parts.push({ type: "text", text: stringValue(part.text) });
      continue;
    }
    if (part.type === "image_url" && isRecord(part.image_url) && stringValue(part.image_url.url)) {
      parts.push(part);
      continue;
    }
    if (part.type === "input_image") {
      const url =
        stringValue(part.image_url) ||
        stringValue(part.url) ||
        stringValue(part.image);
      if (url !== "") {
        parts.push({ type: "image_url", image_url: { url } });
      }
    }
  }
  return parts.length > 0 ? parts : "";
}

function contentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) {
    if (value === undefined || value === null) return "";
    return JSON.stringify(value) ?? "";
  }
  return value
    .flatMap((part) => {
      if (typeof part === "string") return [part];
      if (
        isRecord(part) &&
        (part.type === "input_text" ||
          part.type === "output_text" ||
          part.type === "text") &&
        typeof part.text === "string"
      ) {
        return [part.text];
      }
      return [];
    })
    .join("\n");
}

function chatToolChoice(value: unknown): unknown {
  if (
    value === "auto" ||
    value === "none" ||
    value === "required"
  ) {
    return value;
  }
  if (
    isRecord(value) &&
    value.type === "function" &&
    typeof value.name === "string"
  ) {
    return {
      type: "function",
      function: { name: value.name },
    };
  }
  return undefined;
}

function chatTerminal(finishReason: unknown): ChatTerminal | undefined {
  switch (finishReason) {
    case undefined:
    case null:
    case "":
      return undefined;
    case "stop":
    case "tool_calls":
    case "function_call":
      return "completed";
    case "length":
      return "max_output_tokens";
    case "content_filter":
      return "content_filter";
    default:
      throw new Error("model provider returned an unsupported finish reason");
  }
}

function chatToolCalls(value: unknown): JsonObject[] {
  if (value == null) return [];
  if (!Array.isArray(value) || !value.every(isRecord) ||
      value.some(call => call.type != null && call.type !== "function")) {
    throw new Error("model provider returned invalid tool calls");
  }
  return value;
}

function assertValidFunctionCall(callIds: Set<string>, callId: string, name: string, args: string): void {
  if (!callId || !name || callIds.has(callId)) throw new Error("model provider returned an invalid tool call");
  callIds.add(callId);
  if (args === "") return;
  let input: unknown;
  try {
    input = JSON.parse(args);
  } catch {
    throw new Error("model provider returned invalid function arguments");
  }
  if (!isRecord(input)) throw new Error("model provider returned invalid function arguments");
}

function chatToolCallToResponseItem(source: JsonObject, status: TerminalStatus, callIds: Set<string>): JsonObject {
  const fn = isRecord(source.function) ? source.function : {};
  const callId = stringValue(source.id);
  const name = stringValue(fn.name);
  const args = typeof fn.arguments === "string"
    ? fn.arguments
    : JSON.stringify(fn.arguments ?? {});
  if (status === "completed") assertValidFunctionCall(callIds, callId, name, args);
  return {
    id: itemId("fc"),
    type: "function_call",
    status,
    call_id: callId,
    name,
    arguments: args,
  };
}

export function responseMessageItem(text: string, status: TerminalStatus): JsonObject {
  return {
    id: itemId("msg"),
    type: "message",
    status,
    role: "assistant",
    content: [{ type: "output_text", text, annotations: [] }],
  };
}

function inProgressResponse(
  id: string,
  createdAt: number,
  model: string,
): JsonObject {
  return {
    id,
    object: "response",
    created_at: createdAt,
    status: "in_progress",
    model,
    output: [],
    output_text: "",
  };
}

function normalizeUsage(value: unknown): JsonObject | null {
  if (!isRecord(value)) return null;
  const inputTokens =
    numberValue(value.input_tokens) ?? numberValue(value.prompt_tokens) ?? 0;
  const outputTokens =
    numberValue(value.output_tokens) ??
    numberValue(value.completion_tokens) ??
    0;
  const inputDetails = isRecord(value.input_tokens_details)
    ? value.input_tokens_details
    : isRecord(value.prompt_tokens_details)
      ? value.prompt_tokens_details
      : {};
  const outputDetails = isRecord(value.output_tokens_details)
    ? value.output_tokens_details
    : isRecord(value.completion_tokens_details)
      ? value.completion_tokens_details
      : {};
  return {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    total_tokens:
      numberValue(value.total_tokens) ?? inputTokens + outputTokens,
    input_tokens_details: {
      cached_tokens: numberValue(inputDetails.cached_tokens) ?? 0,
      ...(numberValue(inputDetails.cache_write_tokens) !== undefined
        ? { cache_write_tokens: inputDetails.cache_write_tokens }
        : {}),
    },
    output_tokens_details: {
      reasoning_tokens: numberValue(outputDetails.reasoning_tokens) ?? 0,
    },
  };
}

function chatContentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .flatMap((part) =>
      isRecord(part) && typeof part.text === "string" ? [part.text] : [],
    )
    .join("");
}

function responseId(): string {
  return itemId("resp");
}

function itemId(prefix: string): string {
  return `${prefix}_${randomBytes(12).toString("hex")}`;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isRecord(value: unknown): value is JsonObject {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value)
  );
}
