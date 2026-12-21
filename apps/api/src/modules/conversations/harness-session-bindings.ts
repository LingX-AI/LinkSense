import { randomUUID } from "node:crypto";

import {
  harnessAgentId,
  type HarnessSessionBinding,
  type HarnessSessionBindingPhase,
  type RunnerHarnessSessionAdvanceInput,
  type RunnerHarnessSessionAdvanceResult,
  type RunnerHarnessSessionAttachInput,
  type RunnerHarnessSessionAttachResult,
  type RunnerHarnessSessionReserveInput,
  type RunnerHarnessSessionReserveResult,
} from "@linksense/shared";

import type {
  Conversation,
  HarnessSessionBinding as HarnessSessionBindingRow,
  Prisma,
  PrismaClient,
} from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";

type ConversationLockClient = Pick<Prisma.TransactionClient, "$queryRaw">;

/** Only the runtime resolution path needed before a binding is executable. */
export interface HarnessSessionModelRuntimeResolver {
  resolveRuntime(ownerId: string, conversationId?: string): Promise<unknown>;
}

function toBinding(row: HarnessSessionBindingRow): HarnessSessionBinding {
  return {
    ownerId: row.ownerId,
    conversationId: row.conversationId,
    runtimeGeneration: row.runtimeGeneration,
    harness: row.harness as HarnessSessionBinding["harness"],
    agentId: row.agentId,
    sessionId: row.sessionId,
    sandboxId: row.sandboxId,
    runId: row.runId,
    deploymentId: row.deploymentId,
    projectionTurnId: row.projectionTurnId,
    submissionId: row.submissionId,
    operationFingerprint: row.operationFingerprint,
    phase: row.phase as HarnessSessionBindingPhase,
    revision: row.revision,
    providerRevision: row.providerRevision,
    capabilityGeneration: row.capabilityGeneration,
    mcpGeneration: row.mcpGeneration,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function bindingKeyOf(input: {
  conversationId: string;
  runtimeGeneration: string;
  harness: HarnessSessionBinding["harness"];
}) {
  return {
    conversationId_runtimeGeneration_harness: {
      conversationId: input.conversationId,
      runtimeGeneration: input.runtimeGeneration,
      harness: input.harness,
    },
  };
}

const ALLOWED_PHASE_TRANSITIONS: Record<
  HarnessSessionBindingPhase,
  readonly HarnessSessionBindingPhase[]
> = {
  reserved: ["active", "interrupted", "failed"],
  active: ["idle", "interrupted", "failed"],
  idle: [],
  interrupted: [],
  failed: [],
};

/**
 * LinkSense business-side ownership of World session bindings.
 *
 * The API is the only process allowed to touch these rows. Runner calls these
 * methods through its authenticated internal runner routes; all external SDK
 * work happens outside these transactions.
 */
export class HarnessSessionBindingService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly models?: HarnessSessionModelRuntimeResolver,
  ) {}

  private assertServiceScope(
    conversation: Pick<Conversation, "applicationId">,
    serviceSessionId: string | undefined,
  ): void {
    if (conversation.applicationId === null) {
      if (serviceSessionId !== undefined) throw new AppError("FORBIDDEN");
      return;
    }
    if (serviceSessionId !== conversation.applicationId) {
      throw new AppError("FORBIDDEN");
    }
  }

  private assertConversationIdentity(
    conversation: Conversation,
    input: {
      ownerId: string;
      runtimeGeneration: string;
      harness: HarnessSessionBinding["harness"];
      serviceSessionId?: string | undefined;
    },
    options: { allowArchived: boolean },
  ): void {
    if (conversation.ownerId !== input.ownerId) {
      throw new AppError("CONVERSATION_NOT_FOUND");
    }
    this.assertServiceScope(conversation, input.serviceSessionId);
    if (!options.allowArchived && conversation.archiveStatus !== "active") {
      throw new AppError("CONFLICT");
    }
    if (conversation.runtimeGeneration !== input.runtimeGeneration) {
      throw new AppError("CONFLICT");
    }
    if (conversation.aiHarness !== input.harness) {
      throw new AppError("CONFLICT");
    }
  }

  private async lockConversation(
    tx: ConversationLockClient,
    conversationId: string,
  ): Promise<void> {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM conversations
      WHERE id = ${conversationId}::uuid
      FOR UPDATE
    `;
    if (locked.length !== 1) throw new AppError("CONVERSATION_NOT_FOUND");
  }

  private async loadOwnedConversation(
    tx: Pick<Prisma.TransactionClient, "conversation">,
    ownerId: string,
    conversationId: string,
  ): Promise<Conversation> {
    const conversation = await tx.conversation.findFirst({
      where: { id: conversationId, ownerId },
    });
    if (!conversation) throw new AppError("CONVERSATION_NOT_FOUND");
    return conversation;
  }

  async reserve(
    input: RunnerHarnessSessionReserveInput,
  ): Promise<RunnerHarnessSessionReserveResult> {
    const agentId = harnessAgentId(input.harness);
    return this.prisma.$transaction(async (tx) => {
      await this.lockConversation(tx, input.conversationId);
      const conversation = await this.loadOwnedConversation(
        tx,
        input.ownerId,
        input.conversationId,
      );
      this.assertConversationIdentity(conversation, input, {
        allowArchived: false,
      });

      const key = bindingKeyOf(input);
      const existing = await tx.harnessSessionBinding.findUnique({
        where: key,
      });
      const now = new Date();
      if (existing) {
        if (existing.agentId !== agentId) {
          throw new AppError("CONFLICT");
        }
        if (existing.projectionTurnId === input.projectionTurnId) {
          if (
            existing.operationFingerprint !== input.operationFingerprint ||
            existing.deploymentId !== input.deploymentId
          ) {
            throw new AppError("CONFLICT");
          }
          return { binding: toBinding(existing), created: false };
        }
        if (existing.phase !== "idle") {
          throw new AppError("CONFLICT");
        }
        if (existing.deploymentId !== input.deploymentId) {
          throw new AppError("CONFLICT");
        }
        const previousTurn = await tx.conversationTurn.findUnique({
          where: { id: existing.projectionTurnId },
          select: { status: true, conversationId: true },
        });
        if (
          previousTurn?.conversationId !== input.conversationId ||
          previousTurn.status !== "completed"
        ) {
          throw new AppError("CONFLICT");
        }
        const updated = {
          projectionTurnId: input.projectionTurnId,
          submissionId: null,
          operationFingerprint: input.operationFingerprint,
          providerRevision:
            input.providerRevision === undefined
              ? existing.providerRevision
              : input.providerRevision,
          capabilityGeneration:
            input.capabilityGeneration === undefined
              ? existing.capabilityGeneration
              : input.capabilityGeneration,
          mcpGeneration:
            input.mcpGeneration === undefined
              ? existing.mcpGeneration
              : input.mcpGeneration,
          phase: "reserved" as const,
          revision: existing.revision + 1,
          updatedAt: now,
        };
        const result = await tx.harnessSessionBinding.updateMany({
          where: {
            conversationId: input.conversationId,
            runtimeGeneration: input.runtimeGeneration,
            harness: input.harness,
            revision: existing.revision,
            phase: existing.phase,
          },
          data: updated,
        });
        if (result.count !== 1) throw new AppError("CONFLICT");
        return {
          binding: toBinding({ ...existing, ...updated }),
          created: false,
        };
      }

      const sessionId = randomUUID();
      const row = {
        conversationId: input.conversationId,
        runtimeGeneration: input.runtimeGeneration,
        harness: input.harness,
        ownerId: input.ownerId,
        agentId,
        sessionId,
        sandboxId: sessionId,
        runId: null,
        deploymentId: input.deploymentId,
        projectionTurnId: input.projectionTurnId,
        submissionId: null,
        operationFingerprint: input.operationFingerprint,
        phase: "reserved" as const,
        revision: 1,
        providerRevision: input.providerRevision ?? null,
        capabilityGeneration: input.capabilityGeneration ?? null,
        mcpGeneration: input.mcpGeneration ?? null,
        createdAt: now,
        updatedAt: now,
      };
      const created = await tx.harnessSessionBinding.create({ data: row });
      return { binding: toBinding(created), created: true };
    });
  }

  async advance(
    input: RunnerHarnessSessionAdvanceInput,
  ): Promise<RunnerHarnessSessionAdvanceResult> {
    const agentId = harnessAgentId(input.harness);
    return this.prisma.$transaction(async (tx) => {
      await this.lockConversation(tx, input.conversationId);
      const conversation = await this.loadOwnedConversation(
        tx,
        input.ownerId,
        input.conversationId,
      );
      this.assertConversationIdentity(conversation, input, {
        allowArchived: true,
      });
      const key = bindingKeyOf(input);
      const existing = await tx.harnessSessionBinding.findUnique({
        where: key,
      });
      if (!existing || existing.agentId !== agentId) {
        throw new AppError("CONFLICT");
      }
      if (existing.projectionTurnId !== input.projectionTurnId) {
        throw new AppError("CONFLICT");
      }
      if (
        input.runId !== undefined &&
        existing.runId !== null &&
        existing.runId !== input.runId
      ) {
        throw new AppError("CONFLICT");
      }
      if (
        input.submissionId !== undefined &&
        existing.submissionId !== null &&
        existing.submissionId !== input.submissionId
      ) {
        throw new AppError("CONFLICT");
      }

      const storedPhase = existing.phase as HarnessSessionBindingPhase;
      const targetRunId = input.runId ?? existing.runId;
      const targetSubmissionId = input.submissionId ?? existing.submissionId;
      const targetPhase: HarnessSessionBindingPhase =
        input.phase ?? storedPhase;
      if (targetPhase !== storedPhase) {
        if (!ALLOWED_PHASE_TRANSITIONS[storedPhase].includes(targetPhase)) {
          throw new AppError("CONFLICT");
        }
      }
      if (targetPhase === "active" && targetRunId === null) {
        throw new AppError("CONFLICT");
      }

      const changed =
        targetRunId !== existing.runId ||
        targetSubmissionId !== existing.submissionId ||
        targetPhase !== storedPhase;
      if (!changed) {
        // A retried receipt is idempotent even after its revision was bumped.
        return { binding: toBinding(existing), applied: false };
      }
      if (existing.revision !== input.expectedRevision) {
        throw new AppError("CONFLICT");
      }

      const updated = {
        runId: targetRunId,
        submissionId: targetSubmissionId,
        phase: targetPhase,
        revision: existing.revision + 1,
        updatedAt: new Date(),
      };
      const result = await tx.harnessSessionBinding.updateMany({
        where: {
          conversationId: input.conversationId,
          runtimeGeneration: input.runtimeGeneration,
          harness: input.harness,
          revision: existing.revision,
          phase: existing.phase,
          runId: existing.runId,
        },
        data: updated,
      });
      if (result.count !== 1) throw new AppError("CONFLICT");
      return {
        binding: toBinding({ ...existing, ...updated }),
        applied: true,
      };
    });
  }

  async attach(
    input: RunnerHarnessSessionAttachInput,
  ): Promise<RunnerHarnessSessionAttachResult> {
    const conversation = await this.prisma.conversation.findFirst({
      where: { id: input.conversationId, ownerId: input.ownerId },
    });
    if (!conversation) throw new AppError("CONVERSATION_NOT_FOUND");
    this.assertServiceScope(conversation, input.serviceSessionId);

    const terminated = (
      reasonCode: string,
      binding: HarnessSessionBinding | null = null,
    ): RunnerHarnessSessionAttachResult => ({
      disposition: "terminated",
      reasonCode,
      binding,
    });
    const unavailable = (
      reasonCode: string,
      binding: HarnessSessionBinding | null = null,
    ): RunnerHarnessSessionAttachResult => ({
      disposition: "unavailable",
      reasonCode,
      binding,
    });

    if (conversation.archiveStatus !== "active") {
      return terminated("conversation_inactive");
    }
    if (conversation.runtimeGeneration !== input.runtimeGeneration) {
      return terminated("stale_runtime_generation");
    }
    if (conversation.aiHarness !== input.harness) {
      return terminated("harness_mismatch");
    }
    const row = await this.prisma.harnessSessionBinding.findUnique({
      where: bindingKeyOf(input),
    });
    if (!row) return terminated("binding_missing");
    const binding = toBinding(row);
    if (binding.ownerId !== conversation.ownerId) {
      return terminated("owner_mismatch", binding);
    }
    if (binding.deploymentId !== input.deploymentId) {
      return unavailable("deployment_incompatible", binding);
    }
    if (binding.agentId !== harnessAgentId(input.harness)) {
      return unavailable("agent_incompatible", binding);
    }
    if (binding.phase === "interrupted" || binding.phase === "failed") {
      return terminated("binding_terminated", binding);
    }

    const turn = await this.prisma.conversationTurn.findUnique({
      where: { id: binding.projectionTurnId },
      select: {
        status: true,
        conversationId: true,
        submittedBy: true,
      },
    });
    if (
      turn &&
      (turn.conversationId !== conversation.id ||
        turn.submittedBy !== conversation.ownerId)
    ) {
      return terminated("turn_scope_mismatch", binding);
    }

    if (turn) {
      if (turn.status === "running") {
        if (binding.phase !== "reserved" && binding.phase !== "active") {
          return unavailable("binding_phase_mismatch", binding);
        }
        return this.resolveExecutable(conversation, binding);
      }
      if (turn.status === "completed") {
        // Business state is final; callers may only replay the projection.
        return {
          disposition: "redeliver",
          reasonCode: null,
          binding,
        };
      }
      return terminated("turn_terminated", binding);
    }

    const intent = await this.prisma.conversationTurnStartIntent.findUnique({
      where: { projectionTurnId: binding.projectionTurnId },
      select: {
        ownerId: true,
        conversationId: true,
        runtimeGeneration: true,
      },
    });
    if (
      !intent ||
      intent.ownerId !== conversation.ownerId ||
      intent.conversationId !== conversation.id ||
      intent.runtimeGeneration !== conversation.runtimeGeneration
    ) {
      return unavailable("business_turn_missing", binding);
    }
    if (binding.phase !== "reserved" && binding.phase !== "active") {
      return unavailable("binding_phase_mismatch", binding);
    }
    return this.resolveExecutable(conversation, binding);
  }

  private async resolveExecutable(
    conversation: Pick<Conversation, "id" | "ownerId">,
    binding: HarnessSessionBinding,
  ): Promise<RunnerHarnessSessionAttachResult> {
    if (this.models) {
      try {
        await this.models.resolveRuntime(conversation.ownerId, conversation.id);
      } catch {
        return {
          disposition: "unavailable",
          reasonCode: "provider_unavailable",
          binding,
        };
      }
    }
    return { disposition: "executable", reasonCode: null, binding };
  }
}