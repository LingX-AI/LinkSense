import { z } from "zod";

export const AI_HARNESS_KINDS = ["codex", "pi", "dsh"] as const;
export const DEFAULT_AI_HARNESS = "codex";
export const aiHarnessKindSchema = z.enum(AI_HARNESS_KINDS);
export const alternativeAiHarnessSchema = aiHarnessKindSchema.exclude(["codex"]);

export type AiHarnessKind = z.infer<typeof aiHarnessKindSchema>;
export type AlternativeAiHarness = z.infer<typeof alternativeAiHarnessSchema>;

/** Set by the authenticated API using the conversation's persisted harness. */
export const runtimeAiHarnessHeader = "x-linksense-ai-harness";

export const aiHarnessSettingsSchema = z.strictObject({
  effective: aiHarnessKindSchema,
  selected: aiHarnessKindSchema.nullable(),
  available: z.array(aiHarnessKindSchema),
  /** A fresh installation must choose before use; an upgrade keeps Codex until it does. */
  selection_required: z.boolean(),
  environment_override: z.boolean(),
});
export type AiHarnessSettings = z.infer<typeof aiHarnessSettingsSchema>;

export const selectAiHarnessSchema = z.strictObject({ harness: aiHarnessKindSchema });
