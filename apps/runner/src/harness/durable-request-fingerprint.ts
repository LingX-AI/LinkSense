import { createHash } from "node:crypto";
import type { z } from "zod";

import type { startTurnBodySchema } from "../server.js";

type StartTurn = z.infer<typeof startTurnBodySchema>;

/** Recovery renews credentials without resending the user's prompt. */
export function durableTurnAuthorizationFingerprint(
  body: Pick<StartTurn, "model" | "reasoningEffort" | "collaborationMode" | "modelProvider">,
  organizationMemoryEnabled: boolean,
): string {
  const provider = body.modelProvider;
  return createHash("sha256").update(JSON.stringify([
    body.model,
    body.reasoningEffort,
    body.collaborationMode,
    provider.revision,
    provider.baseUrl,
    provider.protocolMode,
    provider.modelContextWindow,
    provider.modelAutoCompactTokenLimit,
    provider.supportsImageInput,
    provider.pricing,
    provider.privacyMasking?.revision ?? null,
    ...(provider.privacyMasking?.policy_revision === undefined ? [] : [{ protectionRevision: provider.privacyMasking.policy_revision }]),
    ...(organizationMemoryEnabled ? [{ organizationMemoryEnabled }] : []),
  ])).digest("hex");
}

/** Both callers use the parsed start schema, including its defaults and field order. */
export function durableTurnRequestFingerprint(body: StartTurn): string {
  return createHash("sha256").update(JSON.stringify([
    durableTurnAuthorizationFingerprint(body, body.context.organizationMemoryEnabled === true),
    body.context,
    body.operationKind,
    body.goal,
    body.capabilityGeneration,
    body.mcpGeneration,
  ])).digest("hex");
}
