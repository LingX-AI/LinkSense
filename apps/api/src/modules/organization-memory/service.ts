import { randomUUID } from "node:crypto";

import {
  organizationMemoryProposalSchema,
  organizationMemoryWithdrawalSchema,
  type AdminOrganizationMemorySnapshot,
  type OrganizationMemoryChange,
  type OrganizationMemoryEntry,
  type OrganizationMemoryProposal,
  type OrganizationMemoryProposalList,
  type OrganizationMemoryReviewInput,
  type OrganizationMemorySettingsInput,
  type OrganizationMemorySnapshot,
  type OrganizationMemoryWithdrawal,
} from "@linksense/shared";

import type { OrganizationMemoryRevision, OrganizationMemoryWithdrawal as StoredWithdrawal } from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";
import { translateBackend } from "../../lib/i18n.js";
import { normalizeLocale } from "../../lib/locale.js";
import type { AuditContext } from "../audit/service.js";
import type { MemoryTaskActor, OrganizationMemoryRepository, OrganizationMemoryStore } from "./repository.js";

type ProposalConfirmation = {
  message: string;
  decision_label: string;
  approve_label: string;
  reject_label: string;
  applies_to_label: string;
};

type ProposalSubmissionOrigin =
  | { source: "member"; previousProposalId?: string }
  | { source: "core_mcp"; submissionId: string; turnId: string };

export class OrganizationMemoryService {
  constructor(private readonly repository: OrganizationMemoryRepository) {}

  snapshot(): Promise<OrganizationMemorySnapshot> {
    return this.repository.read(async (store) => {
      const enabled = await store.enabled();
      return { enabled, entries: enabled ? await store.publishedEntries() : [] };
    });
  }

  adminSnapshot(): Promise<AdminOrganizationMemorySnapshot> {
    return this.repository.read(async (store) => {
      const enabled = await store.enabled();
      const entries = await store.publishedEntries();
      const deletableEntryIds = await store.adminDeletableEntryIds(entries.map(({ id }) => id));
      return { enabled, entries, deletable_entry_ids: deletableEntryIds };
    });
  }

  taskSnapshot(actor: MemoryTaskActor): Promise<OrganizationMemorySnapshot> {
    return this.repository.read(async (store) => {
      await store.authorizeTask(actor, true);
      const enabled = await store.enabled();
      return { enabled, entries: enabled ? await store.publishedEntries() : [] };
    });
  }

  taskEntry(actor: MemoryTaskActor, entryId: string): Promise<OrganizationMemoryEntry> {
    return this.repository.read(async (store) => {
      await store.authorizeTask(actor, true);
      await ensureEnabled(store);
      return publishedEntry(store, entryId);
    });
  }

  setEnabled(actorId: string, input: OrganizationMemorySettingsInput, context: AuditContext): Promise<OrganizationMemorySettingsInput> {
    return this.repository.write(async (store) => {
      await store.setEnabled(actorId, input.enabled);
      await store.audit({
        ...context, actorId, action: "organization_memory_settings_updated", targetType: "organization_memory",
        result: "success", metadata: { enabled: input.enabled },
      });
      return input;
    });
  }

  listOwnProposals(actorId: string): Promise<OrganizationMemoryProposalList> {
    return this.listProposals({ submittedBy: actorId });
  }

  pendingProposals(): Promise<OrganizationMemoryProposalList> {
    return this.listProposals({ pendingOnly: true });
  }

  allProposals(): Promise<OrganizationMemoryProposalList> {
    return this.listProposals({ pendingOnly: false });
  }

  submit(actorId: string, change: OrganizationMemoryChange, context: AuditContext): Promise<OrganizationMemoryProposal> {
    return this.repository.write(async (store) => {
      await store.lockSettingsForSubmission();
      await ensureEnabled(store);
      return submitProposal(store, actorId, change, context);
    });
  }

