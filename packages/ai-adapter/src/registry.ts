import {
  createCodex as createVercelCodex,
  type CodexHarnessSettings,
} from "@ai-sdk/harness-codex";
import {
  createAiSdk as createVercelAiSdk,
  type AiSdkHarnessSettings,
} from "@ai-sdk/harness-ai-sdk";
import {
  createPi as createVercelPi,
  type PiHarnessSettings,
} from "@ai-sdk/harness-pi";
import type { AiHarnessKind } from "@linksense/shared";

import { createClaude, type ClaudeHarnessSettings } from "./claude-session.js";
import { createDsh, type DshHarnessSettings } from "./dsh.js";

type CodexHarness = ReturnType<typeof createVercelCodex>;
type AiSdkHarness = ReturnType<typeof createVercelAiSdk>;
type PiHarness = ReturnType<typeof createVercelPi>;
type DshHarness = ReturnType<typeof createDsh>;

export type AiHarnessByKind = {
  codex: CodexHarness;
  "ai-sdk": AiSdkHarness;
  pi: PiHarness;
  dsh: DshHarness;
  claude: ReturnType<typeof createClaude>;
};
export type AiHarness = AiHarnessByKind[AiHarnessKind];

export type AiHarnessSettings = {
  codex: CodexHarnessSettings;
  "ai-sdk": AiSdkHarnessSettings;
  pi: PiHarnessSettings;
  dsh: DshHarnessSettings;
  claude: ClaudeHarnessSettings;
};

export function createCodex(
  settings: CodexHarnessSettings = {},
): CodexHarness {
  return createVercelCodex(settings);
}

export function createAiSdk(
  settings: AiSdkHarnessSettings = {},
): AiSdkHarness {
  return createVercelAiSdk(settings);
}

export function createPi(settings: PiHarnessSettings = {}): PiHarness {
  return createVercelPi(settings);
}

export function createHarness<K extends AiHarnessKind>(
  kind: K,
  settings: AiHarnessSettings[K] = {} as AiHarnessSettings[K],
): AiHarnessByKind[K] {
  switch (kind) {
    case "codex":
      return createCodex(settings as CodexHarnessSettings) as AiHarnessByKind[K];
    case "ai-sdk":
      return createAiSdk(settings as AiSdkHarnessSettings) as AiHarnessByKind[K];
    case "pi":
      return createPi(settings as PiHarnessSettings) as AiHarnessByKind[K];
    case "claude":
      return createClaude(settings as ClaudeHarnessSettings) as AiHarnessByKind[K];
    case "dsh":
      return createDsh(settings as DshHarnessSettings) as AiHarnessByKind[K];
  }
}
