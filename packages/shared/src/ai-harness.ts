import { z } from "zod";

export const AI_HARNESS_KINDS = ["codex", "pi", "dsh", "claude", "ai-sdk"] as const;
export const DEFAULT_AI_HARNESS = "codex";
// Public Q&A uses a restricted tool set and existing Codex V2 checkpoints.
export const PUBLIC_KNOWLEDGE_AI_HARNESS = "codex";
export const aiHarnessKindSchema = z.enum(AI_HARNESS_KINDS);
export const alternativeAiHarnessSchema = aiHarnessKindSchema.exclude(["codex"]);

export type AiHarnessKind = z.infer<typeof aiHarnessKindSchema>;
export type AlternativeAiHarness = z.infer<typeof alternativeAiHarnessSchema>;

type SessionControl = "native" | "unsupported";
type ModeSupport = SessionControl | "managed";
const workspaceTasks = {
  conversation: true,
  application: true,
  development: true,
  automation: true,
  sideChat: true,
  publicKnowledge: false,
  publicSite: false,
};
export type AiHarnessCapabilities = Readonly<{
  tasks: Readonly<typeof workspaceTasks>;
  nativeAppServer: boolean;
  plan: ModeSupport;
  goal: ModeSupport;
  steer: SessionControl;
  compact: SessionControl;
}>;

// The harness owns native mode state. LinkSense still owns review, resource
// authorization and admission of each round on behalf of the user.
const capabilities: Record<AiHarnessKind, AiHarnessCapabilities> = {
  codex: {
    // Public Q&A needs a tool allowlist and on-disk history. Site publishing needs native confirmations.
    tasks: { ...workspaceTasks, publicKnowledge: true, publicSite: true },
    nativeAppServer: true, plan: "managed", goal: "managed", steer: "native", compact: "unsupported",
  },
  pi: { tasks: workspaceTasks, nativeAppServer: false, plan: "managed", goal: "managed", steer: "native", compact: "unsupported" },
  dsh: { tasks: workspaceTasks, nativeAppServer: false, plan: "native", goal: "native", steer: "unsupported", compact: "unsupported" },
  claude: { tasks: workspaceTasks, nativeAppServer: false, plan: "managed", goal: "managed", steer: "native", compact: "unsupported" },
  "ai-sdk": { tasks: workspaceTasks, nativeAppServer: false, plan: "managed", goal: "managed", steer: "native", compact: "unsupported" },
};

export function aiHarnessCapabilities(harness: AiHarnessKind): AiHarnessCapabilities {
  return capabilities[harness];
}

/** Sanitized activity category; never derived from tool arguments or results. */
export const harnessToolActivityKindSchema = z.enum(["command", "read", "write", "search", "other"]);
export type HarnessToolActivityKind = z.infer<typeof harnessToolActivityKindSchema>;

/** Accept canonical kinds and names from tools without metadata, including DSH. */
export function harnessToolActivityKind(toolName: string, canonicalKind?: string): HarnessToolActivityKind {
  switch ((canonicalKind ?? toolName).toLowerCase()) {
    case "shell": case "bash": return "command";
    case "read": case "readfile": case "ls": case "listdirectory": case "webfetch": return "read";
    case "write": case "writefile": case "edit": case "editfile":
    case "apply_patch": case "patchfiles": case "deletefile": return "write";
    case "grep": case "glob": case "find": case "websearch": return "search";
    default: return canonicalKind ? harnessToolActivityKind(toolName) : "other";
  }
}

export const harnessGoalOutcomeSchema = z.enum(["continue", "complete", "blocked"]);
export type HarnessGoalOutcome = z.infer<typeof harnessGoalOutcomeSchema>;

/** Only an unambiguous, terminal marker may advance a durable Goal. */
export function completedHarnessGoal(output: string): { text: string; outcome: HarnessGoalOutcome } {
  const raw = output.trim();
  const marker = raw.search(/<\/?(?:goal[_-]?outcome|goal\b|proposed_plan|linksense_goal_round)/iu);
  const text = (marker === -1 ? raw : raw.slice(0, marker)).trim();
  if (!text) throw new Error("Missing goal response");
  const lastLine = raw.lastIndexOf("\n") + 1;
  const match = marker >= lastLine
    ? /^<goal_outcome>(\w+)<\/goal_outcome>$/u.exec(raw.slice(lastLine).trim())
    : null;
  const result = harnessGoalOutcomeSchema.safeParse(match?.[1]);
  return { text, outcome: result.success ? result.data : "blocked" };
}

/** Set by the authenticated API using the conversation's persisted harness. */
export const runtimeAiHarnessHeader = "x-linksense-ai-harness";
/** Durable session binding owner identity and monotonic lease epoch (fencing). */
export const runtimeBindingOwnerHeader = "x-linksense-binding-owner";
export const runtimeBindingEpochHeader = "x-linksense-binding-epoch";

export const aiHarnessSettingsSchema = z.strictObject({
  effective: aiHarnessKindSchema,
  selected: aiHarnessKindSchema.nullable(),
  available: z.array(aiHarnessKindSchema),
  downloadable: z.array(aiHarnessKindSchema).optional(),
  /** An administrator must choose when there is no saved default. */
  selection_required: z.boolean(),
});
export type AiHarnessSettings = z.infer<typeof aiHarnessSettingsSchema>;

export const selectAiHarnessSchema = z.strictObject({ harness: aiHarnessKindSchema });
export const prepareAgentPackageSchema = selectAiHarnessSchema.extend({ start: z.boolean() });
const agentPackageFailureSchema = z.enum(["invalid_signature", "incompatible", "download_failed", "verification_failed"]);
export type AgentPackageFailure = z.infer<typeof agentPackageFailureSchema>;
export const agentPackageDownloadPhaseSchema = z.enum(["resolving", "downloading", "verifying"]);
export const agentPackagePreparingProgressSchema = z.strictObject({
  status: z.literal("preparing"),
  phase: agentPackageDownloadPhaseSchema.optional(),
  downloaded_bytes: z.number().int().nonnegative().optional(),
  total_bytes: z.number().int().positive().nullable().optional(),
  bytes_per_second: z.number().int().nonnegative().optional(),
});
export const agentPackageProgressSchema = z.discriminatedUnion("status", [
  agentPackagePreparingProgressSchema,
  z.strictObject({ status: z.literal("ready") }),
  z.strictObject({ status: z.literal("failed"), error: agentPackageFailureSchema }),
]);
export type AgentPackageProgress = z.infer<typeof agentPackageProgressSchema>;
export type AgentPackagePreparingProgress = z.infer<typeof agentPackagePreparingProgressSchema>;
