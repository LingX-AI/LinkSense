import { alternativeAiHarnessSchema, runtimeAiHarnessHeader, runtimeWorkspaceHeader, userWorkspacePathSchema } from "@linksense/shared";
import { runtimePlacementForWorkspace } from "../lib/user-runtime-paths.js";
import { settleManagedGoal } from "../modules/conversations/managed-goals.js";
import { settleMonitoringRunStop } from "../modules/automations/monitoring.js";
import { z } from "zod";

import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import type { LinkSenseRedis } from "../adapters/redis.js";
import { nextConversationEventSequence } from "../modules/events/sequence.js";

export const DEPLOYMENT_STOPPED = "DEPLOYMENT_STOPPED";
const deploymentBlockCode = "deployment_stopped";

export function parseDeploymentStopCommand(
  args: string[],
): "interrupt" | "settle" {
  if (args.length === 1 && args[0] === "interrupt") return "interrupt";
  if (
    args.length === 2 &&
    args[0] === "settle" &&
    args[1] === "--runtime-stopped"
  )
    return "settle";
  throw new Error("Expected interrupt or settle --runtime-stopped");
}

const interruptTargetSchema = z.object({
  conversationId: z.uuid(),
  ownerId: z.uuid(),
  turnId: z.string().min(1),
  projection: z.object({
    harness: alternativeAiHarnessSchema,
    runtimeGeneration: z.uuid(),
    workspacePath: userWorkspacePathSchema,
  }).optional(),
});
export type DeploymentInterruptTarget = z.infer<typeof interruptTargetSchema>;

export async function listDeploymentInterruptTargets(
  prisma: PrismaClient,
): Promise<DeploymentInterruptTarget[]> {
  const [turns, intents] = await Promise.all([
    prisma.conversationTurn.findMany({
      where: { status: "running" },
      select: { id: true, conversationId: true, submittedBy: true, codexTurnId: true },
    }),
    prisma.conversationTurnStartIntent.findMany({
      where: { codexTurnId: { not: null } },
      select: { conversationId: true, ownerId: true, codexTurnId: true },
    }),
  ]);
  // The deployment helper runs from the next image *before* migrations.
  // A nullable turn id is the first evidence that the harness column exists.
  const projected = turns.filter((turn) => turn.codexTurnId === null);
  const branches = projected.length ? await prisma.conversation.findMany({
    where: { id: { in: projected.map((turn) => turn.conversationId) }, codexThreadId: null, applicationId: null },
    select: { id: true, ownerId: true, aiHarness: true, runtimeGeneration: true, workspaceRelPath: true },
  }) : [];
  const branchById = new Map(branches.map((branch) => [branch.id, branch]));
  const targets = z.array(interruptTargetSchema).parse([
    ...turns.flatMap((turn): DeploymentInterruptTarget[] => {
      const ownerId = turn.submittedBy;
      const conversationId = turn.conversationId;
      if (turn.codexTurnId !== null) return [{ conversationId, ownerId, turnId: turn.codexTurnId }];
      const branch = branchById.get(conversationId);
      if (!branch || branch.ownerId !== ownerId) return [];
      const harness = alternativeAiHarnessSchema.safeParse(branch.aiHarness);
      if (!harness.success) return [];
      const placement = runtimePlacementForWorkspace(ownerId, branch.workspaceRelPath);
      if (placement.serviceSessionId) return [];
      return [{
        conversationId, ownerId, turnId: turn.id,
        projection: { harness: harness.data, runtimeGeneration: branch.runtimeGeneration, workspacePath: placement.workspacePath },
      }];
    }),
    ...intents.map((intent) => ({
      conversationId: intent.conversationId,
      ownerId: intent.ownerId,
      turnId: intent.codexTurnId,
    })),
  ]);
  return [
    ...new Map(
      targets.map((target) => [
        `${target.conversationId}:${target.turnId}`,
        target,
      ]),
    ).values(),
  ];
}

