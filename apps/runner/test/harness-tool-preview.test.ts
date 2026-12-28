import { describe, expect, it } from "vitest";
import { coreMcpServerKey } from "@linksense/shared";

import { harnessToolPreview } from "../src/harness/tool-preview.js";

const context = { workspace: "/work/session" };

describe("Harness tool previews", () => {
  it("prefers the SDK canonical tool and applies native command redaction", () => {
    const preview = harnessToolPreview({
      toolName: "shell",
      toolMetadata: { canonicalTool: { kind: "shell", command: "pnpm test --token=private-value /work/session/demo" } },
      input: { command: "private wrapper", extra: "private input" },
    }, context);
    expect(preview).toMatchObject({
      type: "commandExecution", command: expect.stringContaining("pnpm test"),
    });
    expect(JSON.stringify(preview)).not.toMatch(/private|\/work\/session/u);
  });

  it("selects only path and change kind from the Codex patch, never the diff", () => {
    const preview = harnessToolPreview({
      toolName: "apply_patch",
      input: { changes: [
        { kind: { type: "add" }, path: "/work/session/report.html", diff: "private contents" },
        { kind: { type: "delete" }, path: "notes.md" },
      ] },
    }, context);
    expect(preview).toMatchObject({
      type: "fileChange",
      changes: [
        { kind: { type: "add" }, path: expect.stringContaining("report.html") },
        { kind: { type: "delete" }, path: "notes.md" },
      ],
    });
    expect(JSON.stringify(preview)).not.toMatch(/private|\/work\/session/u);
  });

  it.each([
    { toolName: "Read", input: { file_path: "guide.md" } },
    { toolName: "read", input: { path: "guide.md" } },
    { toolName: "file_read", input: '{"filePath":"guide.md"}' },
    { toolName: "other", toolMetadata: { canonicalTool: { kind: "readFile", filePath: "guide.md" } } },
  ])("uses the native read action for $toolName", (part) => {
    expect(harnessToolPreview(part, context)).toEqual({
      type: "commandExecution", commandActions: [{ type: "read", path: "guide.md" }],
    });
  });

  it("keeps web queries separate from workspace searches, and names MCP tools without their arguments", () => {
    expect(harnessToolPreview({ toolName: "WebSearch", input: { query: "release notes" } }, context))
      .toEqual({ type: "webSearch", query: "release notes" });
    expect(harnessToolPreview({ toolName: "Grep", input: { pattern: "module" } }, context))
      .toEqual({ type: "commandExecution", commandActions: [{ type: "search", query: "module" }] });
    expect(harnessToolPreview({
      toolName: "mcp__" + coreMcpServerKey + "__search_knowledge_base", input: { query: "private" },
    }, context)).toEqual({ type: "mcpToolCall", server: coreMcpServerKey, tool: "search_knowledge_base" });
    expect(harnessToolPreview({ toolName: "custom", input: { command: "private" } }, context)).toBeUndefined();
    expect(harnessToolPreview({ toolName: "bash", input: "{bad" }, context)).toBeUndefined();
  });
});
