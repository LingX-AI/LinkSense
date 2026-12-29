import { APICallError } from "@ai-sdk/provider";
import {
  browserUseToolName,
  coreMcpServerKey,
  modelGatewayErrorMessages,
  modelGatewayFailureCode,
  modelGatewayFailureCodeSchema,
  type ArtifactFailureReason,
  type HarnessToolActivity,
  type HarnessToolOutcome,
  type ModelGatewayFailureCode,
} from "@linksense/shared";
import { z } from "zod";

// Only the native summary channel may label a turn with reasoning hidden.
// Never copy arbitrary provider metadata (signatures, IDs, etc.) into events.
export function isCodexReasoningSummary(metadata: unknown): boolean {
  return typeof metadata === "object" && metadata !== null && "codex" in metadata &&
    typeof metadata.codex === "object" && metadata.codex !== null &&
    "reasoningSummary" in metadata.codex && metadata.codex.reasoningSummary === true;
}

const toolActivityKinds = new Map<string, HarnessToolActivity>([
  ["shell", "command"],
  ["shell_command", "command"],
  ["exec_command", "command"],
  ["command", "command"],
  ["file_read", "read"],
  ["read_file", "read"],
  ["file_write", "write"],
  ["write_file", "write"],
  ["file_edit", "write"],
  ["web_search", "search"],
  ["WebSearch", "search"],
  ["webSearch", "search"],
  ["search", "search"],
  ["search_web", "search"],
  ["search_knowledge_base", "knowledge"],
  ["list_knowledge_documents", "knowledge"],
  ["get_knowledge_document_markdown", "knowledge"],
  ["get_knowledge_document_download_url", "knowledge"],
  ["register_artifact", "artifact"],
  ["generate_image", "image"],
  [browserUseToolName, "browser"],
  ["bash", "command"],
  ["Bash", "command"],
  ["view_image", "read"],
  ["read", "read"],
  ["Read", "read"],
  ["readFile", "read"],
  ["write", "write"],
  ["Write", "write"],
  ["writeFile", "write"],
  ["edit", "write"],
  ["Edit", "write"],
  ["editFile", "write"],
  ["apply_patch", "write"],
  ["patchFiles", "write"],
  ["deleteFile", "write"],
  ["grep", "search"],
  ["Grep", "search"],
  ["glob", "search"],
  ["Glob", "search"],
  ["find", "search"],
  ["ls", "read"],
  ["listDirectory", "read"],
]);

/** Use exact built-in and core tool names. Never forward arguments or paths. */
export function toolActivityKind(toolName: string): HarnessToolActivity {
  const prefix = `mcp__${coreMcpServerKey}__`;
  const sdkPrefix = `mcp_${coreMcpServerKey}__`;
  const name = toolName.startsWith(prefix) ? toolName.slice(prefix.length)
    : toolName.startsWith(sdkPrefix) ? toolName.slice(sdkPrefix.length) : toolName;
  return toolActivityKinds.get(name) ?? "other";
}

const toolErrorEnvelope = z.object({
  code: z.string().optional(), message: z.string().optional(), value: z.unknown().optional(),
  text: z.string().optional(), content: z.unknown().optional(),
});

/** Only a known code from a structured tool error can become a public hint. */
export function artifactFailureReason(toolName: string, output: unknown): ArtifactFailureReason | undefined {
  const activity = toolActivityKind(toolName);
  if (activity !== "artifact" && activity !== "image") return;
  let current = output;
  for (let depth = 0; depth < 6; depth++) {
    if (typeof current === "string") {
      if (current.length > 4096) return;
      try { current = JSON.parse(current); } catch { return; }
      continue;
    }
    if (Array.isArray(current)) {
      current = current[0];
      continue;
    }
    const envelope = toolErrorEnvelope.safeParse(current).data;
    if (!envelope) return;
    if (envelope.code && activity === "image") {
      return envelope.code === "IMAGE_GENERATION_ARTIFACT_REGISTRATION_FAILED" ? "registration" : undefined;
    }
    switch (envelope.code) {
      case "ARTIFACT_NOT_FOUND": return "missing";
      case "WEB_SITE_BUNDLE_INVALID":
      case "WEB_SITE_RESOURCES_MISSING": return "resources";
      case "ARTIFACT_REGISTRATION_INVALID": return "invalid";
      case "FILE_SERVICE_FORBIDDEN": return "permission";
      case "FILE_LIMIT_EXCEEDED": return "size";
      case "FILE_SERVICE_TURN_INACTIVE":
      case "ARTIFACT_REGISTRATION_BUSY":
      case "ARTIFACT_REGISTRATION_UNAVAILABLE": return "unavailable";
      case "ARTIFACT_REGISTRATION_FAILED": return "registration";
    }
    current = envelope.content ?? envelope.text ?? envelope.value ?? envelope.message;
  }
  return undefined;
}