/** Cancellation requests share one deadline; they never wait for model completion. */
export async function interruptDeploymentTasks(
  targets: DeploymentInterruptTarget[],
  options: {
    baseUrl: string;
    secret: string;
    signal: AbortSignal;
    fetcher?: typeof fetch;
  },
): Promise<{ requested: number; unavailable: number }> {
  const fetcher = options.fetcher ?? fetch;
  const outcomes = await Promise.all(
    targets.map(async (target) => {
      try {
        const projection = target.projection;
        const path = projection
          ? `/conversations/${target.conversationId}/turns/start/${target.turnId}/interrupt`
          : `/conversations/${target.conversationId}/turns/interrupt`;
        const response = await fetcher(
          new URL(path, options.baseUrl),
          {
            method: "POST",
            signal: options.signal,
            headers: {
              authorization: `Bearer ${options.secret}`,
              "x-linksense-owner-id": target.ownerId,
              "content-type": "application/json",
              ...(projection ? {
                [runtimeAiHarnessHeader]: projection.harness,
                [runtimeWorkspaceHeader]: projection.workspacePath,
              } : {}),
            },
            body: JSON.stringify(projection
              ? { ownerId: target.ownerId, expectedRuntimeGeneration: projection.runtimeGeneration }
              : { turnId: target.turnId }),
          },
        );
        if (!response.ok) {
          await response.body?.cancel();
          return false;
        }
        const result = z
          .object({
            code: z.enum([
              "TURN_INTERRUPT_REQUESTED",
              "TURN_INTERRUPT_NOT_ACTIVE",
            ]),
          })
          .safeParse(await response.json());
        return result.success;
      } catch {
        return false;
      }
    }),
  );
  return {
    requested: outcomes.filter(Boolean).length,
    unavailable: outcomes.filter((value) => !value).length,
  };
}

/**
 * Offline deployment boundary only: every API, controller and owned worker must
 * be stopped. This records infrastructure termination, not a synthetic native
 * completion. Existing messages/files and already terminal turns are untouched.
 */
