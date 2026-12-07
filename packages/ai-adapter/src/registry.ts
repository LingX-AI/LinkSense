import {
  createCodex as createVercelCodex,
  type CodexHarnessSettings,
} from "@ai-sdk/harness-codex";
import {
  createPi as createVercelPi,
  type PiHarnessSettings,
} from "@ai-sdk/harness-pi";
import type { AiHarnessKind } from "@linksense/shared";

import { createDsh, type DshHarnessSettings } from "./dsh.js";

type CodexHarness = ReturnType<typeof createVercelCodex>;
type PiHarness = ReturnType<typeof createVercelPi>;
type DshHarness = ReturnType<typeof createDsh>;

export type AiHarness = CodexHarness | PiHarness | DshHarness;

export type AiHarnessSettings = {
  codex: CodexHarnessSettings;
  pi: PiHarnessSettings;
  dsh: DshHarnessSettings;
};

export function createCodex(
  settings: CodexHarnessSettings = {},
): CodexHarness {
  return createVercelCodex(settings);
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
    case "dsh":
      return createDsh(settings as DshHarnessSettings);
  }
}
