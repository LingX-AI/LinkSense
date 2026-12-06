import type {
  MaskContext,
  PrivacyMaskHit,
  PrivacyMasker,
} from "@linksense/shared/privacy-masking-engine";
import {
  MAX_ADVANCED_PRIVACY_MASKING_HITS,
  MAX_ADVANCED_PRIVACY_MASKING_TEXT_LENGTH,
  type PrivacyMaskingLocation,
} from "@linksense/shared";

type JsonObject = Record<string, unknown>;
type WalkScope = "request" | "item" | "content" | "tool" | "data";

export type MaskRequestHit = PrivacyMaskHit & {
  location: PrivacyMaskingLocation;
};

/**
 * Structural fields a model reads as instructions about the request rather
 * than as conversation text: masking them changes the protocol or breaks a
 * tool. Their values go to the vendor unchanged.
 */
const keptKeys = new Set([
  "model",
  "type",
  "role",
  "id",
  "ids",
  "name",
  "namespace",
  "server_label",
  "server_name",
  "call_id",
  "tool_call_id",
  "item_id",
  "previous_response_id",
  "prompt_cache_key",
  "prompt_cache_retention",
  "stream",
  "store",
  "include",
  "tool_choice",
  "parallel_tool_calls",
  "temperature",
  "top_p",
  "max_output_tokens",
  "truncation",
  "background",
  "service_tier",
  "safety_identifier",
  "user",
  "client_metadata",
  "conversation",
  "status",
  "object",
  "event",
  "finish_reason",
  "stop_reason",
  "effort",
  "reasoning_effort",
  "media_type",
  "mime_type",
  "file_id",
  "encrypted_content",
  "signature",
  "thought_signature",
  "obfuscation",
  "strict",
]);

/**
 * Values defined by the agent for the vendor to read as structure: tool
 * schemas, grammars, output formats and the choice among tools. Tool-level
 * descriptions outside these structural subtrees remain maskable.
 */
const requestKeptSubtrees = new Set([
  "response_format",
  "text",
  "reasoning",
  "tool_config",
  "generation_config",
  "stream_options",
  "additional_tools",
  "tool_search_output",
  "allowed_tools",
]);

const toolKeptSubtrees = new Set(["parameters", "format", "allowed_tools"]);
const contentPartTypes = new Set([
  "computer_screenshot",
  "input_file",
  "input_image",
  "input_text",
  "image_url",
  "output_text",
  "reasoning_text",
  "summary_text",
  "text",
]);
const jsonArgumentItemTypes = new Set(["function_call", "mcp_call", "tool_search_call"]);

function isIdKey(key: string): boolean {
  return (
    key === "id" ||
    key === "ids" ||
    key.endsWith("_id") ||
    key.endsWith("_ids") ||
    key.endsWith("Id") ||
    key.endsWith("Ids")
  );
}

/**
 * Replaces free text in the request and returns the masking hits.
 * IDs, tool names, schemas and sealed values retain their protocol meaning.
 */
export function maskResponsesRequest(
  body: JsonObject,
  masker: PrivacyMasker,
): MaskRequestHit[] {
  const hits: MaskRequestHit[] = [];
  let remainingText = MAX_ADVANCED_PRIVACY_MASKING_TEXT_LENGTH;
  const deadline = performance.now() + 500;
  const mask = (
    value: string,
    context: MaskContext,
    location: PrivacyMaskingLocation,
    historyDeadline?: number,
  ) => {
    if (/^data:[^,]*;base64,[A-Za-z0-9+/]*={0,2}$/u.test(value)) {
      return value;
    }
    if (masker.hasAdvancedRules) {
      remainingText -= value.length;
      if (remainingText < 0 || performance.now() > deadline) {
        throw new Error("Advanced privacy masking request budget exceeded");
      }
    }
    const result = historyDeadline === undefined
      ? masker.maskText(value, context)
      : masker.maskHistoryText(value, historyDeadline);
    if (masker.hasAdvancedRules &&
      (hits.length + result.hits.length > MAX_ADVANCED_PRIVACY_MASKING_HITS ||
        performance.now() > deadline)) {
      throw new Error("Advanced privacy masking request budget exceeded");
    }
    if (historyDeadline !== undefined &&
      (hits.length + result.hits.length > MAX_ADVANCED_PRIVACY_MASKING_HITS ||
        performance.now() > historyDeadline)) {
      throw new Error("Privacy masking history budget exceeded");
    }
    hits.push(...result.hits.map((hit) => ({ ...hit, location })));
    return result.text;
  };
  const walk = (
    value: unknown,
    key: string,
    scope: WalkScope,
    location: PrivacyMaskingLocation,
    historyDeadline?: number,
    parent?: JsonObject,
  ): unknown => {
    if (typeof value === "string") {
      if (keepsString(scope, parent, key)) return value;
      return mask(value, "plain", location, historyDeadline);
    }
    if (Array.isArray(value)) {
      return value.map((item) =>
        walk(item, key, scope, itemLocation(item, location), historyDeadline, parent),
      );
    }
    if (value === null || typeof value !== "object") return value;
    if (keepsSubtree(scope, parent, key)) return value;
    const object = value as JsonObject;
    const hasJsonArguments = typeof object.type === "string" &&
      jsonArgumentItemTypes.has(object.type);
    return Object.fromEntries(
      Object.entries(object).map(([childKey, childValue]) => {
        if (hasJsonArguments && childKey === "arguments") {
          if (typeof childValue === "string") {
            return [childKey, mask(childValue, "embedded-json", location)];
          }
          if (childValue !== undefined) {
            const serialized = JSON.stringify(childValue);
            const masked = mask(serialized, "embedded-json", location);
            return [childKey, masked === serialized ? childValue : JSON.parse(masked)];
          }
        }
        const childLocation = object.type === "additional_tools" && childKey === "content"
          ? "instructions"
          : location;
        const childScope = childValue !== null && typeof childValue === "object"
          ? nestedScope(scope, object, childKey, childValue)
          : scope;
        return [
          childKey,
          walk(childValue, childKey, childScope, childLocation, historyDeadline, object),
        ];
      }),
    );
  };

  for (const [key, value] of Object.entries(body)) {
    const location = topLevelLocation(key);
    if (key === "input" && Array.isArray(value)) {
      body.input = value.map((item: unknown) => isAssistantMessage(item)
        ? item
        : walk(item, key, "item", itemLocation(item, location), undefined, body));
    } else {
      const scope = topLevelScope(key, value);
      body[key] = walk(value, key, scope, location, undefined, body);
    }
  }
  // Seed the registry from the request before processing restored assistant
  // text, including after a new lease resumes with the original inputs.
  if (Array.isArray(body.input)) {
    const historyDeadline = performance.now() + 500;
    body.input = body.input.map((item: unknown) =>
      isAssistantMessage(item)
        ? walk(item, "input", "item", "prompt", historyDeadline, body)
        : item,
    );
  }
  return hits;
}