const exitStatus = z.object({ exitCode: z.number().int() });
const mcpFailure = z.object({ isError: z.literal(true) });

const imageReference = z.object({ file_id: z.uuid() });
const imageResult = z.object({ content: z.array(z.unknown()) });
const imageText = z.object({ text: z.string().max(256) });

function previewFileId(output: unknown): string | undefined {
  const part = imageResult.safeParse(output).data?.content[0] ?? (Array.isArray(output) ? output[0] : output);
  const content = z.object({ type: z.literal("content"), content: imageText }).safeParse(part).data?.content;
  const text = content?.text ?? imageText.safeParse(part).data?.text ?? part;
  if (typeof text !== "string") return imageReference.safeParse(text).data?.file_id;
  if (text.length > 256) return;
  try {
    return imageReference.safeParse(JSON.parse(text)).data?.file_id;
  } catch {
    return;
  }
}

/** Preliminary results are previews. Only a final result settles a tool call. */
export function harnessToolResult(
  part:
    | { type: "tool-result"; preliminary?: boolean | undefined; toolName?: string; output?: unknown }
    | { type: "tool-error"; toolName?: string; error?: unknown }
    | { type: "tool-output-denied" },
): { outcome: HarnessToolOutcome; artifactFailure?: ArtifactFailureReason; imageFileId?: string } | undefined {
  if (part.type === "tool-output-denied") return { outcome: "denied" };
  if (part.type === "tool-result" && part.preliminary) return;
  const name = part.toolName ?? "";
  const activity = toolActivityKind(name);
  const output = part.type === "tool-error" ? part.error : part.output;
  if (activity === "artifact" || activity === "image") {
    const failure = artifactFailureReason(name, output);
    if (failure) return { outcome: "failed", artifactFailure: failure };
  }
  if (part.type === "tool-error" ||
      ((name.startsWith("mcp_") || activity === "artifact" || activity === "image") && mcpFailure.safeParse(output).success)) {
    return { outcome: "failed" };
  }
  if (name === `mcp__${coreMcpServerKey}__view_image` || name === `mcp_${coreMcpServerKey}__view_image`) {
    const imageFileId = previewFileId(output);
    if (imageFileId) return { outcome: "completed", imageFileId };
  }
  // Codex reports nonzero shell exits as results, with a raw exitCode.
  if (activity === "command") {
    const status = exitStatus.safeParse(output);
    if (status.success && status.data.exitCode !== 0) return { outcome: "failed" };
  }
  return { outcome: "completed" };
}

const gatewayErrorSchema = z.object({ error: z.object({ code: modelGatewayFailureCodeSchema }) });
const failureSchema = z.object({ code: z.unknown().optional(), message: z.unknown().optional(), cause: z.unknown().optional() });

function gatewayCode(value: unknown): ModelGatewayFailureCode | undefined {
  return gatewayErrorSchema.safeParse(value).data?.error.code;
}

/** The SDK can serialize a terminal error down to its message. Never forward that message. */
function fromGatewayMessage(message: string): ModelGatewayFailureCode | undefined {
  if (message.length > 8_192) return;
  const start = message.indexOf("{");
  if (start >= 0) {
    try {
      const code = gatewayCode(JSON.parse(message.slice(start)));
      if (code) return code;
    } catch {
      // A truncated gateway body may still have the native HTTP status prefix.
    }
  }
  const status = /^(?:unexpected status |exceeded retry limit, last status: )([45]\d{2})\b/iu.exec(message);
  for (const [code, text] of Object.entries(modelGatewayErrorMessages)) {
    if (message === text || (status && code !== "model_provider_error" && message.includes(`: ${text}`))) {
      return modelGatewayFailureCodeSchema.parse(code);
    }
  }
  return status ? modelGatewayFailureCode(Number(status[1])) : undefined;
}

export function harnessModelFailure(error: unknown): ModelGatewayFailureCode | undefined {
  let current = error;
  for (let depth = 0; depth < 4; depth++) {
    if (typeof current === "string") return fromGatewayMessage(current);
    const failure = failureSchema.safeParse(current).data;
    if (!failure) return;
    const code = gatewayCode(current) ?? modelGatewayFailureCodeSchema.safeParse(failure.code).data;
    if (code) return code;
    if (APICallError.isInstance(current)) {
      const parsed = gatewayCode(current.data) ?? (current.responseBody && fromGatewayMessage(current.responseBody));
      if (parsed) return parsed;
      if (current.statusCode && current.statusCode >= 400 && current.statusCode < 600) {
        return modelGatewayFailureCode(current.statusCode);
      }
    }
    if (typeof failure.message === "string") {
      const known = fromGatewayMessage(failure.message);
      if (known) return known;
    }
    current = failure.cause;
  }
  return undefined;
}
