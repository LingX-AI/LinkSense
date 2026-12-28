import { APICallError } from "@ai-sdk/provider";
import {
  browserUseToolName,
  coreMcpServerKey,
  harnessToolActivityKind,
  modelGatewayErrorMessages,
  modelGatewayFailureCode,
  modelGatewayFailureCodeSchema,
  type HarnessToolActivity,
  type HarnessToolOutcome,
  type ModelGatewayFailureCode,
} from "@linksense/shared";
import { z } from "zod";

const toolActivityKinds = new Map<string, HarnessToolActivity>([
  ["shell_command", "command"],
  ["exec_command", "command"],
  ["command", "command"],
  ["file_read", "read"],
  ["read_file", "read"],
  ["file_write", "write"],
  ["write_file", "write"],
  ["file_edit", "write"],
  ["web_search", "search"],
  ["search", "search"],
  ["search_web", "search"],
  ["search_knowledge_base", "knowledge"],
  ["list_knowledge_documents", "knowledge"],
  ["get_knowledge_document_markdown", "knowledge"],
  ["get_knowledge_document_download_url", "knowledge"],
  ["register_artifact", "artifact"],
  ["generate_image", "image"],
  [browserUseToolName, "browser"],
]);

/** Use builtin metadata and known tool names. Never forward arguments or paths. */
export function toolActivityKind(toolName: string, canonicalKind?: string): HarnessToolActivity {
  const prefix = `mcp__${coreMcpServerKey}__`;
  const name = toolName.startsWith(prefix) ? toolName.slice(prefix.length) : toolName;
  const kind = harnessToolActivityKind(name, canonicalKind);
  return kind === "other" ? toolActivityKinds.get(name) ?? kind : kind;
}

const exitStatus = z.object({ exitCode: z.number().int() });
const mcpFailure = z.object({ isError: z.literal(true) });

/** Preliminary results are previews. Only a final result settles a tool call. */
export function harnessToolOutcome(
  part:
    | { type: "tool-result"; preliminary?: boolean | undefined; toolName?: string; output?: unknown }
    | { type: "tool-error" | "tool-output-denied" },
): HarnessToolOutcome | undefined {
  switch (part.type) {
    case "tool-result": {
      if (part.preliminary) return undefined;
      // Codex reports nonzero shell exits as results, with a raw exitCode.
      if (part.toolName && toolActivityKind(part.toolName) === "command") {
        const status = exitStatus.safeParse(part.output);
        if (status.success && status.data.exitCode !== 0) return "failed";
      }
      if (part.toolName?.startsWith("mcp__") && mcpFailure.safeParse(part.output).success) return "failed";
      return "completed";
    }
    case "tool-error": return "failed";
    case "tool-output-denied": return "denied";
  }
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
