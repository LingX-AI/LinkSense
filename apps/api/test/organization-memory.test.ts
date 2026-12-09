import { supportedLocales } from "@linksense/shared";
import { describe, expect, it, vi } from "vitest";

import type { OrganizationMemoryRevision, OrganizationMemoryWithdrawal, PrismaClient } from "../src/generated/prisma/client.js";
import { organizationMemoryToolMessages } from "../src/lib/locales/organization-memory-tools.js";
import { OrganizationMemoryRepository } from "../src/modules/organization-memory/repository.js";
import { OrganizationMemoryService } from "../src/modules/organization-memory/service.js";

const memberId = "10000000-0000-4000-8000-000000000001";
const adminId = "10000000-0000-4000-8000-000000000002";
const conversationId = "20000000-0000-4000-8000-000000000001";
const turnId = "30000000-0000-4000-8000-000000000001";
const entryId = "40000000-0000-4000-8000-000000000001";
const revisionId = "50000000-0000-4000-8000-000000000001";
const baseRevisionId = "50000000-0000-4000-8000-000000000002";
const otherRevisionId = "50000000-0000-4000-8000-000000000003";
const withdrawalId = "60000000-0000-4000-8000-000000000001";
const timestamp = new Date("2026-01-01T00:00:00.000Z");
const change = { title: "School name", body: "Example School", applies_to: "Public letters" };
const entry = { id: entryId, revision_id: revisionId, ...change, published_at: timestamp };
const task = { ownerId: memberId, conversationId, turnId };

function revision(overrides: Partial<OrganizationMemoryRevision> = {}): OrganizationMemoryRevision {
  return {
    id: revisionId, entryId: null, baseRevisionId: null,
    title: change.title, body: change.body, appliesTo: change.applies_to,
    source: "member", originTurnId: null, status: "pending", submittedBy: memberId,
    submittedAt: timestamp, reviewerId: null, reviewComment: null, reviewedAt: null, deletedAt: null,
    ...overrides,
  };
}

function withdrawal(overrides: Partial<OrganizationMemoryWithdrawal> = {}): OrganizationMemoryWithdrawal {
  return {
    id: withdrawalId, revisionId, status: "pending", submittedAt: timestamp,
    reviewerId: null, reviewedAt: null, reviewComment: null, ...overrides,
  };
}

function fixture(enabled = true) {
  const db = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    $queryRaw: vi.fn().mockResolvedValue([entry]),
    systemSetting: {
      findUnique: vi.fn().mockResolvedValue({ settingsJson: { organization_memory_enabled: enabled, locale: "en-US" } }),
      upsert: vi.fn(),
    },
    user: {
      findFirst: vi.fn().mockResolvedValue({ preferredLocale: "en-US" }),
      findMany: vi.fn().mockResolvedValue([{ id: memberId, name: "Member" }]),
    },
    conversation: { findFirst: vi.fn().mockResolvedValue({ id: conversationId }) },
    conversationTurn: { findFirst: vi.fn().mockResolvedValue({ status: "running", interruptRequestedAt: null }) },
    conversationTurnStartIntent: { findFirst: vi.fn().mockResolvedValue(null) },
    organizationMemoryRevision: {
      findUnique: vi.fn().mockResolvedValue(null),
      findUniqueOrThrow: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue(revision()),
      update: vi.fn(),
    },
    organizationMemoryWithdrawal: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue(withdrawal({ status: "approved", reviewerId: memberId, reviewedAt: timestamp })),
      update: vi.fn().mockResolvedValue(withdrawal({ status: "approved", reviewedAt: timestamp })),
    },
    organizationMemoryEntry: {
      create: vi.fn(),
      findUnique: vi.fn().mockResolvedValue({ currentRevisionId: baseRevisionId }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    auditLog: { create: vi.fn() },
  };
  const prisma = { $transaction: vi.fn((run: (tx: typeof db) => unknown) => run(db)) } as unknown as PrismaClient;
  return { db, service: new OrganizationMemoryService(new OrganizationMemoryRepository(prisma)) };
}

