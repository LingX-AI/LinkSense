import {
  coreMcpServerKey,
  organizationMemoryChangeSchema,
  organizationMemoryConfirmationSchema,
  organizationMemoryToolNames,
  type OrganizationMemoryEntry,
  type OrganizationMemoryProposal,
  type OrganizationMemorySnapshot,
} from "@linksense/shared";
import { z } from "zod";

import type { InteractiveFormRequestInput } from "./process-pool.js";

export const organizationMemoryGroundingInstructions =
  `Only when this request (including follow-ups) needs our organization's facts or conventions, consult mcp__${coreMcpServerKey}__${organizationMemoryToolNames.full}. Skip unrelated tasks such as world news or general coding. Use current memory when it answers the question, without external searches unless verification is requested. Earlier results are historical, including when disabled.`;

export const organizationMemoryEntryInputSchema = z.strictObject({ entry_id: z.uuid() });

export const organizationMemoryToolRequestSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("full") }),
  organizationMemoryEntryInputSchema.extend({ operation: z.literal("entry") }),
  z.strictObject({ operation: z.literal("propose"), change: organizationMemoryChangeSchema }),
]);

export type OrganizationMemoryToolRequest = z.infer<typeof organizationMemoryToolRequestSchema>;
export type OrganizationMemoryToolResult =
  | OrganizationMemorySnapshot
  | OrganizationMemoryEntry
  | OrganizationMemoryProposal
  | { outcome: "cancelled" };

type ProposedChange = Extract<OrganizationMemoryToolRequest, { operation: "propose" }>["change"];

export type OrganizationMemoryApiAction =
  | Exclude<OrganizationMemoryToolRequest, { operation: "propose" }>
  | { operation: "prepare-proposal"; change: ProposedChange }
  | { operation: "proposals"; change: ProposedChange; submissionId: string };

const organizationMemoryToolErrorCodeSchema = z.enum([
  "ORGANIZATION_MEMORY_DISABLED",
  "FORBIDDEN",
  "NOT_FOUND",
  "VALIDATION_ERROR",
  "CONFLICT",
  "INTERNAL_ERROR",
]);

export const organizationMemoryToolFailureSchema = z.strictObject({
  code: organizationMemoryToolErrorCodeSchema,
  retryable: z.boolean(),
});

export const organizationMemoryApiErrorSchema = z.object({ error_code: organizationMemoryToolErrorCodeSchema });

export class OrganizationMemoryToolError extends Error {
  constructor(
    readonly code: z.infer<typeof organizationMemoryToolErrorCodeSchema>,
    readonly statusCode: number,
  ) {
    super(code);
  }
}

export function organizationMemoryConfirmationForm(
  change: ProposedChange,
  labels: z.infer<typeof organizationMemoryConfirmationSchema>,
): InteractiveFormRequestInput {
  const responseSemantics = {
    kind: "approval", decision_field_id: "decision", approve_value: "approve", reject_value: "reject",
  } as const;
  const preview = [change.title, change.body, change.applies_to ? `${labels.applies_to_label}\n${change.applies_to}` : null]
    .filter((part) => part !== null)
    .join("\n\n");
  const fence = "`".repeat(42);
  // A longer fence keeps both formatting overhead and escaped lines within the 4,000-character card limit.
  const escaped = preview.replace(/^( {0,3})(`{42,})(?=[\t ]*$)/gmu, "$1\u200B$2");

  return {
    message: `${labels.message}\n\n${fence}\n${escaped}\n${fence}`,
    requestedSchema: {
      type: "object",
      properties: {
        decision: {
          type: "string",
          title: labels.decision_label,
          oneOf: [
            { const: responseSemantics.approve_value, title: labels.approve_label },
            { const: responseSemantics.reject_value, title: labels.reject_label },
          ],
        },
      },
      required: ["decision"],
    },
    uiHints: {},
    responseSemantics,
    waitingPolicy: { kind: "required" },
  };
}
