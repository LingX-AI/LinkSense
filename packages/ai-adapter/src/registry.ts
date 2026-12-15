import {
  createCodex as createVercelCodex,
  type CodexHarnessSettings,
} from "@ai-sdk/harness-codex";
import {
  createPi as createVercelPi,
  type PiHarnessSettings,
} from "@ai-sdk/harness-pi";
import type { AiHarnessKind } from "@linksense/shared";

import { createClaude, type ClaudeHarnessSettings } from "./claude-session.js";
import { createDsh, type DshHarnessSettings } from "./dsh.js";
import { AI_HARNESS_VERSIONS } from "./versions.js";

type CodexHarness = ReturnType<typeof createVercelCodex>;
type PiHarness = ReturnType<typeof createVercelPi>;
type DshHarness = ReturnType<typeof createDsh>;

export type AiHarness = CodexHarness | PiHarness | DshHarness | ReturnType<typeof createClaude>;

export type AiHarnessSettings = {
  codex: CodexHarnessSettings;
  pi: PiHarnessSettings;
  dsh: DshHarnessSettings;
  claude: ClaudeHarnessSettings;
};

export function createCodex(
  settings: CodexHarnessSettings = {},
): CodexHarness {
  const harness = createVercelCodex(settings);
  return {
    ...harness,
    async getBootstrap(options) {
      const recipe = await harness.getBootstrap?.(options);
      if (!recipe) throw new Error("Codex bootstrap is missing");
      const version = AI_HARNESS_VERSIONS.runtimes.codex;
      const versions = [version, ...[
        "darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-arm64", "win32-x64",
      ].map((platform) => `${version}-${platform}`)];
      return {
        ...recipe,
        files: [...recipe.files, {
          path: `${recipe.bootstrapDir}/pnpm-workspace.yaml`,
          // The fresh sandbox does not inherit the project's pnpm policy.
          content: JSON.stringify({
            minimumReleaseAgeExclude: [`@openai/codex@${versions.join(" || ")}`],
          }),
        }],
      };
    },
  };
}

export function createPi(settings: PiHarnessSettings = {}): PiHarness {
  return createVercelPi(settings);
}

export function createHarness<K extends AiHarnessKind>(
  kind: K,
  settings: AiHarnessSettings[K] = {} as AiHarnessSettings[K],
): AiHarness {
  switch (kind) {
    case "codex":
      return createCodex(settings as CodexHarnessSettings);
    case "pi":
      return createPi(settings as PiHarnessSettings);
    case "claude":
      return createClaude(settings as ClaudeHarnessSettings);
    case "dsh":
      return createDsh(settings as DshHarnessSettings);
  }
}
