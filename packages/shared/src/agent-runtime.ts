import semver from "semver";
import { z } from "zod";

import { timestampSchema } from "./common.js";
import { RUNNER_TURN_START_CONTRACT_VERSION } from "./runner.js";

// Only releases within one bidirectionally compatible history and tool format
// can share the same user homes, including after a rollback.
export const AGENT_RUNTIME_COMPATIBILITY = {
  turn_start_contract_version: RUNNER_TURN_START_CONTRACT_VERSION,
  runtime_layout: "shared-user-home-projects-service-sessions-agent-packages",
  tool_protocol: 1,
  history_format: 2,
} as const;

export const agentRuntimeSemverSchema = z.string().max(48)
  .regex(/^\d+\.\d+\.\d+$/u)
  .refine((value) => semver.valid(value) === value);

export function compareAgentRuntimeVersions(left: string, right: string): number {
  return semver.compare(left, right);
}

const componentVersion = z.string().min(1).max(80).regex(/^[0-9]+(?:\.[0-9]+)+(?:-[\w.-]+)?$/u);
const agentVersions = z.strictObject({
  codex: componentVersion,
  pi: componentVersion,
  dsh: componentVersion,
  // Signed releases issued before these harnesses omit both component versions.
  claude: componentVersion.optional(),
  "ai-sdk": componentVersion.optional(),
});
export const agentRuntimeVersionSchema = z.strictObject({
  version: agentRuntimeSemverSchema,
  components: z.strictObject({
    specification: componentVersion,
    adapters: agentVersions,
    runtimes: agentVersions,
    agUi: componentVersion,
  }).refine(({ adapters, runtimes }) =>
    (adapters.claude === undefined) === (runtimes.claude === undefined) &&
    (adapters["ai-sdk"] === undefined) === (runtimes["ai-sdk"] === undefined)),
});
export type AgentRuntimeVersion = z.infer<typeof agentRuntimeVersionSchema>;

export const agentRuntimeReleaseSchema = agentRuntimeVersionSchema.extend({
  notes: z.string().max(4000),
  published_at: timestampSchema,
});
export type AgentRuntimeRelease = z.infer<typeof agentRuntimeReleaseSchema>;

export const agentRuntimeManifestSchema = agentRuntimeReleaseSchema.extend({
  format: z.literal(1),
  digest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  platforms: z.tuple([z.literal("linux/amd64"), z.literal("linux/arm64")]),
  compatibility: z.strictObject({
    turn_start_contract_version: z.string().min(1).max(120),
    runtime_layout: z.string().min(1).max(120),
    tool_protocol: z.number().int().positive(),
    history_format: z.number().int().positive(),
  }),
});
export type AgentRuntimeManifest = z.infer<typeof agentRuntimeManifestSchema>;

// The API caches opaque, signed bytes. Only the Controller can authorize
// a Worker digest, using its independently pinned release public key.
export const signedAgentRuntimeSchema = z.strictObject({
  manifest: z.base64().min(4).max(48_000),
  signature: z.base64().length(88),
});
export type SignedAgentRuntime = z.infer<typeof signedAgentRuntimeSchema>;
export const agentRuntimeCatalogSchema = z.strictObject({
  version: agentRuntimeSemverSchema,
  signed: signedAgentRuntimeSchema,
}).nullable();
export type AgentRuntimeCatalog = z.infer<typeof agentRuntimeCatalogSchema>;

const targetVersion = { version: agentRuntimeSemverSchema };
export const agentRuntimeActionSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("check") }),
  z.strictObject({ action: z.literal("install"), ...targetVersion }),
  z.strictObject({ action: z.literal("rollback"), ...targetVersion }),
  z.strictObject({
    action: z.literal("preferences"),
    auto_check: z.boolean(),
    auto_install: z.boolean(),
  }).refine((input) => input.auto_check || !input.auto_install),
]);
export type AgentRuntimeAction = z.infer<typeof agentRuntimeActionSchema>;

export const agentRuntimeStatusSchema = z.strictObject({
  current: agentRuntimeVersionSchema,
  latest: agentRuntimeReleaseSchema.nullable(),
  previous: agentRuntimeVersionSchema.nullable(),
  supported: z.boolean(),
  phase: z.enum(["idle", "checking", "downloading", "verifying", "draining", "failed"]),
  target: agentRuntimeVersionSchema.nullable(),
  remaining_workers: z.number().int().nonnegative(),
  checked_at: timestampSchema.nullable(),
  auto_check: z.boolean(),
  auto_install: z.boolean(),
  error: z.enum([
    "check_failed", "invalid_signature", "incompatible", "download_failed",
    "verification_failed", "storage_failed", "drain_failed",
  ]).nullable(),
  history: z.array(z.strictObject({
    action: z.enum(["install", "rollback"]),
    ...targetVersion,
    at: timestampSchema,
  })).max(20),
});
export type AgentRuntimeStatus = z.infer<typeof agentRuntimeStatusSchema>;
