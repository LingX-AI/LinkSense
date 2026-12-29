import { maxHarnessReasoningCharacters, harnessPlanSchema, type HarnessActivity, type HarnessPlan, type HarnessToolOutcome } from "@linksense/shared";
import { z } from "zod";

import { sanitizeTextPreview, type CodexEventPreviewContext } from "../codex/event-mapper.js";

type ReasoningActivity = Extract<HarnessActivity, { kind: "reasoning" }>;
type Segment = {
  kind: "text" | "reasoning"; id: string; step: number;
  text: string; summary: string; textEnd: number; summaryEnd: number;
};

// A word boundary keeps split credentials and paths out of intermediate
// snapshots. CJK can advance without whitespace. Space updates farther apart
// as the snapshot grows to bound the total bytes written for long replies.
const unspacedCharacter = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
function previewBoundary(text: string, offset: number, previous: number): boolean {
  const char = text.charAt(offset);
  const size = offset + 1 - previous;
  const minimum = previous === 0 ? 4 : Math.max(12, Math.floor(previous / 24));
  if (size < minimum && (previous !== 0 || !/[。！？\n]/u.test(char))) return false;
  return unspacedCharacter.test(char) || /[。！？]/u.test(char) ||
    (/\s/u.test(char) && offset > 0 && !/\s/u.test(text.charAt(offset - 1)));
}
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
  private current: Segment | undefined;
  private reasoningNumber = 0;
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

  append(kind: "reasoning" | "text", id: string, delta: string, summary = false): ReasoningActivity | undefined {
    if (!this.current && kind === "reasoning") this.reasoningNumber++;
    const current = this.current ??= {
      kind, id, text: "", summary: "", textEnd: 0, summaryEnd: 0, step: this.step,
    };
    if (kind === "text") {
      current.text += delta;
      return;
    }
    const field = summary ? "summary" : "text";
    const end = summary ? "summaryEnd" : "textEnd";
    const start = current[field].length;
    const available = maxHarnessReasoningCharacters - start;
    if (available <= 0) return;
    current[field] += delta.slice(0, available);
    // Count all logical boundaries for durable replay. Publish only the last
    // one in a burst, so a large completion-only snapshot costs one update.
    for (let i = start; i < current[field].length; i++) {
      if (!previewBoundary(current[field], i, current[end])) continue;
      current[end] = i + 1;
      this.index++;
    }
    if (current[end] > start) return this.reasoning(current, true);
  }

  private reasoning(current: Segment, streaming: boolean): ReasoningActivity {
    // Redact assembled text rather than exposing split credentials or SDK metadata.
    const sanitize = (content: string) => content.split(/\r?\n/u)
      .map(line => sanitizeTextPreview(line, maxHarnessReasoningCharacters, this.context) ?? "").join("\n").trim()
      .slice(0, maxHarnessReasoningCharacters).replace(/[\uD800-\uDBFF]$/u, "");
    const text = sanitize(streaming ? current.text.slice(0, current.textEnd) : current.text);
    const summary = sanitize(streaming ? current.summary.slice(0, current.summaryEnd) : current.summary);
    return {
      schema_version: 1, index: this.index, kind: "reasoning", streaming,
      item_id: "reasoning-" + this.reasoningNumber, text, ...(summary ? { summary } : {}),
    };
  }

  endReasoning(): HarnessActivity | undefined {
    if (this.current?.kind === "reasoning") return this.boundary();
  }

  boundary(): HarnessActivity | undefined {
    const current = this.current;
    if (!current) return;
    this.current = undefined;
    if (current.kind === "reasoning") {
      this.index++;
      return this.reasoning(current, false);
    }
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
