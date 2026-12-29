import { APICallError } from "@ai-sdk/provider";
import { modelGatewayErrorMessages } from "@linksense/shared";
import { describe, expect, it } from "vitest";
import { artifactFailureReason, harnessModelFailure, harnessToolResult } from "../src/harness-events.js";

it("projects only the private preview ID of approved image tools", () => {
  const id = "40000000-0000-4000-8000-000000000001";
  const output = { content: [{ type: "text", text: JSON.stringify({ file_id: id }) }, { type: "image", data: "private" }] };
  for (const toolName of ["mcp__linksense_core__view_image", "mcp_linksense_core__view_image"]) {
    expect(harnessToolResult({ type: "tool-result", toolName, output })).toEqual({ outcome: "completed", imageFileId: id });
    const acp = output.content.map(content => ({ type: "content", content }));
    expect(harnessToolResult({ type: "tool-result", toolName, output: acp })).toEqual({ outcome: "completed", imageFileId: id });
  }
  expect(harnessToolResult({ type: "tool-result", toolName: "mcp__other__view_image", output })).toEqual({ outcome: "completed" });
});

it("recognizes only safe artifact failures from MCP, SDK and ACP results", () => {
  const name = "mcp__linksense_core__register_artifact";
  const text = JSON.stringify({ code: "WEB_SITE_RESOURCES_MISSING", retryable: false, message: "private path" });
  expect(harnessToolResult({ type: "tool-result", toolName: name, output: text })).toEqual({ outcome: "failed", artifactFailure: "resources" });
  expect(harnessToolResult({ type: "tool-result", toolName: "mcp__external__register_artifact", output: text })).toEqual({ outcome: "completed" });
  expect(artifactFailureReason(name, { content: [{ type: "text", text }] })).toBe("resources");
  expect(artifactFailureReason(name, new Error(text))).toBe("resources");
  expect(artifactFailureReason(name, { type: "error-text", value: text })).toBe("resources");
  expect(artifactFailureReason(name, { code: "FILE_SERVICE_FORBIDDEN" })).toBe("permission");
  expect(artifactFailureReason(name, { code: "FILE_LIMIT_EXCEEDED" })).toBe("size");
  expect(artifactFailureReason(name, "private path FILE_LIMIT_EXCEEDED")).toBeUndefined();
  expect(artifactFailureReason("mcp__external__register_artifact", text)).toBeUndefined();
  expect(artifactFailureReason("mcp__linksense_core__generate_image", { code: "IMAGE_GENERATION_ARTIFACT_REGISTRATION_FAILED" })).toBe("registration");
});

describe("Harness V2 event mapping", () => {
  it("distinguishes local context budgeting from provider overflow across SDK error envelopes", () => {
    const local = { code: "context_length_exceeded", message: modelGatewayErrorMessages.model_request_context_exceeded };
    for (const error of [local, { error: local }, { response: { error: local } }, new Error(local.message),
      new Error("unexpected status 400 Bad Request: " + JSON.stringify({ error: local }))]) {
      expect(harnessModelFailure(error)).toBe("model_request_context_exceeded");
    }
    expect(harnessModelFailure({ error: { code: local.code, message: "private provider message" } })).toBe("context_length_exceeded");
    expect(harnessModelFailure({ codexErrorInfo: "contextWindowExceeded" })).toBe("context_length_exceeded");
  });

  it("settles only final tool events", () => {
    expect(harnessToolResult({ type: "tool-result", preliminary: true })).toBeUndefined();
    expect(harnessToolResult({ type: "tool-result" })).toEqual({ outcome: "completed" });
    expect(harnessToolResult({ type: "tool-error" })).toEqual({ outcome: "failed" });
    expect(harnessToolResult({ type: "tool-output-denied" })).toEqual({ outcome: "denied" });
  });

  it("uses the Codex shell exit code without treating arbitrary tool data as process status", () => {
    const result = { type: "tool-result" as const, toolName: "shell", output: { exitCode: 7, output: "private" } };
    expect(harnessToolResult(result)).toEqual({ outcome: "failed" });
    expect(harnessToolResult({ ...result, preliminary: true })).toBeUndefined();
    expect(harnessToolResult({ ...result, output: { exitCode: 0 } })).toEqual({ outcome: "completed" });
    expect(harnessToolResult({ ...result, toolName: "unrelated" })).toEqual({ outcome: "completed" });
    expect(harnessToolResult({ ...result, toolName: "mcp__linksense_core__generate_image", output: { isError: true } })).toEqual({ outcome: "failed" });
  });

  it.each([
    [400, "model_provider_invalid_request"],
    [401, "model_provider_authentication_failed"],
    [429, "model_provider_rate_limited"],
    [502, "model_provider_unavailable"],
    [504, "model_provider_timeout"],
  ] as const)("identifies provider status %s without forwarding the body", (statusCode, expected) => {
    const cause = new APICallError({ message: "private", url: "https://example.invalid", requestBodyValues: {}, statusCode });
    expect(harnessModelFailure(new Error("failed", { cause }))).toBe(expected);
    expect(harnessModelFailure(new Error("unexpected status " + statusCode + " from model"))).toBe(expected);
  });

  it("prefers explicit gateway codes over HTTP status and handles wrapped or serialized SDK errors", () => {
    const body = { error: { code: "model_provider_timeout", message: "private" } };
    expect(harnessModelFailure({ message: "unexpected status 502 Bad Gateway: " + JSON.stringify(body) })).toBe("model_provider_timeout");
    expect(harnessModelFailure({ cause: body })).toBe("model_provider_timeout");
    expect(harnessModelFailure({ message: "The model provider rate or usage limit was reached." })).toBe("model_provider_rate_limited");
    expect(harnessModelFailure({ code: "model_provider_unavailable" })).toBe("model_provider_unavailable");
  });

  it("recognizes the pinned Codex retry limit and a gateway timeout returned with HTTP 502", () => {
    expect(harnessModelFailure(new Error("exceeded retry limit, last status: 429 Too Many Requests. Try again later.")))
      .toBe("model_provider_rate_limited");
    expect(harnessModelFailure(new Error("unexpected status 502 Bad Gateway: The model provider request timed out., url: https://example.invalid")))
      .toBe("model_provider_timeout");
  });

  it("never classifies unrelated errors, non-model HTTP responses or raw data as model failures", () => {
    const circular = { cause: {} };
    circular.cause = circular;
    for (const error of [null, circular, { statusCode: 502 }, new Error("tool exited with 400"), { code: "constructor" },
      { message: "provider returned private content" }, { error: { code: "unknown" } }, "secret"]) {
      expect(harnessModelFailure(error)).toBeUndefined();
    }
  });
});
