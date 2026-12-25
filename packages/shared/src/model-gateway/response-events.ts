import type { ResponsesStreamEvent } from "./chat-completions-bridge.js";

type JsonObject = Record<string, unknown>;

export function* completedResponseAsSse(result: JsonObject): Generator<ResponsesStreamEvent> {
  let sequence = 0;
  const incomplete = result.status === "incomplete";
  const output = !incomplete && Array.isArray(result.output) ? result.output : [];
  const response = {
    ...result,
    status: "in_progress",
    ...(incomplete ? { incomplete_details: null } : {}),
    output: [],
    output_text: "",
  };
  yield { event: "response.created", data: {
    type: "response.created", sequence_number: sequence++, response,
  } };
  yield { event: "response.in_progress", data: {
    type: "response.in_progress", sequence_number: sequence++, response,
  } };
  for (const [outputIndex, item] of output.entries()) {
    yield { event: "response.output_item.added", data: {
      type: "response.output_item.added",
      output_index: outputIndex,
      sequence_number: sequence++,
      item: typeof item === "object" && item !== null && !Array.isArray(item)
        ? { ...item, status: "in_progress" }
        : item,
    } };
    yield { event: "response.output_item.done", data: {
      type: "response.output_item.done", output_index: outputIndex, sequence_number: sequence++, item,
    } };
  }
  const event = incomplete ? "response.incomplete" : "response.completed";
  yield { event, data: { type: event, sequence_number: sequence, response: result } };
}
