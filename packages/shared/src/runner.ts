import { z } from "zod";

import { alternativeAiHarnessSchema } from "./ai-harness.js";
import { runnerCodexGoalSchema } from "./events.js";

export const runnerHarnessStartResultSchema = z.strictObject({
  harness: alternativeAiHarnessSchema,
  codexThreadId: z.null(),
  codexTurnId: z.null(),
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
  harness: alternativeAiHarnessSchema,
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

// v31 propagates Plan permissions, approved content and Goal outcomes on Pi and DSH.
export const RUNNER_TURN_START_CONTRACT_VERSION =
  "user-project-runtime-v31" as const;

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
