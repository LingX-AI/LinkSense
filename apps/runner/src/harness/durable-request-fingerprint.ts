import { createHash } from "node:crypto";

/** Structural subset of a durable start request that defines its identity. */
export type DurableTurnFingerprintInput = {
  context: {
    userInput: string;
    attachments?: unknown;
    selectedKnowledgeBases?: unknown;
    applicationInstructions?: string | undefined;
    approvedPlanText?: string | undefined;
  };
  model: string;
  reasoningEffort: string;
  modelProvider: {
    revision: number;
    baseUrl: string;
    protocolMode?: unknown;
    modelContextWindow?: unknown;
    pricing?: unknown;
    privacyMasking?: { revision?: number | undefined } | null | undefined;
  };
  collaborationMode?: string | undefined;
  goal?: {
    objective: string;
    tokenBudget?: number | null | undefined;
  } | null | undefined;
  operationKind?: string | undefined;
};

/**
 * Canonical request identity for durable turn preparation. Credentials may
 * rotate between retries, so the API key is intentionally excluded; every
 * input that changes the prepared prompt, model route, or execution semantics
 * is included.
 */
export function durableTurnRequestFingerprint(body: DurableTurnFingerprintInput): string {
  return createHash("sha256").update(JSON.stringify([
    body.context.userInput,
    body.model,
    body.reasoningEffort,
    body.modelProvider.revision,
    body.modelProvider.baseUrl,
    body.modelProvider.protocolMode,
    body.modelProvider.modelContextWindow,
    body.modelProvider.pricing,
    body.modelProvider.privacyMasking?.revision ?? null,
    body.context.attachments,
    body.context.selectedKnowledgeBases ?? [],
    ...(body.context.applicationInstructions === undefined
      ? [] : [body.context.applicationInstructions]),
    ...(body.collaborationMode === "plan" ? [{ collaborationMode: "plan" }] : []),
    ...(body.goal
      ? [{ objective: body.goal.objective, tokenBudget: body.goal.tokenBudget ?? null }]
      : []),
    ...(body.context.approvedPlanText ? [{ approvedPlanText: body.context.approvedPlanText }] : []),
    ...(body.operationKind === "compact" ? [{ operationKind: "compact" }] : []),
  ])).digest("hex");
}
