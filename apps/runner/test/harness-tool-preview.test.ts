import { describe, expect, it } from "vitest";
import { coreMcpServerKey } from "@linksense/shared";

import { harnessArtifactReference, harnessToolPreview } from "../src/harness/tool-preview.js";

const context = { workspace: "/work/session" };

describe("Harness tool previews", () => {
  it.each(["mcp__linksense_core__view_image", "mcp_linksense_core__view_image", "view_image"])(
    "shows %s as a redacted image preview instead of a generic tool", toolName => {
      expect(harnessToolPreview({ toolName, input: { path: "chart.png" } }, context))
        .toEqual({ type: "imageView", path: "chart.png" });
    },
  );

  it.each(["mcp__linksense_core__request_user_form", "mcp_linksense_core__request_user_form"])(
    "names %s without leaking form fields", toolName => {
      expect(harnessToolPreview({ toolName, input: { message: "private" } }, context))
        .toEqual({ type: "mcpToolCall", server: "linksense_core", tool: "request_user_form" });
    },
  );

  it("correlates native and serialized registrations, with a safe display label only", () => {
    const input = { workspace_relative_path: "private/report.pdf", display_name: "季度总结.pdf" };
    const ref = harnessArtifactReference("conversation", { toolName: "register_artifact", input }, context);
    expect(ref).toMatchObject({ key: expect.stringMatching(/^[a-f0-9]{64}$/u), display_name: "季度总结.pdf" });
    for (const toolName of ["mcp__linksense_core__register_artifact", "mcp_linksense_core__register_artifact"]) {
      expect(harnessArtifactReference("conversation", { toolName, input: JSON.stringify(input) }, context)).toEqual(ref);
      const hidden = harnessArtifactReference("conversation", {
        toolName, input: { ...input, display_name: "/private/report.pdf" },
      }, context);
      expect(hidden).toEqual({ key: ref?.key });
    }
    expect(harnessArtifactReference("conversation", { toolName: "mcp__external__register_artifact", input }, context)).toBeUndefined();
    expect(harnessArtifactReference("conversation", { toolName: "register_artifact", input: "invalid" }, context)).toBeUndefined();
  });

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