describe("organization memory", () => {
  it("gates member and task reads while preserving administrative editing and own proposal status", async () => {
    const { db, service } = fixture(false);
    expect(await service.snapshot()).toEqual({ enabled: false, entries: [] });
    expect(await service.taskSnapshot(task)).toEqual({ enabled: false, entries: [] });
    await expect(service.taskEntry(task, entryId)).rejects.toMatchObject({ code: "ORGANIZATION_MEMORY_DISABLED" });
    await expect(service.submit(memberId, change, {})).rejects.toMatchObject({ code: "ORGANIZATION_MEMORY_DISABLED" });
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(db.organizationMemoryRevision.create).not.toHaveBeenCalled();

    db.organizationMemoryRevision.findMany.mockResolvedValueOnce([{ entryId }]);
    expect(await service.adminSnapshot()).toEqual({ enabled: false, entries: [{ ...entry, published_at: timestamp.toISOString() }], deletable_entry_ids: [entryId] });
    db.organizationMemoryRevision.findMany.mockResolvedValue([revision()]);
    expect((await service.listOwnProposals(memberId)).proposals[0]).toMatchObject({ submitted_by: memberId, status: "pending" });
    expect(db.organizationMemoryRevision.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { submittedBy: memberId, source: { in: ["member", "core_mcp"] }, deletedAt: null },
    }));
    expect(await service.setEnabled(adminId, { enabled: true }, {})).toEqual({ enabled: true });
    expect(db.systemSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: { settingsJson: { organization_memory_enabled: true, locale: "en-US" }, updatedBy: adminId },
    }));
  });

  it("unpublishes only administrator-created memory and audits deletion without rewriting history", async () => {
    const { db, service } = fixture(false);
    await expect(service.deleteEntry(adminId, entryId, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.organizationMemoryEntry.updateMany).not.toHaveBeenCalled();
    db.organizationMemoryRevision.findMany.mockResolvedValue([{ entryId }]);
    await service.deleteEntry(adminId, entryId, {});
    expect(db.organizationMemoryRevision.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { entryId: { in: [entryId] }, source: "admin", status: "approved", baseRevisionId: null },
    }));
    expect(db.organizationMemoryEntry.updateMany).toHaveBeenCalledWith({
      where: { id: entryId, unpublishedAt: null }, data: { unpublishedAt: expect.any(Date) },
    });
    expect(db.organizationMemoryRevision.update).not.toHaveBeenCalled();
    expect(db.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "organization_memory_entry_deleted", targetId: entryId }) });
    db.organizationMemoryEntry.findUnique.mockResolvedValue(null);
    await expect(service.deleteEntry(adminId, entryId, {})).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("accepts a member proposal without publishing the text or storing it in logs", async () => {
    const { db, service } = fixture();
    expect(await service.submit(memberId, change, {})).toMatchObject({
      status: "pending", id: revisionId, submitted_by_name: "Member", entry_id: null, ...change,
    });
    expect(db.organizationMemoryRevision.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      status: "pending", entryId: null, source: "member", submittedBy: memberId,
    }) });
    expect(db.organizationMemoryEntry.create).not.toHaveBeenCalled();
    expect(db.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      targetId: revisionId, metadataJson: { entry_id: null, source: "member" },
    }) });
    expect(JSON.stringify(db.auditLog.create.mock.calls)).not.toContain(change.body);
  });

  it("publishes a directly edited revision only when the edited base remains current", async () => {
    const { db, service } = fixture(false);
    const update = { ...change, entry_id: entryId, base_revision_id: baseRevisionId };
    await expect(service.publish(adminId, update, {})).resolves.toMatchObject({ id: entryId, revision_id: revisionId });
    expect(db.organizationMemoryRevision.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      status: "approved", entryId, baseRevisionId, source: "admin", reviewerId: adminId,
    }) });
    expect(db.$executeRaw).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining("AND current_revision_id =")]), revisionId, entryId, baseRevisionId,
    );
    db.organizationMemoryEntry.findUnique.mockResolvedValue({ currentRevisionId: revisionId });
    await expect(service.publish(adminId, update, {})).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.organizationMemoryRevision.create).toHaveBeenCalledTimes(1);
  });

  it("makes an approved proposal the current revision and preserves the rejection reason without publishing rejected content", async () => {
    const { db, service } = fixture();
    const pending = revision({ entryId, baseRevisionId });
    db.organizationMemoryRevision.findUnique.mockResolvedValueOnce(pending).mockResolvedValueOnce({ ...pending, id: otherRevisionId });
    db.organizationMemoryRevision.findUniqueOrThrow.mockResolvedValueOnce(revision({
      entryId, baseRevisionId, status: "approved", reviewerId: adminId, reviewedAt: timestamp,
    })).mockResolvedValueOnce(revision({
      id: otherRevisionId, entryId, baseRevisionId, status: "rejected", reviewerId: adminId,
      reviewedAt: timestamp, reviewComment: "Use the official spelling",
    }));
    expect(await service.review(adminId, revisionId, { decision: "approve" }, {})).toMatchObject({ status: "approved" });
    expect(await service.review(adminId, otherRevisionId, { decision: "reject", comment: "Use the official spelling" }, {}))
      .toMatchObject({ status: "rejected", review_comment: "Use the official spelling" });
    expect(db.$executeRaw.mock.calls.filter(([sql]) => sql.join("").includes("UPDATE organization_memory_entries"))).toHaveLength(1);
    expect(db.$executeRaw).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining("AND status = 'pending'")]),
      "approved", entryId, adminId, expect.any(Date), null, revisionId,
    );
    expect(JSON.stringify(db.auditLog.create.mock.calls)).not.toContain("Use the official spelling");
  });

  it("creates an entry when a new proposal is approved and blocks a second review", async () => {
    const { db, service } = fixture();
    db.organizationMemoryRevision.findUnique.mockResolvedValue(revision());
    db.organizationMemoryRevision.findUniqueOrThrow.mockImplementation(() => {
      const [, , resolvedEntryId] = db.$executeRaw.mock.calls[0] ?? [];
      return revision({ entryId: resolvedEntryId, status: "approved", reviewerId: adminId, reviewedAt: timestamp });
    });
    const reviewed = await service.review(adminId, revisionId, { decision: "approve" }, {});
    expect(reviewed).toMatchObject({ entry_id: expect.any(String), status: "approved" });
    expect(db.organizationMemoryEntry.create).toHaveBeenCalledWith({
      data: { id: reviewed.entry_id, currentRevisionId: revisionId },
    });
    db.organizationMemoryRevision.findUnique.mockResolvedValue(revision({ status: "approved" }));
    await expect(service.review(adminId, revisionId, { decision: "reject" }, {})).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.organizationMemoryEntry.create).toHaveBeenCalledTimes(1);
  });

  it("rejects simultaneous approvals when the pending state or target base changed", async () => {
    const { db, service } = fixture();
    db.organizationMemoryRevision.findUnique.mockResolvedValue(revision({ entryId, baseRevisionId }));
    db.organizationMemoryRevision.findUniqueOrThrow.mockResolvedValue(revision({ entryId, baseRevisionId, status: "approved" }));
    db.$executeRaw.mockResolvedValueOnce(0);
    await expect(service.review(adminId, revisionId, { decision: "approve" }, {})).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
    db.$executeRaw.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    await expect(service.review(adminId, revisionId, { decision: "approve" }, {})).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });

  it("accepts only an active internal actor and task, and permits reads during projected turn start", async () => {
    const { db, service } = fixture();
    db.conversationTurn.findFirst.mockResolvedValue(null);
    db.conversationTurnStartIntent.findFirst.mockResolvedValue({ projectionTurnId: turnId });
    expect((await service.taskSnapshot(task)).entries[0]).toMatchObject({ id: entryId });
    await expect(service.submitTaskProposal(task, change, revisionId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.organizationMemoryRevision.create).not.toHaveBeenCalled();
    db.user.findFirst.mockResolvedValue(null);
    await expect(service.taskSnapshot(task)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: memberId, status: "active", role: { in: ["user", "admin"] } },
    }));
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("deduplicates a confirmed tool submission and rejects replay of changed content", async () => {
    const { db, service } = fixture();
    const proposed = revision({ source: "core_mcp", originTurnId: turnId });
    db.organizationMemoryRevision.create.mockResolvedValue(proposed);
    const initial = await service.submitTaskProposal(task, change, revisionId);
    db.organizationMemoryRevision.findUnique.mockResolvedValue(proposed);
    expect(await service.submitTaskProposal(task, change, revisionId)).toEqual(initial);
    await expect(service.submitTaskProposal(task, { ...change, body: "Different" }, revisionId))
      .rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.organizationMemoryRevision.create).toHaveBeenCalledTimes(1);
    expect(db.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it.each(["pending", "rejected"])("immediately withdraws the owner's %s update and returns the same result on retry", async (status) => {
    const { db, service } = fixture(false);
    db.organizationMemoryRevision.findUnique.mockResolvedValue(revision({ status }));
    await expect(service.withdraw(adminId, revisionId, {})).rejects.toMatchObject({ code: "NOT_FOUND" });
    const withdrawn = await service.withdraw(memberId, revisionId, {});
    db.organizationMemoryWithdrawal.findFirst.mockResolvedValue(withdrawal({ status: "approved", reviewerId: memberId, reviewedAt: timestamp }));
    await expect(service.withdraw(memberId, revisionId, {})).resolves.toEqual(withdrawn);
    expect(db.organizationMemoryWithdrawal.create).toHaveBeenCalledExactlyOnceWith({ data: { revisionId, status: "approved", reviewerId: memberId, reviewedAt: expect.any(Date) } });
    expect(db.auditLog.create).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ actorId: memberId, action: "organization_memory_update_withdrawn" }) });
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it("lets the owner complete an earlier pending withdrawal directly while blocking update approval", async () => {
    const { db, service } = fixture();
    db.organizationMemoryRevision.findUnique.mockResolvedValue(revision());
    db.organizationMemoryWithdrawal.findFirst.mockResolvedValue(withdrawal());
    await expect(service.review(adminId, revisionId, { decision: "approve" }, {})).rejects.toMatchObject({ code: "CONFLICT" });
    const result = await service.withdraw(memberId, revisionId, {});
    expect(result).toMatchObject({ id: withdrawalId, status: "approved" });
    expect(db.organizationMemoryWithdrawal.update).toHaveBeenCalledExactlyOnceWith({ where: { id: withdrawalId, status: "pending" }, data: { status: "approved", reviewerId: memberId, reviewedAt: expect.any(Date) } });
    expect(db.organizationMemoryWithdrawal.create).not.toHaveBeenCalled();
    expect(db.organizationMemoryEntry.create).not.toHaveBeenCalled();
  });

  it("resubmits only an owned and withdrawn request and retires the old attempt", async () => {
    const { db, service } = fixture();
    const update = { ...change, entry_id: entryId, base_revision_id: baseRevisionId };
    db.organizationMemoryRevision.findUnique.mockResolvedValue(revision({ entryId, status: "approved" }));
    await expect(service.resubmit(adminId, revisionId, update, {})).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(service.resubmit(memberId, revisionId, update, {})).rejects.toMatchObject({ code: "CONFLICT" });
    db.organizationMemoryWithdrawal.findFirst.mockResolvedValue(withdrawal({ status: "approved" }));
    await expect(service.resubmit(memberId, revisionId, { ...update, entry_id: otherRevisionId }, {})).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(service.resubmit(memberId, revisionId, { ...update, base_revision_id: otherRevisionId }, {})).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.organizationMemoryRevision.create).not.toHaveBeenCalled();
    expect(db.organizationMemoryRevision.update).not.toHaveBeenCalled();

    db.organizationMemoryRevision.create.mockResolvedValue(revision({ id: otherRevisionId, entryId, baseRevisionId }));
    await expect(service.resubmit(memberId, revisionId, update, {})).resolves.toMatchObject({ id: otherRevisionId, status: "pending" });
    expect(db.organizationMemoryRevision.create).toHaveBeenCalledOnce();
    expect(db.organizationMemoryRevision.update).toHaveBeenCalledExactlyOnceWith({ where: { id: revisionId }, data: { deletedAt: expect.any(Date) } });
    expect(db.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      targetId: otherRevisionId, metadataJson: { entry_id: entryId, source: "member", previous_proposal_id: revisionId },
    }) });
  });

  it("prevents deletion of an approved update until an administrator approves withdrawal", async () => {
    const { db, service } = fixture();
    db.organizationMemoryRevision.findUnique.mockResolvedValue(revision({ entryId, baseRevisionId, status: "approved" }));
    await expect(service.deleteProposal(memberId, revisionId, {}, "member")).rejects.toMatchObject({ code: "CONFLICT" });
    db.organizationMemoryWithdrawal.create.mockResolvedValue(withdrawal());
    await expect(service.withdraw(memberId, revisionId, {})).resolves.toMatchObject({ status: "pending" });
    expect(db.$executeRaw).not.toHaveBeenCalled();
    db.organizationMemoryWithdrawal.findFirst.mockResolvedValue(withdrawal());
    await expect(service.withdraw(memberId, revisionId, {})).resolves.toMatchObject({ id: withdrawalId, status: "pending" });
    expect(db.organizationMemoryWithdrawal.create).toHaveBeenCalledOnce();
    await expect(service.deleteProposal(memberId, revisionId, {}, "member")).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(service.reviewWithdrawal(adminId, revisionId, otherRevisionId, { decision: "approve" }, {})).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(service.reviewWithdrawal(adminId, revisionId, withdrawalId, { decision: "approve" }, {})).resolves.toMatchObject({ status: "approved" });
    expect(db.$executeRaw).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining("AND entry.current_revision_id =")]),
      revisionId, entryId, entryId, entryId, revisionId,
    );
    db.organizationMemoryWithdrawal.findFirst.mockResolvedValue(withdrawal({ status: "approved", reviewerId: adminId }));
    await service.deleteProposal(memberId, revisionId, {}, "member");
    expect(db.organizationMemoryRevision.update).toHaveBeenCalledExactlyOnceWith({ where: { id: revisionId }, data: { deletedAt: expect.any(Date) } });
  });

  it("keeps an update effective and blocks member deletion if the administrator rejects withdrawal", async () => {
    const { db, service } = fixture();
    db.organizationMemoryRevision.findUnique.mockResolvedValue(revision({ entryId, status: "approved" }));
    db.organizationMemoryWithdrawal.findFirst.mockResolvedValue(withdrawal());
    const rejected = withdrawal({ status: "rejected", reviewerId: adminId, reviewedAt: timestamp, reviewComment: "Still in use" });
    db.organizationMemoryWithdrawal.update.mockResolvedValue(rejected);
    await expect(service.reviewWithdrawal(adminId, revisionId, withdrawalId, { decision: "reject", comment: "Still in use" }, {})).resolves.toMatchObject({ status: "rejected", review_comment: "Still in use" });
    db.organizationMemoryWithdrawal.findFirst.mockResolvedValue(rejected);
    await expect(service.deleteProposal(memberId, revisionId, {}, "member")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it("keeps the content published when an administrator deletes the request", async () => {
    const { db, service } = fixture();
    db.organizationMemoryRevision.findUnique.mockResolvedValue(revision({ entryId, status: "approved" }));
    await service.deleteProposal(adminId, revisionId, {}, "admin");
    expect(db.organizationMemoryRevision.update).toHaveBeenCalledWith({ where: { id: revisionId }, data: { deletedAt: expect.any(Date) } });
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it("only lets members remove an owned request after withdrawal is complete", async () => {
    const { db, service } = fixture(false);
    db.organizationMemoryRevision.findUnique.mockResolvedValue(revision({ status: "approved" }));
    db.organizationMemoryWithdrawal.findFirst.mockResolvedValue(withdrawal({ status: "approved" }));
    await expect(service.deleteProposal(adminId, revisionId, {}, "member")).rejects.toMatchObject({ code: "NOT_FOUND" });
    for (const record of [null, withdrawal(), withdrawal({ status: "rejected" })]) {
      db.organizationMemoryWithdrawal.findFirst.mockResolvedValue(record);
      await expect(service.deleteProposal(memberId, revisionId, {}, "member")).rejects.toMatchObject({ code: "CONFLICT" });
    }
    expect(db.organizationMemoryRevision.update).not.toHaveBeenCalled();
    db.organizationMemoryWithdrawal.findFirst.mockResolvedValue(withdrawal({ status: "approved" }));
    await service.deleteProposal(memberId, revisionId, {}, "member");
    expect(db.organizationMemoryRevision.update).toHaveBeenCalledWith({ where: { id: revisionId }, data: { deletedAt: expect.any(Date) } });
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it.each([...supportedLocales, null])("prepares the member's confirmation in locale %s before writing", async (preferredLocale) => {
    const { db, service } = fixture();
    db.user.findFirst.mockResolvedValue({ preferredLocale });
    const messages = organizationMemoryToolMessages[preferredLocale ?? "zh-CN"];
    expect(await service.prepareTaskProposal(task, change)).toEqual({
      message: messages["organizationMemoryTool.confirm"],
      decision_label: messages["organizationMemoryTool.decision"],
      approve_label: messages["organizationMemoryTool.submit"],
      reject_label: messages["organizationMemoryTool.cancel"],
      applies_to_label: messages["organizationMemoryTool.appliesTo"],
    });
    expect(db.organizationMemoryRevision.create).not.toHaveBeenCalled();
  });
});