function topLevelScope(key: string, value: unknown): WalkScope {
  if (key === "input" || key === "conversation") return "item";
  if (key === "tools" || key === "tool_choice") return "tool";
  if (
    requestKeptSubtrees.has(key) ||
    key === "include" ||
    key === "ids"
  ) {
    return "request";
  }
  return value !== null && typeof value === "object" ? "data" : "request";
}

function keepsString(
  scope: WalkScope,
  parent: JsonObject | undefined,
  key: string,
): boolean {
  if (scope === "data") return false;
  if (scope === "content" && !contentPartTypes.has(String(parent?.type ?? ""))) {
    return false;
  }
  if (
    (key === "url" || key === "image_url") &&
    (scope === "item" || scope === "content")
  ) {
    return parent?.type === "computer_screenshot" ||
      parent?.type === "input_image" ||
      parent?.type === "image_url";
  }
  if ((key === "url" || key === "image_url") && scope === "tool") return true;
  return keptKeys.has(key) || isIdKey(key);
}

function keepsSubtree(
  scope: WalkScope,
  parent: JsonObject | undefined,
  key: string,
): boolean {
  if (scope === "request") return requestKeptSubtrees.has(key);
  if (scope === "tool") return toolKeptSubtrees.has(key);
  return scope === "content" && parent?.type === "image_url" && key === "image_url";
}

function nestedScope(
  scope: WalkScope,
  parent: JsonObject,
  key: string,
  value: object,
): WalkScope {
  if (keepsSubtree(scope, parent, key)) return scope;
  if (scope === "request") {
    if (key === "input") return "item";
    if (key === "tools" || key === "tool_choice") return "tool";
    if (key === "conversation") return "item";
    if (key === "include" || key === "ids") return "request";
    return "data";
  }
  if (scope === "item") {
    if (key === "content" || key === "summary") return "content";
    if (key === "tools") return "tool";
    if (
      key === "output" &&
      typeof parent.type === "string" &&
      parent.type.endsWith("_call_output")
    ) {
      return Array.isArray(value) ? "content" : "data";
    }
    return "data";
  }
  if (scope === "tool" && key === "tools") return "tool";
  return "data";
}

function isAssistantMessage(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { type, role } = value as JsonObject;
  return role === "assistant" && (type === "message" || type === undefined);
}

function topLevelLocation(key: string): PrivacyMaskingLocation {
  if (key === "instructions") return "instructions";
  if (key === "tools") return "tools";
  if (key === "input") return "prompt";
  return "other";
}

/** An input item says where its text belongs; everything else inherits. */
function itemLocation(
  item: unknown,
  inherited: PrivacyMaskingLocation,
): PrivacyMaskingLocation {
  if (typeof item !== "object" || item === null || Array.isArray(item)) {
    return inherited;
  }
  const { type, role } = item as JsonObject;
  if (typeof type === "string") {
    if (type.endsWith("_call")) return "tool_arguments";
    if (type.endsWith("_call_output") || type === "tool_search_output") return "tool_output";
    if (type === "additional_tools") return "tools";
  }
  if (type === "message" || (type === undefined && typeof role === "string")) {
    return role === "system" || role === "developer"
      ? "instructions"
      : "prompt";
  }
  return inherited;
}
