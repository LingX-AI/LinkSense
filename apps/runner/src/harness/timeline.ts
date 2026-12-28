import { maxHarnessReasoningCharacters, harnessPlanSchema, type HarnessActivity, type HarnessPlan, type HarnessToolOutcome } from "@linksense/shared";
import { z } from "zod";

import { sanitizeTextPreview, type CodexEventPreviewContext } from "../codex/event-mapper.js";

type ReasoningActivity = Extract<HarnessActivity, { kind: "reasoning" }>;
const stepStatus = z.enum(["pending", "inProgress", "in_progress", "completed"]);
const planInput = z.object({ plan: z.array(z.object({ step: z.string(), status: stepStatus })).max(200) });
const todosInput = z.object({ todos: z.array(z.object({ content: z.string(), status: stepStatus })).max(200) });

export function harnessPlan(
  part: { toolName: string; input?: unknown },
  context: CodexEventPreviewContext,
): HarnessPlan | undefined {
  if (part.toolName !== "update_plan" && part.toolName !== "TodoWrite") return;
  let input = part.input;
  if (typeof input === "string") {
    if (input.length > 256 * 1024) return;
    try { input = JSON.parse(input); } catch { return; }
  }
  const steps = part.toolName === "update_plan"
    ? planInput.safeParse(input).data?.plan
    : todosInput.safeParse(input).data?.todos.map(({ content, status }) => ({ step: content, status }));
  if (!steps) return;
  return harnessPlanSchema.safeParse(steps.map(({ step, status }) => ({
    step: sanitizeTextPreview(step, 1024, context),
    status: status === "in_progress" ? "inProgress" : status,
  }))).data;
}

/**
 * SDK text is provisional until a subsequent activity or the authoritative
 * final response identifies its role. Never use provider IDs as public keys.
 * Count boundaries, not transport chunks, so replay reproduces the same IDs.
 */
export class HarnessTimeline {
  private index = 0;
  private stepNumber = 1;
  private segment = 0;
  private current: { kind: "reasoning" | "text"; id: string; text: string; step: number } | undefined;
  private reasoningNumber = 0;
  private sentPreview = false;
  private readonly plans = new Map<string, HarnessPlan>();
  private commentary = "";

  constructor(private readonly turnId: string, private readonly context: CodexEventPreviewContext) {}

  get step(): number {
    return this.stepNumber;
  }

  finishStep(): HarnessActivity | undefined {
    this.stepNumber++;
    return this.endReasoning();
  }

  get itemId(): string {
    return this.segment ? this.turnId + ":" + this.segment : this.turnId;
  }

  get draft(): string {
    return this.current?.kind === "text" ? this.current.text : "";
  }

  changes(kind: "reasoning" | "text", id: string): boolean {
    return !!this.current && (this.current.kind !== kind || this.current.id !== id || this.current.step !== this.step);
  }

  append(kind: "reasoning" | "text", id: string, delta: string): ReasoningActivity | undefined {
    if (!this.current && kind === "reasoning") {
      this.reasoningNumber++;
      this.sentPreview = false;
    }
    const current = this.current ??= { kind, id, text: "", step: this.step };
    if (kind === "text") {
      current.text += delta;
      return;
    }
    const available = maxHarnessReasoningCharacters - current.text.length;
    if (available <= 0) return;
    const chunk = delta.slice(0, available);
    const start = current.text.length;
    current.text += chunk;
    // Show the first complete sentence while the remainder streams. A single
    // preview keeps delivery IDs deterministic and avoids a write per token.
    if (this.sentPreview) return;
    const sentence = /[^\s](?:[。！？]|[.!?](?=\s)|(?=\r?\n))/u;
    const from = Math.max(0, start - 2);
    const match = sentence.exec(current.text.slice(from));
    if (!match) return;
    this.sentPreview = true;
    return this.reasoning(current.text.slice(0, from + match.index + match[0].length), true);
  }

  private reasoning(content: string, streaming: boolean): ReasoningActivity {
    // Redact assembled text rather than exposing split credentials or SDK metadata.
    const text = content.split(/\r?\n/u)
      .map(line => sanitizeTextPreview(line, maxHarnessReasoningCharacters, this.context) ?? "").join("\n").trim();
    return {
      schema_version: 1, index: ++this.index, kind: "reasoning", streaming,
      item_id: "reasoning-" + this.reasoningNumber,
      text: text.slice(0, maxHarnessReasoningCharacters).replace(/[\uD800-\uDBFF]$/u, ""),
    };
  }

  endReasoning(): HarnessActivity | undefined {
    if (this.current?.kind === "reasoning") return this.boundary();
  }

  boundary(): HarnessActivity | undefined {
    const current = this.current;
    if (!current) return;
    this.current = undefined;
    if (current.kind === "reasoning") return this.reasoning(current.text, false);
    const item_id = this.itemId;
    this.segment++;
    this.commentary += current.text;
    return { schema_version: 1, index: ++this.index, kind: "commentary", item_id, text: current.text };
  }

  toolStarted(id: string, plan?: HarnessPlan): HarnessActivity | undefined {
    if (plan) this.plans.set(id, plan);
    return this.boundary();
  }

  toolCompleted(id: string, outcome: HarnessToolOutcome): HarnessActivity | undefined {
    const plan = this.plans.get(id);
    this.plans.delete(id);
    if (plan && outcome === "completed") {
      return { schema_version: 1, index: ++this.index, kind: "plan", plan };
    }
  }

  finalAnswer(authoritative: string): string {
    // Some SDKs resolve text to the last step, others to the whole stream.
    // A revised final response must never lose a coincidentally matching prefix.
    return this.commentary && authoritative === this.commentary + this.draft
      ? this.draft : authoritative;
  }
}