export async function settleDeploymentTasks(
  prisma: PrismaClient,
  redis: Pick<LinkSenseRedis, "releaseTurnSlot">,
  now = new Date(),
): Promise<{ turns: number; starts: number; pending: number }> {
  return prisma.$transaction(
    async (tx) => {
      const turns = await tx.conversationTurn.findMany({
        where: { status: "running" },
      });
      // Do not select fields introduced by this release until migrations run.
      const intents = await tx.conversationTurnStartIntent.findMany({
        orderBy: { createdAt: "asc" },
        select: {
          projectionTurnId: true, ownerId: true, conversationId: true, taskKind: true,
          pendingRequestId: true, inputText: true, collaborationMode: true,
          priorityCapabilityIdsJson: true, knowledgeBaseIdsJson: true, attachmentsJson: true,
          idempotencyKey: true, planReviewId: true, planReviewAction: true,
        },
      });
      const goals = await tx.conversationGoal.findMany({
        where: { status: "active" },
        select: { conversationId: true, codexThreadId: true },
      });
      const managedGoals = new Set(goals.filter((goal) => goal.codexThreadId === null).map((goal) => goal.conversationId));
      for (const conversationId of new Set(
        [...turns, ...intents, ...goals].map((item) => item.conversationId),
      )) {
        await tx.auditLog.create({
          data: {
            actorId: null,
            action: "conversation_execution_stopped_for_deployment",
            targetType: "conversation",
            targetId: conversationId,
            result: "success",
            createdAt: now,
            metadataJson: { reason_code: DEPLOYMENT_STOPPED },
          },
        });
      }
      // Retain accepted but not yet projected input as explicitly blocked drafts.
      // Removing its start intent prevents startup recovery from submitting it.
      for (const intent of intents) {
        const projected = await tx.conversationTurn.findUnique({
          where: { id: intent.projectionTurnId },
          select: { id: true },
        });
        // A continuation is already represented by its Goal. An approved
        // implementation is still represented by the pending Plan review.
        // Neither synthetic instruction is a user-authored draft.
        const automatic = intent.taskKind === "goal" && managedGoals.has(intent.conversationId);
        const implementation = intent.planReviewAction === "implement" && intent.planReviewId &&
          await tx.conversationPlanReview.findFirst({
            where: {
              id: intent.planReviewId, conversationId: intent.conversationId, ownerId: intent.ownerId,
              codexItemId: null, status: "pending",
            },
            select: { id: true },
          });
        if (!projected && intent.taskKind !== "compact" && !automatic && !implementation) {
          let pending = intent.pendingRequestId
            ? await tx.pendingRequest.findUnique({
                where: { id: intent.pendingRequestId },
              })
            : null;
          if (
            pending &&
            (pending.conversationId !== intent.conversationId ||
              pending.submittedBy !== intent.ownerId)
          ) {
            throw new Error("Deployment pending request ownership mismatch");
          }
          if (!pending) {
            const latest = await tx.pendingRequest.findFirst({
              where: { conversationId: intent.conversationId },
              orderBy: { queueNo: "desc" },
              select: { queueNo: true },
            });
            pending = await tx.pendingRequest.create({
              data: {
                id: intent.projectionTurnId,
                conversationId: intent.conversationId,
                queueNo: (latest?.queueNo ?? 0n) + 1n,
                submittedBy: intent.ownerId,
                inputText: intent.inputText,
                collaborationMode: intent.collaborationMode,
                priorityCapabilityIdsJson: z
                  .array(z.string())
                  .parse(intent.priorityCapabilityIdsJson),
                knowledgeBaseIdsJson: z
                  .array(z.string())
                  .parse(intent.knowledgeBaseIdsJson),
                status: "blocked_preflight",
                blockCode: deploymentBlockCode,
                idempotencyKey: intent.idempotencyKey,
                lastStartCheckedAt: now,
              },
            });
          }
          const attachments = z
            .array(z.object({ id: z.uuid() }))
            .parse(intent.attachmentsJson);
          await tx.conversationFile.updateMany({
            where: {
              conversationId: intent.conversationId,
              id: { in: attachments.map((file) => file.id) },
              turnId: null,
              kind: "attachment",
            },
            data: { pendingRequestId: pending.id, status: "pending" },
          });
          if (intent.pendingRequestId) {
            await tx.pendingRequest.update({
              where: { id: pending.id },
              data: {
                status: "blocked_preflight",
                blockCode: deploymentBlockCode,
                steerOperationId: null,
                steerTurnId: null,
                lastStartCheckedAt: now,
              },
            });
          }
        }
        // The API is offline. Releasing before deleting leaves a retryable intent
        // if Redis fails; a rolled-back transaction is reconciled on next boot.
        await redis.releaseTurnSlot(
          intent.conversationId,
          intent.projectionTurnId,
        );
        await tx.conversationTurnStartIntent.delete({
          where: { projectionTurnId: intent.projectionTurnId },
          select: { projectionTurnId: true },
        });
      }
      const pending = await tx.pendingRequest.findMany({
        where: {
          status: {
            in: ["waiting_previous_turn", "blocked_overload", "steering"],
          },
        },
      });
      for (const request of pending) {
        await tx.pendingRequest.update({
          where: { id: request.id },
          data: {
            status: "blocked_preflight",
            blockCode: deploymentBlockCode,
            steerOperationId: null,
            steerTurnId: null,
            lastStartCheckedAt: now,
          },
        });
        await appendEvent(
          tx,
          request.conversationId,
          null,
          "conversation.pending_request.updated",
          {
            pending_request_id: request.id,
            status: "blocked_preflight",
            block_code: deploymentBlockCode,
            queue_no: Number(request.queueNo),
            last_start_checked_at: now.toISOString(),
          },
        );
      }
      const turnIds = turns.map((turn) => turn.id);
      await tx.conversationTurnAttempt.updateMany({
        where: { status: { in: ["pending", "running"] } },
        data: {
          status: "failed",
          completedAt: now,
          errorCode: DEPLOYMENT_STOPPED,
        },
      });
      await tx.conversationUserInputRequest.updateMany({
        where: {
          turnId: { in: turnIds },
          status: { in: ["pending", "answering"] },
        },
        data: {
          status: "cancelled",
          resolvedAt: now,
          responseContentJson: Prisma.DbNull,
        },
      });
      await tx.conversationPlanReview.updateMany({
        where: { sourceTurnId: { in: turnIds }, status: "preparing" },
        data: { status: "cancelled", resolvedAt: now },
      });
      for (const turn of turns) {
        if (turn.taskKind === "goal" && turn.codexThreadId === null) {
          await settleManagedGoal(tx, turn, "interrupted", undefined, now);
        }
      }
      // Completed pending plan reviews remain available for an explicit decision.
      await tx.conversationGoal.updateMany({
        where: { status: "active" },
        data: { status: "paused", activeTurnId: null, ...(managedGoals.size ? { continuationAfterTurnId: null } : {}) },
      });
      for (const turn of turns) {
        await tx.conversationTurn.update({
          where: { id: turn.id },
          data: {
            status: "failed",
            completedAt: now,
            errorCode: DEPLOYMENT_STOPPED,
            errorMessage: null,
            interruptRequestedAt: turn.interruptRequestedAt ?? now,
          },
        });
        await tx.conversation.update({
          where: { id: turn.conversationId },
          data: { lastTurnStatus: "failed", completionUnread: true },
          select: { id: true },
        });
        await appendEvent(
          tx,
          turn.conversationId,
          turn.id,
          "conversation.status.changed",
          {
            turn_id: turn.id,
            turn_status: "failed",
            conversation_execution_status: "failed",
          },
        );
        await appendEvent(
          tx,
          turn.conversationId,
          turn.id,
          "conversation.error",
          {
            error_code: DEPLOYMENT_STOPPED,
            message_key: "errors.deploymentStopped",
            retryable: true,
          },
        );
        await tx.auditLog.create({
          data: {
            actorId: null,
            action: "conversation_turn_stopped_for_deployment",
            targetType: "conversation_turn",
            targetId: turn.id,
            result: "success",
            metadataJson: {
              conversation_id: turn.conversationId,
              reason_code: DEPLOYMENT_STOPPED,
            },
          },
        });
        await redis.releaseTurnSlot(turn.conversationId, turn.id);
      }
      const automationRuns = await tx.automationRun.findMany({
        where: {
          completedAt: null,
          OR: [
            { status: { in: ["dispatching", "queued"] } },
            { status: "started", turnId: { in: turnIds } },
          ],
        },
      });
      for (const run of automationRuns) {
        await tx.auditLog.create({
          data: {
            actorId: null,
            action: "automation_run_stopped_for_deployment",
            targetType: "automation_run",
            targetId: run.id,
            result: "success",
            metadataJson: {
              conversation_id: run.conversationId,
              turn_id: run.turnId,
              pending_request_id: run.pendingRequestId,
              reason_code: DEPLOYMENT_STOPPED,
            },
          },
        });
        await tx.automationRun.update({
          where: { id: run.id },
          data: {
            status: "failed",
            turnId: null,
            pendingRequestId: null,
            errorCode: DEPLOYMENT_STOPPED,
            completedAt: now,
          },
        });
        if (run.executionContextJson) await settleMonitoringRunStop(tx, run);
        await tx.automation.updateMany({
          where: {
            id: run.automationId,
            OR: [{ lastRunAt: null }, { lastRunAt: { lte: run.scheduledFor } }],
          },
          data: { lastRunStatus: "failed", lastErrorCode: DEPLOYMENT_STOPPED },
        });
      }
      return {
        turns: turns.length,
        starts: intents.length,
        pending: pending.length,
      };
    },
    { timeout: 60_000 },
  );
}

async function appendEvent(
  tx: Prisma.TransactionClient,
  conversationId: string,
  turnId: string | null,
  eventType: string,
  payload: Prisma.InputJsonObject,
): Promise<void> {
  const sequenceNo = await nextConversationEventSequence(tx, conversationId);
  await tx.conversationEvent.create({
    data: {
      conversationId,
      turnId,
      sequenceNo,
      eventType,
      visibility: "user_visible",
      payloadJson: { schema_version: 1, ...payload },
      sseEventId: `${conversationId}:${sequenceNo}`,
    },
  });
}
