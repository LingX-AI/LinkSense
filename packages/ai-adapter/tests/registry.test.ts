import { readFileSync } from "node:fs";

import { findPackageJSON } from "node:module";

import harnessPackage from "@ai-sdk/harness/package.json" with { type: "json" };
import acpPackage from "@ai-sdk/harness-acp/package.json" with { type: "json" };
import codexPackage from "@ai-sdk/harness-codex/package.json" with {
  type: "json",
};
import piPackage from "@ai-sdk/harness-pi/package.json" with {
  type: "json",
};
import {
  AI_HARNESS_KINDS,
  AI_HARNESS_VERSIONS,
  aiHarnessKindSchema,
  createHarness,
} from "../src/index.js";
import { describe, expect, it } from "vitest";

describe("@linksense/ai-adapter", () => {
  it("accepts the supported installation harnesses", () => {
    expect(AI_HARNESS_KINDS).toEqual(["codex", "pi", "dsh", "claude"]);
    expect(aiHarnessKindSchema.parse("codex")).toBe("codex");
    expect(aiHarnessKindSchema.parse("pi")).toBe("pi");
    expect(aiHarnessKindSchema.parse("dsh")).toBe("dsh");
    expect(aiHarnessKindSchema.parse("claude")).toBe("claude");
    expect(aiHarnessKindSchema.safeParse("unknown").success).toBe(false);
  });

  it.each(AI_HARNESS_KINDS)("creates the %s HarnessV1 adapter", (kind) => {
    const harness = createHarness(kind);
    expect(harness).toMatchObject({
      specificationVersion: "harness-v1",
      harnessId: kind,
    });
  });

  it("bootstraps the patched latest Codex runtime", async () => {
    const bootstrap = await createHarness("codex").getBootstrap?.();
    const bridgePackage = bootstrap?.files.find(({ path }) =>
      path.endsWith("/package.json"),
    );
    expect(bridgePackage).toBeDefined();
    if (!bridgePackage) throw new Error("Codex bridge package is missing");
    expect(
      (
        JSON.parse(bridgePackage.content) as {
          dependencies: Record<string, string>;
        }
      ).dependencies["@openai/codex"],
    ).toBe(AI_HARNESS_VERSIONS.runtimes.codex);
  });

  it("ships an exact release-age exception inside the standalone Codex bootstrap", async () => {
    const recipe = await createHarness("codex").getBootstrap?.();
    const config = recipe?.files.find(({ path }) =>
      path === `${recipe.bootstrapDir}/pnpm-workspace.yaml`,
    );
    expect(config).toBeDefined();
    if (!config) throw new Error("Codex bridge workspace policy is missing");
    const version = AI_HARNESS_VERSIONS.runtimes.codex;
    expect(JSON.parse(config.content)).toEqual({
      minimumReleaseAgeExclude: [
        `@openai/codex@${version} || ${version}-darwin-arm64 || ${version}-darwin-x64 || ${version}-linux-arm64 || ${version}-linux-x64 || ${version}-win32-arm64 || ${version}-win32-x64`,
      ],
    });
  });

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

  it("pins the latest verified upstream adapters and runtimes", () => {
    const sdk = findPackageJSON("@anthropic-ai/claude-agent-sdk", import.meta.url);
    if (!sdk) throw new Error("Missing Claude Agent SDK");
    expect(JSON.parse(readFileSync(sdk, "utf8"))).toMatchObject({
      version: AI_HARNESS_VERSIONS.adapters.claude,
      claudeCodeVersion: AI_HARNESS_VERSIONS.runtimes.claude,
    });
    expect(harnessPackage.version).toBe(AI_HARNESS_VERSIONS.specification);
    expect(acpPackage.version).toBe(AI_HARNESS_VERSIONS.adapters.dsh);
    expect(codexPackage.version).toBe(AI_HARNESS_VERSIONS.adapters.codex);
    expect(piPackage.version).toBe(AI_HARNESS_VERSIONS.adapters.pi);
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