  resubmit(actorId: string, revisionId: string, change: OrganizationMemoryChange, context: AuditContext): Promise<OrganizationMemoryProposal> {
    return this.repository.write(async (store) => {
      await store.lockSettingsForSubmission();
      await ensureEnabled(store);
      const previous = await requireProposal(store, revisionId);
      if (previous.submittedBy !== actorId) throw new AppError("NOT_FOUND");
      if ((await store.latestWithdrawal(revisionId))?.status !== "approved") throw new AppError("CONFLICT");

      const current = previous.entryId ? await store.currentEntry(previous.entryId) : null;
      if ((change.entry_id ?? null) !== (current ? previous.entryId : null)) throw new AppError("CONFLICT");

      const proposal = await submitProposal(store, actorId, change, context, {
        source: "member", previousProposalId: revisionId,
      });
      // Old published revisions can still be referenced by the memory's version chain.
      await store.deleteProposal(revisionId);
      return proposal;
    });
  }

  prepareTaskProposal(actor: MemoryTaskActor, change: OrganizationMemoryChange): Promise<ProposalConfirmation> {
    return this.repository.read(async (store) => {
      const user = await store.authorizeTask(actor, true);
      await ensureEnabled(store);
      await checkBaseRevision(store, change);
      const locale = normalizeLocale(user.preferredLocale) ?? "zh-CN";
      return {
        message: translateBackend("organizationMemoryTool.confirm", locale),
        decision_label: translateBackend("organizationMemoryTool.decision", locale),
        approve_label: translateBackend("organizationMemoryTool.submit", locale),
        reject_label: translateBackend("organizationMemoryTool.cancel", locale),
        applies_to_label: translateBackend("organizationMemoryTool.appliesTo", locale),
      };
    });
  }

  submitTaskProposal(actor: MemoryTaskActor, change: OrganizationMemoryChange, submissionId: string): Promise<OrganizationMemoryProposal> {
    return this.repository.write(async (store) => {
      await store.lockSettingsForSubmission();
      await store.authorizeTask(actor, false);
      await ensureEnabled(store);
      await store.lockCoreSubmission(submissionId);
      const existing = await store.findRevision(submissionId);
      if (existing) {
        if (!matchesSubmission(existing, actor, change)) throw new AppError("CONFLICT");
        if (existing.deletedAt) throw new AppError("NOT_FOUND");
        return proposalWithName(store, existing);
      }
      return submitProposal(store, actor.ownerId, change, {}, { source: "core_mcp", submissionId, turnId: actor.turnId });
    });
  }

  publish(actorId: string, change: OrganizationMemoryChange, context: AuditContext): Promise<OrganizationMemoryEntry> {
    return this.repository.write(async (store) => {
      await checkBaseRevision(store, change);
      const entryId = change.entry_id ?? randomUUID();
      const revision = await store.createRevision({
        actorId, change, origin: { source: "admin", entryId, publishedAt: new Date() },
      });
      await store.publishEntry(entryId, revision.id, change.base_revision_id ?? null);
      await store.audit({
        ...context, actorId, action: "organization_memory_entry_published", targetType: "organization_memory",
        targetId: entryId, result: "success", metadata: { revision_id: revision.id },
      });
      return publishedEntry(store, entryId);
    });
  }

  deleteEntry(actorId: string, entryId: string, context: AuditContext): Promise<void> {
    return this.repository.write(async (store) => {
      // Deletion eligibility can change when a new revision becomes current.
      await store.lockEntry(entryId);
      if (!await store.currentEntry(entryId)) throw new AppError("NOT_FOUND");
      if (!(await store.adminDeletableEntryIds([entryId])).includes(entryId)) throw new AppError("FORBIDDEN");
      if (!await store.unpublishEntry(entryId)) throw new AppError("NOT_FOUND");
      await store.audit({
        ...context, actorId, action: "organization_memory_entry_deleted", targetType: "organization_memory",
        targetId: entryId, result: "success",
      });
    });
  }

  review(actorId: string, revisionId: string, input: OrganizationMemoryReviewInput, context: AuditContext): Promise<OrganizationMemoryProposal> {
    return this.repository.write(async (store) => {
      const revision = await requireProposal(store, revisionId);
      if (revision.status !== "pending") throw new AppError("CONFLICT");
      if (hasActiveWithdrawal(await store.latestWithdrawal(revisionId))) throw new AppError("CONFLICT");

      const approved = input.decision === "approve";
      const entryId = revision.entryId ?? (approved ? randomUUID() : null);
      const resolved = await store.resolveRevision(revisionId, {
        status: approved ? "approved" : "rejected",
        entryId,
        reviewerId: actorId,
        reviewedAt: new Date(),
        reviewComment: input.comment || null,
      });
      if (approved && entryId !== null) {
        await store.publishEntry(entryId, revisionId, revision.baseRevisionId);
      }
      await store.audit({
        ...context, actorId, action: "organization_memory_proposal_reviewed", targetType: "organization_memory",
        targetId: revisionId, result: "success", metadata: { entry_id: entryId, status: resolved.status },
      });
      return proposalWithName(store, resolved);
    });
  }

