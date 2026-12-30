import { z } from "zod";

import { aiHarnessKindSchema } from "./ai-harness.js";
import { capabilitySelectionIdSchema, capabilityTypeSchema } from "./capabilities.js";
import { credentialEnvironmentKeySchema } from "./credentials.js";
import { runnerCodexGoalSchema } from "./events.js";
import { mcpCredentialEnvironmentNameSchema, mcpStdioEnvironmentSourceNameSchema, runtimeMcpServerSchema } from "./mcp.js";
import {
  memoryExtractionRuntimeSchema,
  modelContextWindowSchema,
  modelIdentifierSchema,
  modelProviderBaseUrlSchema,
  modelProviderProtocolModeSchema,
  reasoningEffortSchema,
} from "./model-provider.js";
import { modelTokenPricingSchema } from "./model-pricing.js";
import { taskProtectionRuntimeSchema } from "./privacy-masking.js";

export const runnerHarnessStartResultSchema = z.strictObject({
  harness: aiHarnessKindSchema,
  codexThreadId: z.null(),
  codexTurnId: z.null(),
  availableCapabilityIds: z.array(capabilitySelectionIdSchema).optional(),
  availableMcpServerIds: z.array(z.uuid()).max(30).optional(),
});
export const runnerStartResultSchema = z.union([
  z.strictObject({
    codexThreadId: z.string().min(1),
    codexTurnId: z.string().min(1),
    goal: runnerCodexGoalSchema.optional(),
  }),
  runnerHarnessStartResultSchema,
]);
export type RunnerStartResult = z.infer<typeof runnerStartResultSchema>;

export const runnerHarnessExecutionStateSchema = z.enum([
  "running", "completed", "interrupted", "failed",
]);
export type RunnerHarnessExecutionState = z.infer<typeof runnerHarnessExecutionStateSchema>;

export const runnerHarnessStatusInputSchema = z.strictObject({
  ownerId: z.uuid(),
  projectionTurnId: z.uuid(),
  expectedRuntimeGeneration: z.uuid(),
  harness: aiHarnessKindSchema,
});
export type RunnerHarnessStatusInput = z.infer<typeof runnerHarnessStatusInputSchema>;
export const runnerHarnessStatusSchema = z.strictObject({
  status: z.union([runnerHarnessExecutionStateSchema, z.literal("lost")]),
});
export type RunnerHarnessStatus = z.infer<typeof runnerHarnessStatusSchema>;
export const RUNNER_HARNESS_MISMATCH = "RUNNER_HARNESS_MISMATCH" as const;

export const DOCKER_WORKER_CREATE_TIMEOUT_MS = 120_000;
export const DOCKER_ENGINE_REQUEST_TIMEOUT_MS = 15_000;
export const WORKER_HTTP_REQUEST_TIMEOUT_MS = 60_000;
export const STDIO_MCP_PROBE_MIN_TIMEOUT_MS = 1_000;
export const STDIO_MCP_PROBE_MAX_TIMEOUT_MS = 120_000;
export const DEFAULT_WORKER_READY_TIMEOUT_SECONDS = 60;
export const WORKER_CREATE_RECOVERY_WINDOW_MS = 10_000;
export const runnerRequestIdHeader = "x-linksense-request-id";

export function workerColdStartTimeoutMs(
  readyTimeoutSeconds: number,
  workerRequestTimeoutMs = WORKER_HTTP_REQUEST_TIMEOUT_MS,
): number {
  // Reserve part of the margin for Docker to make an ambiguous creation visible.
  return DOCKER_WORKER_CREATE_TIMEOUT_MS + DOCKER_ENGINE_REQUEST_TIMEOUT_MS
    + readyTimeoutSeconds * 1_000 + workerRequestTimeoutMs + 15_000;
}

/** Wake business projection after the native result is durably recorded. */
export const runnerStartSettledSchema = z.strictObject({
  conversationId: z.uuid(),
  projectionTurnId: z.uuid(),
  runtimeGeneration: z.uuid(),
});
export type RunnerStartSettled = z.infer<typeof runnerStartSettledSchema>;
export const runnerStartSettledReceiptSchema = z.strictObject({ settled: z.boolean() });

// v34 carries the authorized Harness catalog on start and recovery, and reports availability.
export const RUNNER_TURN_START_CONTRACT_VERSION =
  "user-project-runtime-v34" as const;

/** Names are server-resolved display data; null means unavailable to this user. */
export const runnerKnowledgeBaseSelectionSchema = z
  .array(z.strictObject({
    id: z.uuid(),
    name: z.string().min(1).max(160).nullable(),
  }))
  .refine(
    (items) => new Set(items.map((item) => item.id)).size === items.length,
    { message: "knowledge_selection_is_duplicated" },
  );

