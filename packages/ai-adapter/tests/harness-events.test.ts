import { APICallError } from "@ai-sdk/provider";
import { describe, expect, it } from "vitest";
import { harnessModelFailure, harnessToolOutcome } from "../src/harness-events.js";

describe("Harness V2 event mapping", () => {
  it("settles only final tool events", () => {
    expect(harnessToolOutcome({ type: "tool-result", preliminary: true })).toBeUndefined();
    expect(harnessToolOutcome({ type: "tool-result" })).toBe("completed");
    expect(harnessToolOutcome({ type: "tool-error" })).toBe("failed");
    expect(harnessToolOutcome({ type: "tool-output-denied" })).toBe("denied");
  });

  it("uses the Codex shell exit code without treating arbitrary tool data as process status", () => {
    const result = { type: "tool-result" as const, toolName: "shell", output: { exitCode: 7, output: "private" } };
    expect(harnessToolOutcome(result)).toBe("failed");
    expect(harnessToolOutcome({ ...result, preliminary: true })).toBeUndefined();
    expect(harnessToolOutcome({ ...result, output: { exitCode: 0 } })).toBe("completed");
    expect(harnessToolOutcome({ ...result, toolName: "unrelated" })).toBe("completed");
    expect(harnessToolOutcome({ ...result, toolName: "mcp__linksense_core__generate_image", output: { isError: true } })).toBe("failed");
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