  withdraw(actorId: string, revisionId: string, context: AuditContext): Promise<OrganizationMemoryWithdrawal> {
    return this.repository.write(async (store) => {
      const revision = await requireProposal(store, revisionId);
      if (revision.submittedBy !== actorId) throw new AppError("NOT_FOUND");
      const existing = await store.latestWithdrawal(revisionId);
      if (existing?.status === "approved") return withdrawal(existing);

      if (revision.status === "approved") {
        if (existing?.status === "pending") return withdrawal(existing);
        const requested = await store.createWithdrawalRequest(revisionId);
        await store.audit({
          ...context, actorId, action: "organization_memory_withdrawal_requested", targetType: "organization_memory",
          targetId: revisionId, result: "success", metadata: { withdrawal_id: requested.id },
        });
        return withdrawal(requested);
      }

      const completed = await store.completeWithdrawal(revisionId, actorId, existing?.status === "pending" ? existing.id : undefined);
      await store.audit({
        ...context, actorId, action: "organization_memory_update_withdrawn", targetType: "organization_memory",
        targetId: revisionId, result: "success", metadata: { withdrawal_id: completed.id },
      });
      return withdrawal(completed);
    });
  }

  reviewWithdrawal(actorId: string, revisionId: string, withdrawalId: string, input: OrganizationMemoryReviewInput, context: AuditContext): Promise<OrganizationMemoryWithdrawal> {
    return this.repository.write(async (store) => {
      const revision = await requireProposal(store, revisionId);
      if (revision.status !== "approved") throw new AppError("CONFLICT");
      const requested = await store.latestWithdrawal(revisionId);
      if (requested?.id !== withdrawalId || requested.status !== "pending") throw new AppError("CONFLICT");

      const entryId = input.decision === "approve" ? revision.entryId : null;
      if (entryId) await store.lockEntry(entryId);
      const reviewed = await store.resolveWithdrawal(withdrawalId, {
        status: input.decision === "approve" ? "approved" : "rejected",
        reviewerId: actorId, reviewedAt: new Date(), reviewComment: input.comment || null,
      });
      if (entryId) await store.restoreBeforeWithdrawal(entryId, revisionId);
      await store.audit({
        ...context, actorId, action: "organization_memory_withdrawal_reviewed", targetType: "organization_memory",
        targetId: revisionId, result: "success", metadata: { withdrawal_id: reviewed.id, status: reviewed.status },
      });
      return withdrawal(reviewed);
    });
  }

  deleteProposal(actorId: string, revisionId: string, context: AuditContext, scope: "admin" | "member"): Promise<void> {
    return this.repository.write(async (store) => {
      const revision = await requireProposal(store, revisionId);
      if (scope === "member") {
        if (revision.submittedBy !== actorId) throw new AppError("NOT_FOUND");
        if ((await store.latestWithdrawal(revisionId))?.status !== "approved") throw new AppError("CONFLICT");
      }
      await store.deleteProposal(revisionId);
      await store.audit({
        ...context, actorId, action: "organization_memory_proposal_deleted", targetType: "organization_memory",
        targetId: revisionId, result: "success",
      });
    });
  }

  private listProposals(filter: { submittedBy: string } | { pendingOnly: boolean }): Promise<OrganizationMemoryProposalList> {
    return this.repository.read(async (store) => {
      const revisions = await store.listProposals(filter);
      const [names, withdrawals] = await Promise.all([
        store.submitterNames(revisions.map(({ submittedBy }) => submittedBy)),
        store.latestWithdrawals(revisions.map(({ id }) => id)),
      ]);
      return { proposals: revisions.map((revision) => {
        const latest = withdrawals.get(revision.id);
        return { ...proposal(revision, names.get(revision.submittedBy) ?? null), withdrawal: latest ? withdrawal(latest) : null };
      }) };
    });
  }
}

