import { toolActivityKind } from "@linksense/ai-adapter/harness-events";
import {
  harnessToolPreviewSchema,
  runnerCodexPreviewLimits,
  type HarnessToolPreview,
} from "@linksense/shared";
import { z } from "zod";

import {
  sanitizeCommandPreview,
  sanitizePathPreview,
  sanitizeTextPreview,
  type CodexEventPreviewContext,
} from "../codex/event-mapper.js";

type ToolCall = { toolName: string; input?: unknown; toolMetadata?: unknown };
const fields = z.object({
  kind: z.unknown(), command: z.unknown(), cmd: z.unknown(), path: z.unknown(), filePath: z.unknown(),
  file_path: z.unknown(), filePaths: z.unknown(), dirPath: z.unknown(), changes: z.unknown(),
  query: z.unknown(), pattern: z.unknown(),
}).partial();
const metadata = z.object({ canonicalTool: fields });
const patchChange = z.object({
  path: z.string(),
  kind: z.object({ type: z.enum(["add", "delete", "update"]) }),
});
const mcpName = /^mcp__([\w.-]+?)__([\w.-]+)$/u;

function toolInput(input: unknown): z.infer<typeof fields> {
  // ACP sends JSON text. The AI SDK stream already has a parsed input.
  if (typeof input === "string") {
    if (input.length > 256 * 1024) return {};
    try {
      input = JSON.parse(input);
    } catch {
      return {};
    }
  }
  return fields.safeParse(input).data ?? {};
}

function projectPreview(part: ToolCall, context: CodexEventPreviewContext): HarnessToolPreview | undefined {
  const mcp = mcpName.exec(part.toolName);
  if (mcp) {
    const server = sanitizeTextPreview(mcp[1], 240, context);
    const tool = sanitizeTextPreview(mcp[2], 240, context);
    return server && tool ? { type: "mcpToolCall", server, tool } : undefined;
  }
  // Prefer normalized SDK fields across harnesses. Never copy an argument
  // object, patch body, model output, or process environment into a preview.
  const canonical = metadata.safeParse(part.toolMetadata).data?.canonicalTool;
  const name = typeof canonical?.kind === "string" ? canonical.kind : part.toolName;
  const input = toolInput(part.input);
  const args = canonical?.kind ? canonical : input;
  const kind = toolActivityKind(name);
  const path = (value: unknown) => sanitizePathPreview(value, context);
  const query = (value: unknown) => sanitizeTextPreview(value, runnerCodexPreviewLimits.queryCharacters, context);
  if (kind === "command") {
    const command = sanitizeCommandPreview(args.command ?? args.cmd, context);
    if (!command) return;
    return { type: "commandExecution", command, commandActions: [] };
  }
  if (name === "view_image" || name === "viewImage") {
    const image = path(args.path ?? args.filePath);
    if (image) return { type: "imageView", path: image };
  }
  if (kind === "read") {
    const directory = name === "listDirectory" || name === "ls";
    const file = path(args.filePath ?? args.path ?? args.file_path ?? args.dirPath);
    if (!file) return;
    return { type: "commandExecution", commandActions: [{ type: directory ? "listFiles" : "read", path: file }] };
  }
  if (kind === "search") {
    const term = query(args.query ?? args.pattern);
    if (!term) return;
    if (["webSearch", "WebSearch", "search_web", "web_search"].includes(name)) return { type: "webSearch", query: term };
    return { type: "commandExecution", commandActions: [{ type: "search", query: term }] };
  }
  if (kind === "write") {
    const changes: Extract<HarnessToolPreview, { type: "fileChange" }>["changes"] = [];
    if (Array.isArray(input.changes)) {
      for (const raw of input.changes.slice(0, runnerCodexPreviewLimits.fileChanges)) {
        const change = patchChange.safeParse(raw).data;
        const file = change && path(change.path);
        if (change && file) changes.push({ kind: change.kind, path: file });
      }
    }
    if (!changes.length) {
      const targets = Array.isArray(args.filePaths) ? args.filePaths : [args.filePath ?? args.path ?? args.file_path];
      for (const target of targets.slice(0, runnerCodexPreviewLimits.fileChanges)) {
        const file = path(target);
        if (file) changes.push({ kind: { type: name === "deleteFile" ? "delete" : "update" }, path: file });
      }
    }
    if (changes.length) return { type: "fileChange", changes };
  }
}

/** Unusable preview metadata must not interrupt a real tool execution. */
export function harnessToolPreview(part: ToolCall, context: CodexEventPreviewContext): HarnessToolPreview | undefined {
  const preview = projectPreview(part, context);
  return preview && harnessToolPreviewSchema.safeParse(preview).data;
}
