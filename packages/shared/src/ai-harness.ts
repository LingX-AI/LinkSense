import { z } from "zod";

export const AI_HARNESS_KINDS = ["codex", "pi", "dsh"] as const;
export const DEFAULT_AI_HARNESS = "codex";
export const aiHarnessKindSchema = z.enum(AI_HARNESS_KINDS);
export const alternativeAiHarnessSchema = aiHarnessKindSchema.exclude(["codex"]);

export type AiHarnessKind = z.infer<typeof aiHarnessKindSchema>;
export type AlternativeAiHarness = z.infer<typeof alternativeAiHarnessSchema>;