async function requireProposal(store: OrganizationMemoryStore, revisionId: string): Promise<OrganizationMemoryRevision> {
  const revision = await store.lockProposal(revisionId);
  if (!revision) throw new AppError("NOT_FOUND");
  return revision;
}

function hasActiveWithdrawal(record: StoredWithdrawal | null): boolean {
  return record !== null && record.status !== "rejected";
}

function withdrawal(record: StoredWithdrawal): OrganizationMemoryWithdrawal {
  return organizationMemoryWithdrawalSchema.parse({
    id: record.id, status: record.status, submitted_at: record.submittedAt.toISOString(),
    reviewed_at: record.reviewedAt?.toISOString() ?? null, review_comment: record.reviewComment,
  });
}

async function ensureEnabled(store: OrganizationMemoryStore): Promise<void> {
  if (!await store.enabled()) throw new AppError("ORGANIZATION_MEMORY_DISABLED");
}

async function publishedEntry(store: OrganizationMemoryStore, entryId: string): Promise<OrganizationMemoryEntry> {
  const [entry] = await store.publishedEntries(entryId);
  if (!entry) throw new AppError("NOT_FOUND");
  return entry;
}

async function checkBaseRevision(store: OrganizationMemoryStore, change: OrganizationMemoryChange): Promise<void> {
  if (!change.entry_id) return;
  const current = await store.currentEntry(change.entry_id);
  if (!current) throw new AppError("NOT_FOUND");
  if (current.currentRevisionId !== change.base_revision_id) throw new AppError("CONFLICT");
}

async function submitProposal(
  store: OrganizationMemoryStore,
  actorId: string,
  change: OrganizationMemoryChange,
  context: AuditContext,
  origin: ProposalSubmissionOrigin = { source: "member" },
): Promise<OrganizationMemoryProposal> {
  await checkBaseRevision(store, change);
  const { source } = origin;
  const revision = await store.createRevision({
    ...(source === "core_mcp" ? { id: origin.submissionId } : {}),
    actorId,
    change,
    origin: { source, turnId: source === "core_mcp" ? origin.turnId : null },
  });
  await store.audit({
    ...context, actorId, action: "organization_memory_proposal_submitted", targetType: "organization_memory",
    targetId: revision.id, result: "success", metadata: {
      entry_id: revision.entryId,
      source,
      ...(source === "member" && origin.previousProposalId ? { previous_proposal_id: origin.previousProposalId } : {}),
    },
  });
  return proposalWithName(store, revision);
}

function matchesSubmission(revision: OrganizationMemoryRevision, actor: MemoryTaskActor, change: OrganizationMemoryChange): boolean {
  return revision.source === "core_mcp" && revision.submittedBy === actor.ownerId && revision.originTurnId === actor.turnId &&
    (revision.entryId === (change.entry_id ?? null) || (revision.status === "approved" && revision.baseRevisionId === null && !change.entry_id)) &&
    revision.baseRevisionId === (change.base_revision_id ?? null) && revision.title === change.title &&
    revision.body === change.body && revision.appliesTo === (change.applies_to ?? null);
}

async function proposalWithName(store: OrganizationMemoryStore, revision: OrganizationMemoryRevision): Promise<OrganizationMemoryProposal> {
  const names = await store.submitterNames([revision.submittedBy]);
  return proposal(revision, names.get(revision.submittedBy) ?? null);
}

function proposal(revision: OrganizationMemoryRevision, name: string | null): OrganizationMemoryProposal {
  return organizationMemoryProposalSchema.parse({
    id: revision.id,
    entry_id: revision.entryId,
    base_revision_id: revision.baseRevisionId,
    title: revision.title,
    body: revision.body,
    applies_to: revision.appliesTo,
    status: revision.status,
    submitted_by: revision.submittedBy,
    submitted_by_name: name,
    submitted_at: revision.submittedAt.toISOString(),
    reviewed_at: revision.reviewedAt?.toISOString() ?? null,
    review_comment: revision.reviewComment,
  });
}
