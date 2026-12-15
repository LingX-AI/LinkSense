import type { HarnessGoalOutcome, ThreadGoal } from "@linksense/shared";
import type { ConversationGoal, ConversationTurn, Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";

// Each manual start/resume authorizes a bounded series of new rounds. The
// token budget, unlike the round bound, belongs to the entire objective.
const MAX_GOAL_ROUNDS = 8;
const resumableStatuses = new Set(["paused", "blocked", "usageLimited", "budgetLimited"]);

export function canResumeGoal(
  goal: ConversationGoal,
  afterTurnId?: string,
): boolean {
  if (goal.codexThreadId !== null) return !afterTurnId && resumableStatuses.has(goal.status);
  if (goal.activeTurnId || (goal.tokenBudget !== null && goal.tokensUsed >= goal.tokenBudget)) return false;
  return afterTurnId
    ? goal.status === "active" && goal.continuationAfterTurnId === afterTurnId && goal.managedRounds < MAX_GOAL_ROUNDS
    : resumableStatuses.has(goal.status);
}

export function continuationKey(turnId: string): string {
  return `goal-continue:${turnId}`;
}

/** Called only after claiming the start intent under the conversation lock. */
export async function projectManagedGoal(
  tx: Prisma.TransactionClient,
  intent: {
    conversationId: string;
    ownerId: string;
    projectionTurnId: string;
    createdAt: Date;
    goalObjective: string | null;
    goalTokenBudget: bigint | null;
    idempotencyKey: string | null;
  },
): Promise<{ automatic: boolean }> {
  const { conversationId, ownerId, goalObjective, goalTokenBudget } = intent;
  if (!goalObjective) throw new AppError("CONFLICT");
  const previous = await tx.conversationGoal.findUnique({ where: { conversationId } });
  const resume = previous && previous.status !== "complete" ? previous : null;
  const automatic = !!resume?.continuationAfterTurnId &&
    intent.idempotencyKey === continuationKey(resume.continuationAfterTurnId);
  if (
    (previous && (previous.ownerId !== ownerId || previous.codexThreadId !== null)) ||
    (resume && (resume.objective !== goalObjective || resume.tokenBudget !== goalTokenBudget ||
      !canResumeGoal(resume, automatic ? resume.continuationAfterTurnId ?? undefined : undefined)))
  ) throw new AppError("CONFLICT");

  const data = {
    codexThreadId: null,
    activeTurnId: intent.projectionTurnId,
    objective: goalObjective,
    tokenBudget: goalTokenBudget,
    status: "active",
    tokensUsed: resume?.tokensUsed ?? 0n,
    timeUsedSeconds: resume?.timeUsedSeconds ?? 0n,
    managedRounds: automatic && resume ? resume.managedRounds + 1 : 1,
    continuationAfterTurnId: null,
    nativeCreatedAt: resume?.nativeCreatedAt ?? intent.createdAt,
    nativeUpdatedAt: intent.createdAt,
  };
  await tx.conversationGoal.upsert({
    where: { conversationId },
    create: { conversationId, ownerId, ...data },
    update: data,
  });
  return { automatic };
}

type GoalTurn = Pick<ConversationTurn, "id" | "conversationId" | "submittedBy" | "startedAt" | "interruptRequestedAt">;

function settledStatus(
  goal: ConversationGoal,
  turn: GoalTurn,
  terminal: "completed" | "interrupted" | "failed",
  outcome: HarnessGoalOutcome | undefined,
  tokens: bigint,
): ThreadGoal["status"] {
  if (turn.interruptRequestedAt || terminal === "interrupted") return "paused";
  if (terminal !== "completed") return "blocked";
  if (outcome === "complete") return "complete";
  if (outcome !== "continue") return "blocked";
  if (goal.tokenBudget !== null) {
    if (tokens === 0n) return "usageLimited";
    if (goal.tokensUsed + tokens >= goal.tokenBudget) return "budgetLimited";
  }
  if (goal.managedRounds >= MAX_GOAL_ROUNDS) return "blocked";
  return "active";
}

/** The successful running -> terminal claim and the next-round marker commit together. */
export async function settleManagedGoal(
  tx: Prisma.TransactionClient,
  turn: GoalTurn,
  terminal: "completed" | "interrupted" | "failed",
  outcome: HarnessGoalOutcome | undefined,
  now = new Date(),
): Promise<boolean> {
  const { conversationId, submittedBy: ownerId, id: activeTurnId } = turn;
  const goal = await tx.conversationGoal.findUnique({ where: { conversationId } });
  if (!goal || goal.ownerId !== ownerId || goal.codexThreadId !== null || goal.activeTurnId !== activeTurnId) {
    return false;
  }
  // The gateway records one deduplicated measurement per request (reported
  // or estimated) before terminal delivery, including requests for tool calls.
  const usage = await tx.modelUsageRecord.aggregate({
    where: { ownerId, conversationId, turnId: activeTurnId, workload: "assistant_response" },
    _sum: { totalTokens: true },
  });
  const tokens = usage._sum.totalTokens ?? 0n;
  const elapsed = BigInt(Math.max(0, Math.ceil((now.getTime() - turn.startedAt.getTime()) / 1000)));
  // Pause/edit/complete wins over a late terminal, while usage is still charged.
  let status = goal.status === "active" ? settledStatus(goal, turn, terminal, outcome, tokens) : goal.status;
  if (status === "active" && await tx.pendingRequest.findFirst({ where: { conversationId }, select: { id: true } })) {
    status = "paused";
  }
  const updated = await tx.conversationGoal.updateMany({
    where: { conversationId, ownerId, codexThreadId: null, activeTurnId },
    data: {
      status,
      activeTurnId: null,
      continuationAfterTurnId: status === "active" ? activeTurnId : null,
      tokensUsed: goal.tokensUsed + tokens,
      timeUsedSeconds: goal.timeUsedSeconds + elapsed,
      nativeUpdatedAt: now,
    },
  });
  return updated.count === 1 && status === "active";
}
