export {
  AI_HARNESS_KINDS,
  DEFAULT_AI_HARNESS,
  aiHarnessKindSchema,
  type AiHarnessKind,
} from "@linksense/shared";

export {
  assertDshRuntime,
  createDsh,
  writeDshBootstrap,
  type DshHarnessSettings,
} from "./dsh.js";
export { createClaude, openClaudeSession, type ClaudeHarnessSettings } from "./claude-session.js";
export { openDshSession } from "./dsh-session.js";
export {
  createCodex,
  createHarness,
  createPi,
  type AiHarness,
  type AiHarnessSettings,
} from "./registry.js";
export { AGENT_RUNTIME_VERSION, AI_HARNESS_VERSIONS } from "./versions.js";
export { openPiSession } from "./pi-session.js";

export type { HarnessV1, HarnessV1ResumeSessionState, HarnessV1Session, HarnessV1StreamPart } from "@ai-sdk/harness";
export type { CodexHarnessSettings } from "@ai-sdk/harness-codex";
export type { PiHarnessSettings } from "@ai-sdk/harness-pi";