export type RunnerKnowledgeBaseSelection = z.infer<
  typeof runnerKnowledgeBaseSelectionSchema
>;

export const RUNNER_TURN_INTERRUPT_REQUESTED =
  "TURN_INTERRUPT_REQUESTED" as const;
export const RUNNER_TURN_INTERRUPT_NOT_ACTIVE =
  "TURN_INTERRUPT_NOT_ACTIVE" as const;

export const runnerTurnInterruptResultSchema = z.strictObject({
  code: z.union([
    z.literal(RUNNER_TURN_INTERRUPT_REQUESTED),
    z.literal(RUNNER_TURN_INTERRUPT_NOT_ACTIVE),
  ]),
});

export type RunnerTurnInterruptResult = z.infer<
  typeof runnerTurnInterruptResultSchema
>;

export const HARNESS_SESSION_BINDING_PHASES = [
  "reserved",
  "active",
  "idle",
  "interrupted",
  "failed",
] as const;
export const harnessSessionBindingPhaseSchema = z.enum(
  HARNESS_SESSION_BINDING_PHASES,
);
export type HarnessSessionBindingPhase = z.infer<
  typeof harnessSessionBindingPhaseSchema
>;

/** Stable Agent definition ID derived only from the persisted harness kind. */
export function harnessAgentId(harness: z.infer<typeof aiHarnessKindSchema>): string {
  return `linksense-${harness}-v1`;
}

const harnessSessionGenerationPattern = /^[a-f0-9]{64}$/u;
export const HARNESS_SESSION_DEFAULT_LEASE_TTL_MS = 60_000;
export const HARNESS_SESSION_MAX_LEASE_TTL_MS = 600_000;
const harnessSessionLeaseTtlSchema = z
  .number()
  .int()
  .min(1_000)
  .max(HARNESS_SESSION_MAX_LEASE_TTL_MS);

/** Stable execution environment facts that must match before resuming a binding. */
export const harnessExecutionScopeSchema = z.strictObject({
  workspace: z.string().min(1).max(4096),
  workspaceHeader: z.string().min(1).max(4096),
  // Execution fences beyond the workspace: a resumed turn may only attach to
  // the same sandbox, model, and provider credential revision it was bound to.
  sandboxId: z.uuid().optional(),
  model: z.string().min(1).max(240).optional(),
  modelProviderRevision: z.number().int().positive().optional(),
  readableAttachmentPathsFingerprint: z.string().regex(harnessSessionGenerationPattern).optional(),
  // Null proves that masking was disabled. Older scopes have no evidence.
  protectionRevision: z.number().int().nonnegative().optional(),
  privacyMaskingRevision: z.number().int().nonnegative().nullable().optional(),
});
export type HarnessExecutionScope = z.infer<
  typeof harnessExecutionScopeSchema
>;

