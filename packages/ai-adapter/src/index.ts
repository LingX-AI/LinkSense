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
export {
  createClaude,
  createDurableClaudeAgent,
  DURABLE_CLAUDE_AGENT_ID,
  openClaudeSession,
  type ClaudeHarnessSettings,
} from "./claude-session.js";
export {
  createDurableCodexAgent,
  DURABLE_CODEX_AGENT_ID,
  openCodexSession,
  type CodexSessionInput,
} from "./codex-session.js";
export {
  createDurableAiSdkAgent,
  DURABLE_AI_SDK_AGENT_ID,
  openAiSdkSession,
  type AiSdkSessionInput,
} from "./ai-sdk-session.js";
export {
  createDurablePiAgent,
  DURABLE_PI_AGENT_ID,
  openPiSession,
} from "./pi-session.js";
export type {
  DurableHarnessAgent,
  DurableHarnessSessionContextBase,
  DurableHarnessWorld,
} from "./durable-agent.js";
export { openDshSession, openDshTurn } from "./dsh-session.js";
export {
  createAiSdk,
  createCodex,
  createHarness,
  createPi,
  type AiHarness,
  type AiHarnessByKind,
  type AiHarnessSettings,
} from "./registry.js";
export {
  AGENT_RUNTIME_VERSION,
  AI_HARNESS_VERSIONS,
  PACKAGED_AGENT_KINDS,
} from "./versions.js";

export { readLinkedHarnessSkills, readProjectHarnessSkills } from "./desktop-skills.js";
export { connectHarnessMcpTools, type HarnessMcpServer } from "./core-mcp-tools.js";
export {
  buildNextStepSuggestionPrompt,
  cleanSuggestion,
  generateNextStepSuggestion,
  type NextStepSuggestionInput,
  type SuggestionMessage,
} from "./next-step-suggestion.js";
export type { HarnessPrompt, HarnessToolApproval, HarnessTurn, HarnessTurnEvent, SessionInput } from "./harness-v2-session.js";
export type { DetachedDevServer, DevServerObserver } from "./workspace-sandbox.js";
export type { HarnessV2 } from "@ai-sdk/harness";
export type { CodexHarnessSettings } from "@ai-sdk/harness-codex";
export type { PiHarnessSettings } from "@ai-sdk/harness-pi";
export type { AiSdkHarnessSettings } from "@ai-sdk/harness-ai-sdk";
