import { randomUUID } from "node:crypto";

import {
  ARTIFACT_DELIVERY_FAILED,
  HARNESS_SESSION_DEFAULT_LEASE_TTL_MS,
  harnessAgentId,
  harnessExecutionScopeSchema,
  isResumableHarnessFailureCode,
  turnStatusSchema,
  type HarnessExecutionScope,
  type HarnessSessionBinding,
  type HarnessSessionBindingPhase,
  type RunnerHarnessPendingRunInput,
  type RunnerHarnessPendingRunResult,
  type RunnerHarnessSessionAdvanceInput,
  type RunnerHarnessSessionAdvanceResult,
  type RunnerHarnessSessionAttachInput,
  type RunnerHarnessSessionAttachResult,
  type RunnerHarnessSessionClaimInput,
  type RunnerHarnessSessionClaimResult,
  type RunnerHarnessRecoveryRuntime,
  type RunnerHarnessSessionRecoverInput,
  type RunnerHarnessSessionReleaseInput,
  type RunnerHarnessSessionReleaseResult,
  type RunnerHarnessSessionReserveInput,
  type RunnerHarnessSessionReserveResult,
  type RunnerHarnessSessionRouteInput,
  type RunnerHarnessSessionRouteResult,
} from "@linksense/shared";

import {
  Prisma,
  type Conversation,
  type HarnessSessionBinding as HarnessSessionBindingRow,
  type PrismaClient,
} from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";
import type { ConversationService } from "./service.js";

type ConversationLockClient = Pick<Prisma.TransactionClient, "$queryRaw">;

/** Only the runtime resolution path needed before a binding is executable. */
export interface HarnessSessionModelRuntimeResolver {
  resolveRuntime(ownerId: string, conversationId?: string): Promise<unknown>;
}