export const harnessSessionBindingSchema = z.strictObject({
  ownerId: z.uuid(),
  conversationId: z.uuid(),
  runtimeGeneration: z.uuid(),
  harness: aiHarnessKindSchema,
  agentId: z.string().min(1).max(120),
  sessionId: z.uuid(),
  sandboxId: z.uuid(),
  runId: z.string().min(1).max(240).nullable(),
  deploymentId: z.string().min(1).max(120),
  projectionTurnId: z.uuid(),
  submissionId: z.string().min(1).max(240).nullable(),
  operationFingerprint: z.string().min(1).max(128),
  phase: harnessSessionBindingPhaseSchema,
  revision: z.number().int().positive(),
  providerRevision: z.string().min(1).max(120).nullable(),
  capabilityGeneration: z
    .string()
    .regex(harnessSessionGenerationPattern)
    .nullable(),
  mcpGeneration: z.string().regex(harnessSessionGenerationPattern).nullable(),
  ownerInstanceId: z.string().min(1).max(120).nullable().optional(),
  ownerLeaseEpoch: z.number().int().min(0).optional(),
  ownerLeaseExpiresAt: z.iso.datetime().nullable().optional(),
  runIncarnationId: z.string().min(1).max(120).nullable().optional(),
  executionScope: harnessExecutionScopeSchema.nullable().optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type HarnessSessionBinding = z.infer<
  typeof harnessSessionBindingSchema
>;

const runnerHarnessSessionIdentitySchema = z.strictObject({
  ownerId: z.uuid(),
  conversationId: z.uuid(),
  runtimeGeneration: z.uuid(),
  harness: aiHarnessKindSchema,
  serviceSessionId: z.uuid().optional(),
});

export const runnerHarnessSessionRouteInputSchema =
  runnerHarnessSessionIdentitySchema.partial({ runtimeGeneration: true });
export type RunnerHarnessSessionRouteInput = z.infer<
  typeof runnerHarnessSessionRouteInputSchema
>;
export const runnerHarnessSessionRouteResultSchema = z.strictObject({
  backend: z.enum(["legacy", "world", "unbound"]),
});
export type RunnerHarnessSessionRouteResult = z.infer<
  typeof runnerHarnessSessionRouteResultSchema
>;

// A World recovery delivery contains only a run ID, before any owner is attached.
export const runnerHarnessPendingRunInputSchema = z.strictObject({
  runId: harnessSessionBindingSchema.shape.runId.unwrap(),
  deploymentId: harnessSessionBindingSchema.shape.deploymentId,
});
export type RunnerHarnessPendingRunInput = z.infer<typeof runnerHarnessPendingRunInputSchema>;
export const runnerHarnessPendingRunResultSchema = z.strictObject({ pending: z.boolean() });
export type RunnerHarnessPendingRunResult = z.infer<typeof runnerHarnessPendingRunResultSchema>;

export const runnerModelProviderRuntimeSchema = z.strictObject({
  memoryExtraction: memoryExtractionRuntimeSchema.optional(),
  revision: z.number().int().positive(),
  baseUrl: modelProviderBaseUrlSchema,
  protocolMode: modelProviderProtocolModeSchema,
  apiKey: z.string().min(1).max(16_384),
  pricing: modelTokenPricingSchema.optional(),
  modelContextWindow: modelContextWindowSchema.optional(),
  maxOutputTokens: modelContextWindowSchema.optional(),
  modelAutoCompactTokenLimit: modelContextWindowSchema.optional(),
  supportsImageInput: z.boolean().optional(),
  privacyMasking: taskProtectionRuntimeSchema.optional(),
});

export const runnerHarnessSessionRecoverInputSchema =
  runnerHarnessSessionIdentitySchema.extend({
    projectionTurnId: z.uuid(),
    ownerInstanceId: z.string().min(1).max(120),
    ownerLeaseEpoch: z.number().int().positive(),
    model: modelIdentifierSchema,
    reasoningEffort: reasoningEffortSchema,
  });
export type RunnerHarnessSessionRecoverInput = z.infer<
  typeof runnerHarnessSessionRecoverInputSchema
>;

const credentialSource = z.string().regex(/^LINKSENSE_CREDENTIAL_[A-F0-9]{32}$/u);

export const runnerCapabilitySchema = z.strictObject({
  id: z.uuid(),
  name: z.string().min(1).max(256),
  type: capabilityTypeSchema,
  revision: z.iso.datetime(),
  credentialEnvironment: z.record(credentialEnvironmentKeySchema, credentialSource).optional(),
});

export const runnerEnvironmentSchema = z.record(
  z.union([credentialSource, mcpCredentialEnvironmentNameSchema, mcpStdioEnvironmentSourceNameSchema]),
  z.string().max(64 * 1024),
).default({});

const recoveryCatalog = {
  capabilityGeneration: z.string().regex(harnessSessionGenerationPattern).optional(),
  capabilities: z.array(runnerCapabilitySchema).optional(),
  mcpGeneration: z.string().regex(harnessSessionGenerationPattern).optional(),
  mcpServers: z.array(runtimeMcpServerSchema).max(30).optional(),
  environment: runnerEnvironmentSchema.removeDefault().optional(),
};

export const runnerHarnessRecoveryRuntimeSchema = z.strictObject({
  model: modelIdentifierSchema,
  reasoningEffort: reasoningEffortSchema,
  modelProvider: runnerModelProviderRuntimeSchema,
  appServerProcessLimit: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  ...recoveryCatalog,
}).refine((runtime) => {
  // Older bindings and restricted turns have no extension authorization.
  const fields = Object.keys(recoveryCatalog);
  return fields.every(key => key in runtime) || fields.every(key => !(key in runtime));
});
export type RunnerHarnessRecoveryRuntime = z.infer<
  typeof runnerHarnessRecoveryRuntimeSchema
>;

export const runnerHarnessSessionReserveInputSchema =
  runnerHarnessSessionIdentitySchema.extend({
    projectionTurnId: z.uuid(),
    operationFingerprint: z.string().min(1).max(128),
    deploymentId: z.string().min(1).max(120),
    providerRevision: z.string().min(1).max(120).nullable().optional(),
    capabilityGeneration: z
      .string()
      .regex(harnessSessionGenerationPattern)
      .nullable()
      .optional(),
    mcpGeneration: z
      .string()
      .regex(harnessSessionGenerationPattern)
      .nullable()
      .optional(),
    ownerInstanceId: z.string().min(1).max(120).optional(),
    leaseTtlMs: harnessSessionLeaseTtlSchema.optional(),
  });
export type RunnerHarnessSessionReserveInput = z.infer<
  typeof runnerHarnessSessionReserveInputSchema
>;
export const runnerHarnessSessionReserveResultSchema = z.strictObject({
  binding: harnessSessionBindingSchema,
  created: z.boolean(),
});
export type RunnerHarnessSessionReserveResult = z.infer<
  typeof runnerHarnessSessionReserveResultSchema
>;

export const runnerHarnessSessionAttachInputSchema =
  runnerHarnessSessionIdentitySchema.extend({
    deploymentId: z.string().min(1).max(120),
    ownerInstanceId: z.string().min(1).max(120).optional(),
  });
export type RunnerHarnessSessionAttachInput = z.infer<
  typeof runnerHarnessSessionAttachInputSchema
>;

export const HARNESS_SESSION_ATTACH_DISPOSITIONS = [
  "executable",
  "redeliver",
  "unavailable",
  "terminated",
] as const;
export const harnessSessionAttachDispositionSchema = z.enum(
  HARNESS_SESSION_ATTACH_DISPOSITIONS,
);
export type HarnessSessionAttachDisposition = z.infer<
  typeof harnessSessionAttachDispositionSchema
>;
export const runnerHarnessSessionAttachResultSchema = z.strictObject({
  disposition: harnessSessionAttachDispositionSchema,
  reasonCode: z.string().min(1).max(120).nullable(),
  binding: harnessSessionBindingSchema.nullable(),
});
export type RunnerHarnessSessionAttachResult = z.infer<
  typeof runnerHarnessSessionAttachResultSchema
>;

export const runnerHarnessSessionAdvanceInputSchema =
  runnerHarnessSessionIdentitySchema.extend({
    expectedRevision: z.number().int().positive(),
    expectedOwnerInstanceId: z.string().min(1).max(120).optional(),
    expectedLeaseEpoch: z.number().int().min(0).optional(),
    projectionTurnId: z.uuid(),
    runId: z.string().min(1).max(240).optional(),
    submissionId: z.string().min(1).max(240).optional(),
    runIncarnationId: z.string().min(1).max(120).optional(),
    executionScope: harnessExecutionScopeSchema.optional(),
    phase: harnessSessionBindingPhaseSchema.optional(),
  });
export type RunnerHarnessSessionAdvanceInput = z.infer<
  typeof runnerHarnessSessionAdvanceInputSchema
>;
export const runnerHarnessSessionAdvanceResultSchema = z.strictObject({
  binding: harnessSessionBindingSchema,
  applied: z.boolean(),
});
export type RunnerHarnessSessionAdvanceResult = z.infer<
  typeof runnerHarnessSessionAdvanceResultSchema
>;

export const runnerHarnessSessionClaimInputSchema =
  runnerHarnessSessionIdentitySchema.extend({
    deploymentId: z.string().min(1).max(120),
    projectionTurnId: z.uuid().optional(),
    ownerInstanceId: z.string().min(1).max(120),
    leaseTtlMs: harnessSessionLeaseTtlSchema.optional(),
  });
export type RunnerHarnessSessionClaimInput = z.infer<
  typeof runnerHarnessSessionClaimInputSchema
>;
export const runnerHarnessSessionClaimResultSchema = z.strictObject({
  binding: harnessSessionBindingSchema,
  acquired: z.boolean().optional(),
});
export type RunnerHarnessSessionClaimResult = z.infer<
  typeof runnerHarnessSessionClaimResultSchema
>;

export const runnerHarnessSessionReleaseInputSchema =
  runnerHarnessSessionIdentitySchema.extend({
    deploymentId: z.string().min(1).max(120),
    ownerInstanceId: z.string().min(1).max(120),
    ownerLeaseEpoch: z.number().int().min(0),
  });
export type RunnerHarnessSessionReleaseInput = z.infer<
  typeof runnerHarnessSessionReleaseInputSchema
>;
export const runnerHarnessSessionReleaseResultSchema = z.strictObject({
  binding: harnessSessionBindingSchema,
});
export type RunnerHarnessSessionReleaseResult = z.infer<
  typeof runnerHarnessSessionReleaseResultSchema
>;
