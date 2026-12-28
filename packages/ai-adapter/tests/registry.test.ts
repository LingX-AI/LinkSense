import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";

import harnessPackage from "@ai-sdk/harness/package.json" with { type: "json" };
import acpPackage from "@ai-sdk/harness-acp/package.json" with { type: "json" };
import aiSdkPackage from "@ai-sdk/harness-ai-sdk/package.json" with { type: "json" };
import claudeCodePackage from "@ai-sdk/harness-claude-code/package.json" with { type: "json" };
import codexPackage from "@ai-sdk/harness-codex/package.json" with { type: "json" };
import piPackage from "@ai-sdk/harness-pi/package.json" with { type: "json" };
import {
  AI_HARNESS_KINDS,
  AI_HARNESS_VERSIONS,
  aiHarnessKindSchema,
  createHarness,
} from "../src/index.js";
import { aiHarnessCapabilities } from "@linksense/shared";
import { describe, expect, it } from "vitest";

describe("@linksense/ai-adapter", () => {
  it("accepts the supported installation harnesses", () => {
    expect(AI_HARNESS_KINDS).toEqual([
      "codex",
      "pi",
      "dsh",
      "claude",
      "ai-sdk",
    ]);
    for (const kind of AI_HARNESS_KINDS) {
      expect(aiHarnessKindSchema.parse(kind)).toBe(kind);
    }
    expect(aiHarnessKindSchema.safeParse("unknown").success).toBe(false);
  });

  it.each(AI_HARNESS_KINDS)("creates the %s adapter", (kind) => {
    const harness = createHarness(kind);
    expect(harness).toMatchObject({
      specificationVersion: kind === "dsh" ? "harness-v1" : "harness-v2",
      harnessId: kind === "claude" ? "claude-code" : kind,
    });
    if (harness.specificationVersion === "harness-v2") {
      const policy = aiHarnessCapabilities(kind);
      expect(harness.capabilities).toMatchObject({
        steering: policy.steer === "native",
        manualCompaction: policy.compact === "native",
      });
    }
  });

  it.each(["codex", "claude"] as const)(
    "uses the packaged %s runtime without installation in the sandbox",
    (kind) => {
      expect(createHarness(kind).bootstrap).toMatchObject({ files: [], commands: [] });
    },
  );

  it("bootstraps the locked latest DSH ACP runtime", async () => {
    const bootstrap = await createHarness("dsh").getBootstrap?.();
    const bridgePackage = bootstrap?.files.find(({ path }) =>
      path.endsWith("/package.json"),
    );
    expect(bridgePackage).toBeDefined();
    if (!bridgePackage) throw new Error("DSH bridge package is missing");
    expect(
      (
        JSON.parse(bridgePackage.content) as {
          dependencies: Record<string, string>;
        }
      ).dependencies["@deepseek-ai/dsh"],
    ).toBe(AI_HARNESS_VERSIONS.runtimes.dsh);
  });

  it("packages DSH with relay shutdown after MCP close and before awaiting the last HTTP connection", async () => {
    const bootstrap = await createHarness("dsh").getBootstrap?.();
    const bridge = bootstrap?.files.find(({ path }) => path.endsWith("/bridge.mjs"));
    if (!bridge) throw new Error("DSH bridge is missing");
    // This runs in the packaged process. The session journal has to flush
    // before releasing the private relay's reconnecting HTTP client.
    const close = bridge.content.indexOf("await mcpEndpoint?.close()");
    const stopListening = bridge.content.indexOf("closeServer({ server })", close);
    const disconnect = bridge.content.indexOf("server.closeAllConnections()", stopListening);
    expect(close).toBeGreaterThan(0);
    expect(stopListening).toBeGreaterThan(close);
    expect(disconnect).toBeGreaterThan(stopListening);
    expect(bridge.content.indexOf("await relayClosed", disconnect)).toBeGreaterThan(disconnect);
  });

  it("pins the latest verified upstream adapters and runtimes", () => {
    expect(harnessPackage.version).toBe(AI_HARNESS_VERSIONS.specification);
    expect(acpPackage.version).toBe(AI_HARNESS_VERSIONS.adapters.dsh);
    expect(aiSdkPackage.version).toBe(AI_HARNESS_VERSIONS.adapters["ai-sdk"]);
    expect(claudeCodePackage.version).toBe(AI_HARNESS_VERSIONS.adapters.claude);
    expect(codexPackage.version).toBe(AI_HARNESS_VERSIONS.adapters.codex);
    expect(piPackage.version).toBe(AI_HARNESS_VERSIONS.adapters.pi);

    expect(AI_HARNESS_VERSIONS.runtimes.codex).toBe("0.179.0");
    const sdk = findPackageJSON("@anthropic-ai/claude-agent-sdk", import.meta.url);
    if (!sdk) throw new Error("Missing Claude Agent SDK");
    expect(JSON.parse(readFileSync(sdk, "utf8"))).toMatchObject({
      version: "0.3.353",
      claudeCodeVersion: AI_HARNESS_VERSIONS.runtimes.claude,
    });
    expect(JSON.parse(readFileSync(
      new URL("../../../apps/runner/src/codex/runtime-version.json", import.meta.url),
      "utf8",
    ))).toEqual({ version: AI_HARNESS_VERSIONS.runtimes.codex });

    const dshBridgePackage = JSON.parse(
      readFileSync(
        new URL("../src/dsh-bridge/package.json", import.meta.url),
        "utf8",
      ),
    ) as { dependencies: Record<string, string> };
    expect(dshBridgePackage.dependencies["@deepseek-ai/dsh"]).toBe(
      AI_HARNESS_VERSIONS.runtimes.dsh,
    );
    expect(dshBridgePackage.dependencies["@deepseek-ai/dsh-mcp-client"]).toBe(
      AI_HARNESS_VERSIONS.runtimes.dsh,
    );
  });
});