function parseExecutionScope(value: unknown): HarnessExecutionScope | null {
  if (value === null || value === undefined) return null;
  const parsed = harnessExecutionScopeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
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
    ownerInstanceId: row.ownerInstanceId ?? null,
    ownerLeaseEpoch: row.ownerLeaseEpoch ?? 0,
    ownerLeaseExpiresAt: row.ownerLeaseExpiresAt?.toISOString() ?? null,
    runIncarnationId: row.runIncarnationId ?? null,
    executionScope: parseExecutionScope(row.executionScopeJson),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function leaseTtlMs(value: number | undefined): number {
  return value ?? HARNESS_SESSION_DEFAULT_LEASE_TTL_MS;
}

/**
 * Computes the next lease state. Active/reserved bindings cannot be stolen
 * while their owner lease is live. A new projection is admitted only after
 * the previous turn settles and uses a new fencing epoch.
 */
function acquireLease(
  existing: Pick<
    HarnessSessionBindingRow,
    "ownerInstanceId" | "ownerLeaseEpoch" | "ownerLeaseExpiresAt" | "phase"
  >,
  ownerInstanceId: string,
  ttlMs: number,
  now: Date,
  newProjection = false,
): {
  ownerInstanceId: string;
  ownerLeaseEpoch: number;
  ownerLeaseExpiresAt: Date;
} | null {
  const currentOwner = existing.ownerInstanceId ?? null;
  const currentEpoch = existing.ownerLeaseEpoch ?? 0;
  const expiresAt = existing.ownerLeaseExpiresAt;
  const leaseLive = currentOwner !== null && expiresAt !== null && expiresAt.getTime() > now.getTime();
  if (currentOwner === ownerInstanceId) {
    return {
      ownerInstanceId,
      ownerLeaseEpoch: newProjection ? currentEpoch + 1 : currentEpoch,
      ownerLeaseExpiresAt: new Date(now.getTime() + ttlMs),
    };
  }
  if (leaseLive && existing.phase !== "idle" && !newProjection) return null;
  return {
    ownerInstanceId,
    ownerLeaseEpoch: currentEpoch + 1,
    ownerLeaseExpiresAt: new Date(now.getTime() + ttlMs),
  };
}

function sameExecutionScope(
  existing: unknown,
  incoming: HarnessExecutionScope,
): boolean {
  const stored = parseExecutionScope(existing);
  return stored !== null &&
    stored.workspace === incoming.workspace &&
    stored.workspaceHeader === incoming.workspaceHeader &&
    stored.sandboxId === incoming.sandboxId &&
    stored.model === incoming.model &&
    stored.modelProviderRevision === incoming.modelProviderRevision &&
    stored.protectionRevision === incoming.protectionRevision &&
    stored.privacyMaskingRevision === incoming.privacyMaskingRevision &&
    stored.readableAttachmentPathsFingerprint === incoming.readableAttachmentPathsFingerprint;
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

const terminalTurnStatusSchema = turnStatusSchema.exclude(["running"]);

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
    private readonly recovery?: Pick<ConversationService, "resolveHarnessSessionRecoveryRuntime">,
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
      runtimeGeneration?: string | undefined;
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
    if (input.runtimeGeneration !== undefined && conversation.runtimeGeneration !== input.runtimeGeneration) {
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

  async route(
    input: RunnerHarnessSessionRouteInput,
  ): Promise<RunnerHarnessSessionRouteResult> {
    const { ownerId, conversationId } = input;
    return this.prisma.$transaction(async (tx) => {
      await this.lockConversation(tx, conversationId);
      const conversation = await this.loadOwnedConversation(tx, ownerId, conversationId);
      this.assertConversationIdentity(conversation, input, { allowArchived: false });
      const binding = await tx.harnessSessionBinding.findUnique({
        where: bindingKeyOf({ ...input, runtimeGeneration: conversation.runtimeGeneration }),
        select: { ownerId: true },
      });
      if (binding) {
        if (binding.ownerId !== ownerId) throw new AppError("CONFLICT");
        return { backend: "world" };
      }
      if (
        conversation.codexThreadId !== null ||
        await tx.conversationTurn.findFirst({ where: { conversationId }, select: { id: true } }) ||
        await tx.conversationMessage.findFirst({ where: { conversationId }, select: { id: true } })
      ) {
        return { backend: "legacy" };
      }
      return { backend: "unbound" };
    });
  }

  /** A positive result only defers queue delivery. It never grants execution. */
  async pendingRun(input: RunnerHarnessPendingRunInput): Promise<RunnerHarnessPendingRunResult> {
    const binding = await this.prisma.harnessSessionBinding.findUnique({
      where: { runId: input.runId },
      select: {
        deploymentId: true, ownerId: true, conversationId: true,
        runtimeGeneration: true, harness: true, phase: true,
      },
    });
    if (!binding || binding.deploymentId !== input.deploymentId ||
        (binding.phase !== "active" && binding.phase !== "reserved")) {
      return { pending: false };
    }
    const conversation = await this.prisma.conversation.findFirst({
      where: { id: binding.conversationId, ownerId: binding.ownerId },
      select: { archiveStatus: true, runtimeGeneration: true, aiHarness: true },
    });
    return {
      pending: conversation?.archiveStatus === "active" &&
        conversation.runtimeGeneration === binding.runtimeGeneration &&
        conversation.aiHarness === binding.harness,
    };
  }

  async recover(
    input: RunnerHarnessSessionRecoverInput,
  ): Promise<RunnerHarnessRecoveryRuntime> {
    const original = await this.loadRecoveryState(input);
    if (!this.recovery) throw new AppError("RUNNER_UNAVAILABLE");
    const runtime = await this.recovery.resolveHarnessSessionRecoveryRuntime(
      original.conversation,
      original.state,
      input.harness,
    );
    if (
      runtime.model !== input.model ||
      runtime.reasoningEffort !== input.reasoningEffort ||
      runtime.modelProvider.revision !== original.scope.modelProviderRevision ||
      runtime.modelProvider.privacyMasking?.policy_revision !== original.scope.protectionRevision ||
      (runtime.modelProvider.privacyMasking?.revision ?? null) !== original.scope.privacyMaskingRevision
    ) {
      throw new AppError("CONFLICT");
    }

    // Resolution can take place outside the transaction. Refresh the fence
    // before handing any credentials back to the Controller.
    const current = await this.loadRecoveryState(input);
    if (
      current.revision !== original.revision ||
      current.state.taskKind !== original.state.taskKind ||
      current.state.collaborationMode !== original.state.collaborationMode ||
      current.conversation.applicationVersionId !== original.conversation.applicationVersionId ||
      current.conversation.applicationChannel !== original.conversation.applicationChannel ||
      current.conversation.interactiveApplicationPackageId !== original.conversation.interactiveApplicationPackageId ||
      current.conversation.workspaceRelPath !== original.conversation.workspaceRelPath
    ) {
      throw new AppError("CONFLICT");
    }
    return runtime;
  }

  private async loadRecoveryState(input: RunnerHarnessSessionRecoverInput) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockConversation(tx, input.conversationId);
      const conversation = await this.loadOwnedConversation(tx, input.ownerId, input.conversationId);
      this.assertConversationIdentity(conversation, input, { allowArchived: false });
      const binding = await tx.harnessSessionBinding.findUnique({ where: bindingKeyOf(input) });
      const scope = parseExecutionScope(binding?.executionScopeJson);
      if (
        !binding ||
        binding.ownerId !== input.ownerId ||
        binding.agentId !== harnessAgentId(input.harness) ||
        binding.phase !== "active" ||
        binding.projectionTurnId !== input.projectionTurnId ||
        binding.runId === null ||
        binding.ownerInstanceId !== input.ownerInstanceId ||
        binding.ownerLeaseEpoch !== input.ownerLeaseEpoch ||
        !binding.ownerLeaseExpiresAt ||
        binding.ownerLeaseExpiresAt.getTime() <= Date.now() ||
        !scope ||
        scope.sandboxId !== binding.sandboxId ||
        scope.model !== input.model ||
        scope.modelProviderRevision === undefined ||
        String(scope.modelProviderRevision) !== binding.providerRevision ||
        scope.privacyMaskingRevision === undefined
      ) {
        throw new AppError("CONFLICT");
      }

      const stateFields = {
        taskKind: true, collaborationMode: true,
        model: true, reasoningEffort: true, capabilityGeneration: true,
        capabilitiesJson: true, mcpGeneration: true, mcpServersJson: true,
      } as const;
      const turn = await tx.conversationTurn.findUnique({
        where: { id: input.projectionTurnId },
        select: {
          ...stateFields, conversationId: true, submittedBy: true, status: true,
          codexThreadId: true, codexTurnId: true, interruptRequestedAt: true,
        },
      });
      if (turn && (
        turn.conversationId !== input.conversationId ||
        turn.submittedBy !== input.ownerId ||
        turn.status !== "running" ||
        turn.codexThreadId !== null ||
        turn.codexTurnId !== null ||
        turn.interruptRequestedAt !== null
      )) {
        throw new AppError("CONFLICT");
      }
      const intent = turn ? null : await tx.conversationTurnStartIntent.findUnique({
        where: { projectionTurnId: input.projectionTurnId },
        select: {
          ...stateFields, ownerId: true, conversationId: true, runtimeGeneration: true,
          aiHarness: true, applicationId: true, runnerStatus: true,
        },
      });
      if (intent && (
        intent.ownerId !== input.ownerId ||
        intent.conversationId !== input.conversationId ||
        intent.runtimeGeneration !== input.runtimeGeneration ||
        intent.aiHarness !== input.harness ||
        intent.applicationId !== conversation.applicationId ||
        (intent.runnerStatus !== "prepared" && intent.runnerStatus !== "runner_succeeded")
      )) {
        throw new AppError("CONFLICT");
      }
      const state = turn ?? intent;
      if (
        !state ||
        state.model !== input.model ||
        state.reasoningEffort !== input.reasoningEffort ||
        state.capabilityGeneration !== binding.capabilityGeneration ||
        state.mcpGeneration !== binding.mcpGeneration
      ) {
        throw new AppError("CONFLICT");
      }
      const { taskKind, collaborationMode, model, reasoningEffort, capabilityGeneration, capabilitiesJson, mcpGeneration, mcpServersJson } = state;
      return {
        conversation,
        state: { taskKind, collaborationMode, model, reasoningEffort, capabilityGeneration, capabilitiesJson, mcpGeneration, mcpServersJson },
        scope,
        revision: binding.revision,
      };
    });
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
        if (existing.agentId !== agentId || existing.ownerId !== input.ownerId) {
          throw new AppError("CONFLICT");
        }
        const terminal = existing.phase === "failed" || existing.phase === "interrupted";
        if (existing.projectionTurnId === input.projectionTurnId) {
          if (
            existing.operationFingerprint !== input.operationFingerprint ||
            existing.deploymentId !== input.deploymentId
          ) {
            throw new AppError("CONFLICT");
          }
          if (terminal || input.ownerInstanceId === undefined) {
            return { binding: toBinding(existing), created: false };
          }
          const lease = acquireLease(existing, input.ownerInstanceId, leaseTtlMs(input.leaseTtlMs), now);
          if (!lease) throw new AppError("CONFLICT");
          const updated = {
            ...lease,
            updatedAt: now,
          };
          const result = await tx.harnessSessionBinding.updateMany({
            where: {
              conversationId: input.conversationId,
              runtimeGeneration: input.runtimeGeneration,
              harness: input.harness,
              revision: existing.revision,
            },
            data: updated,
          });
          if (result.count !== 1) throw new AppError("CONFLICT");
          return {
            binding: toBinding({ ...existing, ...updated }),
            created: false,
          };
        }
        // A pre-launch crash can leave a previous round's runId on a fresh
        // reservation. Only an untouched reservation can reuse that run.
        const expiredReservation = existing.phase === "reserved" &&
          existing.submissionId === null && existing.runIncarnationId === null &&
          existing.executionScopeJson === null &&
          (!existing.ownerLeaseExpiresAt || existing.ownerLeaseExpiresAt <= now);
        const replacing = terminal || expiredReservation;
        const rotateSession = terminal || (expiredReservation && existing.runId === null);
        if (
          (!replacing && existing.phase !== "idle") ||
          (!rotateSession && existing.deploymentId !== input.deploymentId)
        ) {
          throw new AppError("CONFLICT");
        }
        const previousTurn = await tx.conversationTurn.findUnique({
          where: { id: existing.projectionTurnId },
          select: { status: true, errorCode: true, conversationId: true, submittedBy: true },
        });
        if (previousTurn && (
          previousTurn.conversationId !== input.conversationId ||
          previousTurn.submittedBy !== input.ownerId ||
          !terminalTurnStatusSchema.safeParse(previousTurn.status).success
        )) {
          throw new AppError("CONFLICT");
        }
        // The API can mark delivery as failed after the Runner has finished the
        // turn. A new request can reuse the idle session without replaying it.
        const resumableFailure = previousTurn?.status === "failed" &&
          (isResumableHarnessFailureCode(previousTurn.errorCode) ||
            previousTurn.errorCode === ARTIFACT_DELIVERY_FAILED);
        if (!replacing && previousTurn?.status !== "completed" && !resumableFailure) {
          throw new AppError("CONFLICT");
        }
        if (replacing) {
          const nextIntent = await tx.conversationTurnStartIntent.findUnique({
            where: { projectionTurnId: input.projectionTurnId },
            select: {
              ownerId: true, conversationId: true, runtimeGeneration: true,
              aiHarness: true, applicationId: true, runnerStatus: true,
            },
          });
          if (
            nextIntent?.ownerId !== input.ownerId ||
            nextIntent.conversationId !== input.conversationId ||
            nextIntent.runtimeGeneration !== input.runtimeGeneration ||
            nextIntent.aiHarness !== input.harness ||
            nextIntent.applicationId !== conversation.applicationId ||
            nextIntent.runnerStatus !== "prepared" ||
            ((!previousTurn || expiredReservation) && await tx.conversationTurnStartIntent.findUnique({
              where: { projectionTurnId: existing.projectionTurnId },
              select: { projectionTurnId: true },
            }))
          ) {
            throw new AppError("CONFLICT");
          }
        }
        // A new projection fences the old one even with the same owner.
        const lease = input.ownerInstanceId === undefined
          ? {}
          : acquireLease(existing, input.ownerInstanceId, leaseTtlMs(input.leaseTtlMs), now, true);
        if (!lease) throw new AppError("CONFLICT");
        const sessionId = rotateSession ? randomUUID() : existing.sessionId;
        const updated = {
          projectionTurnId: input.projectionTurnId,
          ...(rotateSession ? {
            sessionId,
            sandboxId: sessionId,
            runId: null,
            deploymentId: input.deploymentId,
          } : {}),
          ...(replacing ? {
            ownerInstanceId: null,
            ownerLeaseExpiresAt: null,
            ownerLeaseEpoch: (existing.ownerLeaseEpoch ?? 0) + 1,
          } : {}),
          submissionId: null,
          runIncarnationId: null,
          executionScopeJson: Prisma.DbNull,
          operationFingerprint: input.operationFingerprint,
          providerRevision: input.providerRevision === undefined && !rotateSession
            ? existing.providerRevision : input.providerRevision ?? null,
          capabilityGeneration: input.capabilityGeneration === undefined && !rotateSession
            ? existing.capabilityGeneration : input.capabilityGeneration ?? null,
          mcpGeneration: input.mcpGeneration === undefined && !rotateSession
            ? existing.mcpGeneration : input.mcpGeneration ?? null,
          ...lease,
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
          binding: toBinding({ ...existing, ...updated, executionScopeJson: null }),
          created: false,
        };
      }

      const sessionId = randomUUID();
      const initialLease = input.ownerInstanceId === undefined
        ? {}
        : {
            ownerInstanceId: input.ownerInstanceId,
            ownerLeaseEpoch: 1,
            ownerLeaseExpiresAt: new Date(
              now.getTime() + leaseTtlMs(input.leaseTtlMs),
            ),
          };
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
        runIncarnationId: null,
        executionScopeJson: Prisma.DbNull,
        ...initialLease,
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
      if (input.expectedLeaseEpoch !== undefined) {
        if ((existing.ownerLeaseEpoch ?? 0) !== input.expectedLeaseEpoch) {
          throw new AppError("CONFLICT");
        }
        if (
          input.expectedOwnerInstanceId !== undefined &&
          existing.ownerInstanceId !== input.expectedOwnerInstanceId
        ) {
          throw new AppError("CONFLICT");
        }
        if (
          !existing.ownerInstanceId ||
          existing.ownerLeaseExpiresAt === null ||
          existing.ownerLeaseExpiresAt.getTime() <= Date.now()
        ) {
          throw new AppError("CONFLICT");
        }
      }
      if (
        input.executionScope !== undefined &&
        existing.executionScopeJson !== null &&
        !sameExecutionScope(existing.executionScopeJson, input.executionScope)
      ) {
        throw new AppError("CONFLICT");
      }
      if (
        input.runIncarnationId !== undefined &&
        existing.runIncarnationId !== null &&
        existing.runIncarnationId !== input.runIncarnationId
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

      const targetRunIncarnationId =
        input.runIncarnationId ?? existing.runIncarnationId ?? null;
      const changed =
        targetRunId !== existing.runId ||
        targetSubmissionId !== existing.submissionId ||
        targetPhase !== storedPhase ||
        targetRunIncarnationId !== (existing.runIncarnationId ?? null) ||
        (input.executionScope !== undefined &&
          !sameExecutionScope(existing.executionScopeJson, input.executionScope));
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
        runIncarnationId: targetRunIncarnationId,
        ...(input.executionScope === undefined
          ? {}
          : { executionScopeJson: input.executionScope as Prisma.InputJsonValue }),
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
        binding: toBinding({ ...existing, ...updated } as HarnessSessionBindingRow),
        applied: true,
      };
    });
  }

  async claim(
    input: RunnerHarnessSessionClaimInput,
  ): Promise<RunnerHarnessSessionClaimResult> {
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
      const existing = await tx.harnessSessionBinding.findUnique({
        where: bindingKeyOf(input),
      });
      if (
        !existing ||
        existing.agentId !== agentId ||
        existing.ownerId !== input.ownerId ||
        existing.deploymentId !== input.deploymentId ||
        (input.projectionTurnId !== undefined && existing.projectionTurnId !== input.projectionTurnId)
      ) {
        throw new AppError("CONFLICT");
      }
      if (existing.phase === "interrupted" || existing.phase === "failed") {
        return { binding: toBinding(existing), acquired: false };
      }
      const now = new Date();
      const lease = acquireLease(
        existing,
        input.ownerInstanceId,
        leaseTtlMs(input.leaseTtlMs),
        now,
      );
      if (!lease) throw new AppError("CONFLICT");
      const updated = { ...lease, updatedAt: now };
      const result = await tx.harnessSessionBinding.updateMany({
        where: {
          conversationId: input.conversationId,
          runtimeGeneration: input.runtimeGeneration,
          harness: input.harness,
          revision: existing.revision,
        },
        data: updated,
      });
      if (result.count !== 1) throw new AppError("CONFLICT");
      return { binding: toBinding({ ...existing, ...updated }), acquired: true };
    });
  }

  async release(
    input: RunnerHarnessSessionReleaseInput,
  ): Promise<RunnerHarnessSessionReleaseResult> {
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
      const existing = await tx.harnessSessionBinding.findUnique({
        where: bindingKeyOf(input),
      });
      if (
        !existing ||
        existing.agentId !== agentId ||
        existing.deploymentId !== input.deploymentId
      ) {
        throw new AppError("CONFLICT");
      }
      if (
        existing.ownerInstanceId !== input.ownerInstanceId ||
        (existing.ownerLeaseEpoch ?? 0) !== input.ownerLeaseEpoch
      ) {
        throw new AppError("CONFLICT");
      }
      if (existing.ownerInstanceId === null) {
        return { binding: toBinding(existing) };
      }
      const updated = {
        ownerInstanceId: null,
        ownerLeaseExpiresAt: null,
        updatedAt: new Date(),
      };
      const result = await tx.harnessSessionBinding.updateMany({
        where: {
          conversationId: input.conversationId,
          runtimeGeneration: input.runtimeGeneration,
          harness: input.harness,
          revision: existing.revision,
          ownerInstanceId: input.ownerInstanceId,
          ownerLeaseEpoch: input.ownerLeaseEpoch,
        },
        data: updated,
      });
      if (result.count !== 1) throw new AppError("CONFLICT");
      return { binding: toBinding({ ...existing, ...updated }) };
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
    if (input.ownerInstanceId !== undefined) {
      const leaseExpiresAt = binding.ownerLeaseExpiresAt
        ? Date.parse(binding.ownerLeaseExpiresAt)
        : Number.NaN;
      if (
        binding.ownerInstanceId !== input.ownerInstanceId ||
        !Number.isFinite(leaseExpiresAt) ||
        leaseExpiresAt <= Date.now()
      ) {
        return unavailable("lease_unavailable", binding);
      }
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
