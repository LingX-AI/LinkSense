import type { OrganizationMemoryChange, OrganizationMemoryEntry, OrganizationMemoryTask } from "@linksense/shared";

import { Prisma, type OrganizationMemoryRevision, type OrganizationMemoryWithdrawal, type PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";
import { AuditService, type AuditEntry } from "../audit/service.js";
import { isOrganizationMemoryEnabled, organizationMemoryEnabledKey } from "./settings.js";

const settingsId = "00000000-0000-4000-8000-000000000001";

export type MemoryTaskActor = OrganizationMemoryTask & { ownerId: string };
export type ProposalSource = "member" | "core_mcp";
type RevisionStatus = "approved" | "rejected";

export class OrganizationMemoryRepository {
  constructor(private readonly prisma: PrismaClient) {}

  read<T>(read: (store: OrganizationMemoryStore) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      (tx) => read(new OrganizationMemoryStore(tx)),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  write<T>(write: (store: OrganizationMemoryStore) => Promise<T>): Promise<T> {
    return this.prisma.$transaction((tx) => write(new OrganizationMemoryStore(tx)));
  }
}

export class OrganizationMemoryStore {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  async enabled(): Promise<boolean> {
    const row = await this.tx.systemSetting.findUnique({ where: { id: settingsId }, select: { settingsJson: true } });
    return isOrganizationMemoryEnabled(settingsObject(row?.settingsJson));
  }

  async lockSettingsForSubmission(): Promise<void> {
    await this.tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('linksense-system-settings', 0))`;
  }

  async setEnabled(ownerId: string, enabled: boolean): Promise<void> {
    await this.tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('linksense-system-settings', 0))`;
    const row = await this.tx.systemSetting.findUnique({ where: { id: settingsId }, select: { settingsJson: true } });
    const settingsJson = { ...settingsObject(row?.settingsJson), [organizationMemoryEnabledKey]: enabled };
    await this.tx.systemSetting.upsert({
      where: { id: settingsId },
      create: { id: settingsId, settingsJson, updatedBy: ownerId },
      update: { settingsJson, updatedBy: ownerId },
    });
  }

  async authorizeTask(actor: MemoryTaskActor, allowStartingTurn: boolean): Promise<{ preferredLocale: string | null }> {
    const { ownerId, conversationId, turnId } = actor;
    const [user, conversation, turn] = await Promise.all([
      this.tx.user.findFirst({
        where: { id: ownerId, status: "active", role: { in: ["user", "admin"] } },
        select: { preferredLocale: true },
      }),
      this.tx.conversation.findFirst({
        where: { id: conversationId, ownerId, archiveStatus: "active" },
        select: { id: true },
      }),
      this.tx.conversationTurn.findFirst({
        where: { id: turnId, conversationId, submittedBy: ownerId },
        select: { status: true, interruptRequestedAt: true },
      }),
    ]);
    if (!user || !conversation) throw new AppError("FORBIDDEN");
    if (turn) {
      if (turn.status !== "running" || turn.interruptRequestedAt) throw new AppError("FORBIDDEN");
      return user;
    }
    if (!allowStartingTurn || !await this.tx.conversationTurnStartIntent.findFirst({
      where: { projectionTurnId: turnId, conversationId, ownerId, runnerStatus: "runner_succeeded" },
      select: { projectionTurnId: true },
    })) throw new AppError("FORBIDDEN");
    return user;
  }

  async publishedEntries(entryId?: string): Promise<OrganizationMemoryEntry[]> {
    const rows = await this.tx.$queryRaw<Array<Omit<OrganizationMemoryEntry, "published_at"> & { published_at: Date }>>`
      SELECT entry.id, revision.id AS revision_id, revision.title, revision.body, revision.applies_to,
        revision.reviewed_at AS published_at
      FROM organization_memory_entries AS entry
      JOIN organization_memory_revisions AS revision ON revision.id = entry.current_revision_id
      WHERE revision.entry_id = entry.id AND revision.status = 'approved'
        AND entry.unpublished_at IS NULL
        ${entryId === undefined ? Prisma.empty : Prisma.sql`AND entry.id = ${entryId}::uuid`}
      ORDER BY entry.created_at ASC, entry.id ASC
    `;
    return rows.map((row) => ({ ...row, published_at: row.published_at.toISOString() }));
  }

  currentEntry(entryId: string): Promise<{ currentRevisionId: string } | null> {
    return this.tx.organizationMemoryEntry.findUnique({ where: { id: entryId, unpublishedAt: null }, select: { currentRevisionId: true } });
  }

  async adminDeletableEntryIds(entryIds: string[]): Promise<string[]> {
    if (!entryIds.length) return [];
    const entries = await this.tx.$queryRaw<Array<{ id: string }>>`
      SELECT entry.id FROM organization_memory_entries AS entry
      JOIN organization_memory_revisions AS active_revision
        ON active_revision.id = entry.current_revision_id AND active_revision.entry_id = entry.id
      WHERE entry.id = ANY(${entryIds}::uuid[]) AND entry.unpublished_at IS NULL AND active_revision.status = 'approved'
        AND EXISTS (
          SELECT 1 FROM organization_memory_revisions AS origin
          WHERE origin.entry_id = entry.id AND origin.base_revision_id IS NULL AND origin.status = 'approved' AND (
            origin.source = 'admin' OR (
              active_revision.source = 'admin' AND EXISTS (
                SELECT 1 FROM organization_memory_withdrawals WHERE revision_id = origin.id AND status = 'approved'
              )
            )
          )
        )
    `;
    return entries.map(({ id }) => id);
  }

  async unpublishEntry(entryId: string): Promise<boolean> {
    const affected = await this.tx.organizationMemoryEntry.updateMany({
      where: { id: entryId, unpublishedAt: null },
      data: { unpublishedAt: new Date() },
    });
    return affected.count === 1;
  }

  async publishEntry(entryId: string, revisionId: string, baseRevisionId: string | null): Promise<void> {
    if (baseRevisionId === null) {
      await this.tx.organizationMemoryEntry.create({ data: { id: entryId, currentRevisionId: revisionId } });
      return;
    }
    const count = await this.tx.$executeRaw`
      UPDATE organization_memory_entries
      SET current_revision_id = ${revisionId}::uuid, updated_at = CURRENT_TIMESTAMP
      WHERE id = ${entryId}::uuid AND current_revision_id = ${baseRevisionId}::uuid AND unpublished_at IS NULL
    `;
    if (count !== 1) throw new AppError("CONFLICT");
  }

  lockCoreSubmission(submissionId: string): Promise<number> {
    return this.tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('organization-memory:' || ${submissionId}, 0))`;
  }

  findRevision(revisionId: string): Promise<OrganizationMemoryRevision | null> {
    return this.tx.organizationMemoryRevision.findUnique({ where: { id: revisionId } });
  }

  async lockProposal(revisionId: string): Promise<OrganizationMemoryRevision | null> {
    const rows = await this.tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM organization_memory_revisions
      WHERE id = ${revisionId}::uuid AND source <> 'admin' AND deleted_at IS NULL
      FOR UPDATE
    `;
    return rows.length ? this.findRevision(revisionId) : null;
  }

  async listProposals(filter: { submittedBy: string } | { pendingOnly: boolean }): Promise<OrganizationMemoryRevision[]> {
    const where: Prisma.OrganizationMemoryRevisionWhereInput = { source: { in: ["member", "core_mcp"] }, deletedAt: null };
    if ("submittedBy" in filter) where.submittedBy = filter.submittedBy;
    else if (filter.pendingOnly) {
      const candidates = await this.tx.$queryRaw<Array<{ id: string }>>`
        SELECT revision.id FROM organization_memory_revisions AS revision
        WHERE revision.source <> 'admin' AND revision.deleted_at IS NULL AND (
          (revision.status = 'pending' AND NOT EXISTS (
            SELECT 1 FROM organization_memory_withdrawals
            WHERE revision_id = revision.id AND status IN ('approved', 'pending')
          ))
          OR (revision.status = 'approved' AND EXISTS (
            SELECT 1 FROM organization_memory_withdrawals
            WHERE revision_id = revision.id AND status = 'pending'
          ))
        )
      `;
      if (!candidates.length) return [];
      where.id = { in: candidates.map(({ id }) => id) };
    }
    return this.tx.organizationMemoryRevision.findMany({
      where,
      orderBy: [{ submittedAt: "desc" }, { id: "asc" }],
    });
  }

  async latestWithdrawals(revisionIds: string[]): Promise<Map<string, OrganizationMemoryWithdrawal>> {
    if (!revisionIds.length) return new Map();
    const withdrawals = await this.tx.organizationMemoryWithdrawal.findMany({
      where: { revisionId: { in: revisionIds } },
      // The unique active request (approved or pending) sorts before rejected history.
      orderBy: [{ status: "asc" }, { submittedAt: "desc" }, { id: "asc" }],
      distinct: ["revisionId"],
    });
    return new Map(withdrawals.map((withdrawal) => [withdrawal.revisionId, withdrawal]));
  }

  latestWithdrawal(revisionId: string): Promise<OrganizationMemoryWithdrawal | null> {
    return this.tx.organizationMemoryWithdrawal.findFirst({
      where: { revisionId }, orderBy: [{ status: "asc" }, { submittedAt: "desc" }, { id: "asc" }],
    });
  }

  createWithdrawalRequest(revisionId: string): Promise<OrganizationMemoryWithdrawal> {
    return this.tx.organizationMemoryWithdrawal.create({ data: { revisionId, status: "pending" } });
  }

  completeWithdrawal(revisionId: string, actorId: string, pendingId?: string): Promise<OrganizationMemoryWithdrawal> {
    // Existing records store the actor and time of completion in the review fields.
    const completed = { status: "approved" as const, reviewerId: actorId, reviewedAt: new Date() };
    return pendingId === undefined
      ? this.tx.organizationMemoryWithdrawal.create({ data: { revisionId, ...completed } })
      : this.resolveWithdrawal(pendingId, completed);
  }

  resolveWithdrawal(id: string, review: {
    status: RevisionStatus;
    reviewerId: string;
    reviewedAt: Date;
    reviewComment?: string | null;
  }): Promise<OrganizationMemoryWithdrawal> {
    return this.tx.organizationMemoryWithdrawal.update({ where: { id, status: "pending" }, data: review });
  }

  async lockEntry(entryId: string): Promise<void> {
    await this.tx.$queryRaw`SELECT id FROM organization_memory_entries WHERE id = ${entryId}::uuid FOR UPDATE`;
  }

  async restoreBeforeWithdrawal(entryId: string, revisionId: string): Promise<void> {
    // Skip previously withdrawn revisions, including those withdrawn after being superseded.
    await this.tx.$executeRaw`
      WITH RECURSIVE lineage(previous_id) AS (
        SELECT base_revision_id FROM organization_memory_revisions WHERE id = ${revisionId}::uuid
        UNION
        SELECT revision.base_revision_id FROM lineage
        JOIN organization_memory_revisions AS revision ON revision.id = lineage.previous_id
        WHERE revision.entry_id = ${entryId}::uuid AND EXISTS (
          SELECT 1 FROM organization_memory_withdrawals WHERE revision_id = revision.id AND status = 'approved'
        )
      ), restored AS (
        SELECT revision.id FROM lineage
        JOIN organization_memory_revisions AS revision ON revision.id = lineage.previous_id
        WHERE revision.entry_id = ${entryId}::uuid AND revision.status = 'approved' AND NOT EXISTS (
          SELECT 1 FROM organization_memory_withdrawals WHERE revision_id = revision.id AND status = 'approved'
        )
      )
      UPDATE organization_memory_entries AS entry
      SET current_revision_id = COALESCE((SELECT id FROM restored), entry.current_revision_id),
        unpublished_at = CASE WHEN EXISTS (SELECT 1 FROM restored) THEN NULL ELSE CURRENT_TIMESTAMP END,
        updated_at = CURRENT_TIMESTAMP
      WHERE entry.id = ${entryId}::uuid AND entry.current_revision_id = ${revisionId}::uuid AND entry.unpublished_at IS NULL
    `;
  }

  async deleteProposal(revisionId: string): Promise<void> {
    await this.tx.organizationMemoryRevision.update({ where: { id: revisionId }, data: { deletedAt: new Date() } });
  }

  async submitterNames(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const users = await this.tx.user.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, name: true } });
    return new Map(users.map(({ id, name }) => [id, name]));
  }

  createRevision(input: {
    id?: string;
    actorId: string;
    change: OrganizationMemoryChange;
    origin: { source: ProposalSource; turnId: string | null } | { source: "admin"; entryId: string; publishedAt: Date };
  }): Promise<OrganizationMemoryRevision> {
    const { id, actorId, change, origin } = input;
    return this.tx.organizationMemoryRevision.create({
      data: {
        ...(id ? { id } : {}),
        title: change.title,
        body: change.body,
        appliesTo: change.applies_to ?? null,
        baseRevisionId: change.base_revision_id ?? null,
        entryId: origin.source === "admin" ? origin.entryId : change.entry_id ?? null,
        source: origin.source,
        submittedBy: actorId,
        ...(origin.source === "admin"
          ? { status: "approved", reviewerId: actorId, reviewedAt: origin.publishedAt }
          : { status: "pending", originTurnId: origin.turnId }),
      },
    });
  }

  async resolveRevision(id: string, review: {
    status: RevisionStatus;
    entryId: string | null;
    reviewerId: string;
    reviewedAt: Date;
    reviewComment: string | null;
  }): Promise<OrganizationMemoryRevision> {
    const count = await this.tx.$executeRaw`
      UPDATE organization_memory_revisions
      SET status = ${review.status}, entry_id = ${review.entryId}::uuid,
        reviewer_id = ${review.reviewerId}::uuid, reviewed_at = ${review.reviewedAt}, review_comment = ${review.reviewComment}
      WHERE id = ${id}::uuid AND status = 'pending'
    `;
    if (count !== 1) throw new AppError("CONFLICT");
    return this.tx.organizationMemoryRevision.findUniqueOrThrow({ where: { id } });
  }

  audit(entry: AuditEntry): Promise<void> {
    return new AuditService(this.tx).write(entry);
  }
}

function settingsObject(value: Prisma.JsonValue | undefined): Prisma.InputJsonObject {
  return value !== null && value !== undefined && typeof value === "object" && !Array.isArray(value) ? value : {};
}
