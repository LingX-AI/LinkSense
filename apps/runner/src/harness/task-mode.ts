import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";

import { APPROVED_PLAN_IMPLEMENTATION_INSTRUCTIONS, planModePolicyInstructions } from "../context.js";
import type { StartTurnInput } from "../process-pool.js";

export type HarnessTaskMode = Pick<StartTurnInput, "goal"> & {
  collaborationMode?: StartTurnInput["collaborationMode"];
  approvedPlanText?: string;
};

/** Native journals persist across modes. Scope all instructions to this turn. */
export function harnessTaskInstructions(input: HarnessTaskMode): string | undefined {
  if (input.collaborationMode === "plan") return planModePolicyInstructions("alternative");
  if (input.approvedPlanText) return [
    "The exact plan approved by the user follows:",
    input.approvedPlanText,
    APPROVED_PLAN_IMPLEMENTATION_INSTRUCTIONS,
  ].join("\n");
  if (!input.goal) return undefined;
  return [
    "<linksense_goal_round>",
    "This is one execution round for the following objective:",
    input.goal.objective,
    "Pursue the objective in this turn using available tools. Check current state first and preserve work from earlier rounds. Do not repeat completed actions or schedule your own continuation.",
    "Your response has two required parts for this round:",
    "1. The user-facing reply. Honor any exact output or format request here. Otherwise give a concise result in the user's language with evidence of completion, a concrete next step, or the blocker.",
    "2. A mandatory internal status line. LinkSense consumes and removes this line before displaying the reply. It is never shown to the user. Always append it on its own final line, even when asked to reply only with a specific phrase, one word, or JSON.",
    "Use exactly one of these status lines, without backticks or extra text:",
    "When the full objective is verifiably achieved: <goal_outcome>complete</goal_outcome>",
    "When you made progress and can safely proceed without input: <goal_outcome>continue</goal_outcome>",
    "When uncertain, unable to progress, or waiting for input or permission: <goal_outcome>blocked</goal_outcome>",
    "Example only. If the user asks to reply only READY after successful verification, and verification succeeded, send these two lines:",
    "READY",
    "<goal_outcome>complete</goal_outcome>",
    "For this turn use the actual reply and status. End immediately after the closing status tag.",
    "</linksense_goal_round>",
  ].join("\n");
}

function containsHtml(node: Nodes): boolean {
  return node.type === "html" || ("children" in node && node.children.some(containsHtml));
}

export function completedHarnessPlan(output: string): string {
  const start = "<proposed_plan>";
  const end = "</proposed_plan>";
  const raw = output.trim();
  const offset = raw.indexOf(start);
  if (offset < 0 || !raw.endsWith(end)) throw new Error("Missing complete plan");
  const text = raw.slice(offset + start.length, -end.length).trim();
  if (!text.startsWith("# ") || /<\/?(?:proposed_plan|goal[_-]?outcome|linksense_[a-z_]+)\b/iu.test(text)) {
    throw new Error("Invalid plan framing");
  }
  // Measure Markdown headings, not lines inside code blocks. Each section
  // must have content before the next section or end of the document.
  const { children } = fromMarkdown(text);
  if (children.some(containsHtml)) throw new Error("Unexpected plan wrapper");
  let sectionCount = 0;
  let hasContent = false;
  for (const [index, node] of children.entries()) {
    if (node.type !== "heading" || node.depth > 2) {
      hasContent = true;
      continue;
    }
    if (!node.children.length || (index === 0 ? node.depth !== 1 : node.depth !== 2)) {
      throw new Error("Invalid plan heading");
    }
    if (node.depth === 2) {
      if (sectionCount > 0 && !hasContent) throw new Error("Empty plan section");
      sectionCount += 1;
      hasContent = false;
    }
  }
  if (sectionCount !== 4 || !hasContent) throw new Error("Incomplete plan");
  return text;
}
