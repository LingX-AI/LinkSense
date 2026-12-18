import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { createPrismaClient } from "../../src/db.js";
import { AppError } from "../../src/lib/errors.js";
import { OrganizationMemoryRepository } from "../../src/modules/organization-memory/repository.js";
import { OrganizationMemoryService } from "../../src/modules/organization-memory/service.js";

const databaseUrl = new URL(process.env.ORGANIZATION_MEMORY_TEST_DATABASE_URL ?? "");
assert.equal(databaseUrl.hostname, "127.0.0.1");
assert.equal(databaseUrl.pathname, "/linksense_organization_memory_tests");

const prisma = createPrismaClient(databaseUrl.href);
const service = new OrganizationMemoryService(new OrganizationMemoryRepository(prisma));
const adminId = randomUUID();
const authorId = randomUUID();
const readerId = randomUUID();

async function startTask(ownerId: string) {
  const conversationId = randomUUID();
  const turnId = randomUUID();
  await prisma.conversation.create({ data: {
    id: conversationId, ownerId, title: "Memory test", titleSource: "manual", archiveStatus: "active",
    workspaceRelPath: `memory-test/${conversationId}`, runtimeGeneration: randomUUID(),
  } });
  await prisma.conversationTurn.create({ data: {
    id: turnId, conversationId, sequenceNo: 1, submittedBy: ownerId, codexThreadId: conversationId,
    codexTurnId: turnId, status: "running", submitMode: "normal", capabilityGeneration: "0".repeat(64),
    capabilitiesJson: [], startedAt: new Date(),
  } });
  return { ownerId, conversationId, turnId };
}

try {
  assert.deepEqual(await service.adminSnapshot(), { enabled: false, entries: [], deletable_entry_ids: [] }, "Use a fresh, migrated test database");
  await prisma.user.createMany({ data: [adminId, authorId, readerId].map((id) => ({
    id, email: `${id}@example.test`, name: id, role: id === adminId ? "admin" : "user", status: "active",
  })) });
  const author = await startTask(authorId);
  const reader = await startTask(readerId);
  const first = await service.publish(adminId, { title: "Official name", body: "Harbor School" }, {});
  const second = await service.publish(adminId, { title: "Salutation", body: "Dear parents and guardians" }, {});
  assert.deepEqual(await service.taskSnapshot(reader), { enabled: false, entries: [] });
  await service.setEnabled(adminId, { enabled: true }, {});
  assert.deepEqual((await service.taskSnapshot(reader)).entries, [first, second]);
  await assert.rejects(service.taskSnapshot({ ...reader, ownerId: authorId }), { code: "FORBIDDEN" });

  const edit = { title: first.title, body: "Harbor Secondary School", entry_id: first.id, base_revision_id: first.revision_id };
  const submissionId = randomUUID();
  const [proposal, retry] = await Promise.all([
    service.submitTaskProposal(author, edit, submissionId),
    service.submitTaskProposal(author, edit, submissionId),
  ]);
  assert.equal(proposal.id, retry.id);
  assert.equal(proposal.status, "pending");
  assert.equal((await service.listOwnProposals(readerId)).proposals.length, 0);
  assert.deepEqual(await service.taskEntry(reader, first.id), first);

  const competing = await service.submit(authorId, { ...edit, body: "Harbor Academy" }, {});
  const [one, other] = await Promise.allSettled([
    service.review(adminId, proposal.id, { decision: "approve" }, {}),
    service.review(adminId, competing.id, { decision: "approve" }, {}),
  ]);
  const approved = one.status === "fulfilled" ? one : other;
  const refused = one.status === "fulfilled" ? other : one;
  assert.ok(approved.status === "fulfilled");
  assert.ok(refused.status === "rejected");
  assert.ok(refused.reason instanceof AppError);
  assert.equal(refused.reason.code, "CONFLICT");
  const { proposals } = await service.pendingProposals();
  assert.equal(proposals.length, 1);
  const [pending] = proposals;
  assert.ok(pending);
  assert.notEqual(pending.id, approved.value.id);
  await service.review(adminId, pending.id, { decision: "reject", comment: "Another change was published" }, {});

  const updated = await service.taskEntry(reader, first.id);
  assert.equal(updated.revision_id, approved.value.id);
  assert.equal(updated.body, approved.value.body);
  assert.deepEqual((await service.taskSnapshot(reader)).entries, [updated, second]);

  await service.setEnabled(adminId, { enabled: false }, {});
  assert.deepEqual(await service.snapshot(), { enabled: false, entries: [] });
  await assert.rejects(service.submit(authorId, { title: "Additional name", body: "A name" }, {}), { code: "ORGANIZATION_MEMORY_DISABLED" });
  assert.equal((await service.listOwnProposals(authorId)).proposals.length, 2);
  const audits = await prisma.auditLog.findMany({ where: { targetType: "organization_memory" } });
  assert.equal(audits.length, 8);
  assert.equal(JSON.stringify(audits, (_key, value) => typeof value === "bigint" ? value.toString() : value).includes(edit.body), false);

  await service.setEnabled(adminId, { enabled: true }, {});
  const newer = await service.submit(authorId, { ...edit, body: "Harbor School Network", base_revision_id: updated.revision_id }, {});
  await service.review(adminId, newer.id, { decision: "approve" }, {});
  const supersededWithdrawal = await service.withdraw(authorId, updated.revision_id, {});
  assert.equal(supersededWithdrawal.status, "pending");
  await service.reviewWithdrawal(adminId, updated.revision_id, supersededWithdrawal.id, { decision: "approve" }, {});
  assert.equal((await service.taskEntry(reader, first.id)).revision_id, newer.id);

  const [currentWithdrawal, retryWithdrawal] = await Promise.all([
    service.withdraw(authorId, newer.id, {}),
    service.withdraw(authorId, newer.id, {}),
  ]);
  assert.deepEqual(currentWithdrawal, retryWithdrawal);
  assert.equal(currentWithdrawal.status, "pending");
  assert.ok((await service.pendingProposals()).proposals.some(({ id }) => id === newer.id));
  await assert.rejects(service.deleteProposal(authorId, newer.id, {}, "member"), { code: "CONFLICT" });
  assert.equal((await service.taskEntry(reader, first.id)).revision_id, newer.id);
  await service.reviewWithdrawal(adminId, newer.id, currentWithdrawal.id, { decision: "reject" }, {});
  await assert.rejects(service.deleteProposal(authorId, newer.id, {}, "member"), { code: "CONFLICT" });
  assert.equal((await service.taskEntry(reader, first.id)).revision_id, newer.id);
  const renewed = await service.withdraw(authorId, newer.id, {});
  await service.reviewWithdrawal(adminId, newer.id, renewed.id, { decision: "approve" }, {});
  assert.deepEqual(await service.taskEntry(reader, first.id), first);
  await service.deleteProposal(authorId, newer.id, {}, "member");

  const draft = await service.submit(authorId, { title: "Pilot entry", body: "Draft guidance" }, {});
  const legacy = await prisma.organizationMemoryWithdrawal.create({ data: { revisionId: draft.id, status: "pending" } });
  assert.equal((await service.pendingProposals()).proposals.length, 0);
  await assert.rejects(service.reviewWithdrawal(adminId, draft.id, legacy.id, { decision: "approve" }, {}), { code: "CONFLICT" });
  await assert.rejects(service.review(adminId, draft.id, { decision: "approve" }, {}), { code: "CONFLICT" });
  const draftWithdrawal = await service.withdraw(authorId, draft.id, {});
  assert.equal(draftWithdrawal.id, legacy.id);
  assert.equal((await service.pendingProposals()).proposals.length, 0);
  await assert.rejects(service.review(adminId, draft.id, { decision: "approve" }, {}), { code: "CONFLICT" });
  await assert.rejects(service.deleteProposal(adminId, draft.id, {}, "member"), { code: "NOT_FOUND" });
  await service.deleteProposal(authorId, draft.id, {}, "member");
  assert.equal((await service.listOwnProposals(authorId)).proposals.some(({ id }) => id === draft.id), false);
  assert.equal((await service.allProposals()).proposals.some(({ id }) => id === draft.id), false);
  assert.equal((await prisma.organizationMemoryWithdrawal.findUniqueOrThrow({ where: { id: draftWithdrawal.id } })).status, "approved");

  const added = await service.submit(authorId, { title: "Motto", body: "Learn together" }, {});
  const published = await service.review(adminId, added.id, { decision: "approve" }, {});
  assert.ok(published.entry_id);
  const addedWithdrawal = await service.withdraw(authorId, added.id, {});
  await service.reviewWithdrawal(adminId, added.id, addedWithdrawal.id, { decision: "approve" }, {});
  await assert.rejects(service.taskEntry(reader, published.entry_id), { code: "NOT_FOUND" });
  const resubmissions = await Promise.allSettled([
    service.resubmit(authorId, added.id, { title: added.title, body: added.body }, {}),
    service.resubmit(authorId, added.id, { title: added.title, body: added.body }, {}),
  ]);
  const repeated = resubmissions.filter((result) => result.status === "fulfilled");
  assert.equal(repeated.length, 1);
  const [resubmission] = repeated;
  assert.ok(resubmission);
  const requestList = (await service.listOwnProposals(authorId)).proposals.filter(({ id }) => id === added.id || id === resubmission.value.id);
  assert.deepEqual(requestList.map(({ id, status, withdrawal }) => ({ id, status, withdrawal })), [
    { id: resubmission.value.id, status: "pending", withdrawal: null },
  ]);
  assert.ok((await service.pendingProposals()).proposals.some(({ id }) => id === resubmission.value.id));
  assert.equal((await service.allProposals()).proposals.some(({ id }) => id === added.id), false);
  assert.equal((await prisma.organizationMemoryRevision.findUniqueOrThrow({ where: { id: added.id } })).status, "approved");

  const retained = await service.submit(authorId, { title: "Office hours", body: "Afternoons" }, {});
  const retainedEntry = await service.review(adminId, retained.id, { decision: "approve" }, {});
  assert.ok(retainedEntry.entry_id);
  await service.deleteProposal(adminId, retained.id, {}, "admin");
  assert.equal((await service.taskEntry(reader, retainedEntry.entry_id)).body, retained.body);
  assert.equal((await service.listOwnProposals(authorId)).proposals.some(({ id }) => id === retained.id), false);
  assert.equal((await service.allProposals()).proposals.some(({ id }) => id === retained.id), false);
  assert.ok((await prisma.organizationMemoryRevision.findUniqueOrThrow({ where: { id: retained.id } })).deletedAt);
  const editedMemberEntry = await service.publish(adminId, {
    title: retainedEntry.title, body: "Updated office hours", entry_id: retainedEntry.entry_id, base_revision_id: retained.id,
  }, {});
  await assert.rejects(service.deleteEntry(adminId, editedMemberEntry.id, {}), { code: "FORBIDDEN" });

  const originalProposal = await service.submit(authorId, { title: "Shared guidance", body: "First version" }, {});
  const originalPublished = await service.review(adminId, originalProposal.id, { decision: "approve" }, {});
  assert.ok(originalPublished.entry_id);
  const administratorVersion = await service.publish(adminId, {
    title: originalPublished.title, body: "Administrator version", entry_id: originalPublished.entry_id, base_revision_id: originalProposal.id,
  }, {});
  const originalWithdrawal = await service.withdraw(authorId, originalProposal.id, {});
  assert.equal((await service.adminSnapshot()).deletable_entry_ids.includes(administratorVersion.id), false);
  await assert.rejects(service.deleteEntry(adminId, administratorVersion.id, {}), { code: "FORBIDDEN" });
  await service.reviewWithdrawal(adminId, originalProposal.id, originalWithdrawal.id, { decision: "reject" }, {});
  assert.equal((await service.adminSnapshot()).deletable_entry_ids.includes(administratorVersion.id), false);
  await assert.rejects(service.deleteEntry(adminId, administratorVersion.id, {}), { code: "FORBIDDEN" });

  const approvedWithdrawal = await service.withdraw(authorId, originalProposal.id, {});
  await service.reviewWithdrawal(adminId, originalProposal.id, approvedWithdrawal.id, { decision: "approve" }, {});
  assert.deepEqual(await service.taskEntry(reader, administratorVersion.id), administratorVersion);
  assert.ok((await service.adminSnapshot()).deletable_entry_ids.includes(administratorVersion.id), "Administrator can delete the active version after withdrawal of the originating proposal");
  await service.deleteProposal(authorId, originalProposal.id, {}, "member");
  assert.ok((await service.adminSnapshot()).deletable_entry_ids.includes(administratorVersion.id));

  const laterMemberVersion = await service.submit(readerId, {
    title: administratorVersion.title, body: "Member version", entry_id: administratorVersion.id, base_revision_id: administratorVersion.revision_id,
  }, {});
  await service.review(adminId, laterMemberVersion.id, { decision: "approve" }, {});
  assert.equal((await service.adminSnapshot()).deletable_entry_ids.includes(administratorVersion.id), false);
  await assert.rejects(service.deleteEntry(adminId, administratorVersion.id, {}), { code: "FORBIDDEN" });
  const laterWithdrawal = await service.withdraw(readerId, laterMemberVersion.id, {});
  await service.reviewWithdrawal(adminId, laterMemberVersion.id, laterWithdrawal.id, { decision: "approve" }, {});
  assert.deepEqual(await service.taskEntry(reader, administratorVersion.id), administratorVersion);
  assert.ok((await service.adminSnapshot()).deletable_entry_ids.includes(administratorVersion.id));

  await service.deleteEntry(adminId, administratorVersion.id, {});
  await assert.rejects(service.taskEntry(reader, administratorVersion.id), { code: "NOT_FOUND" });
  assert.equal((await service.adminSnapshot()).entries.some(({ id }) => id === administratorVersion.id), false);
  assert.equal((await service.adminSnapshot()).deletable_entry_ids.includes(administratorVersion.id), false);
  assert.equal(await prisma.organizationMemoryRevision.count({ where: { entryId: administratorVersion.id } }), 3);
  assert.equal((await prisma.organizationMemoryWithdrawal.findUniqueOrThrow({ where: { id: approvedWithdrawal.id } })).status, "approved");

  const secondEdit = await service.submit(authorId, {
    title: second.title, body: "Dear families", entry_id: second.id, base_revision_id: second.revision_id,
  }, {});
  await service.review(adminId, secondEdit.id, { decision: "approve" }, {});
  assert.deepEqual((await service.adminSnapshot()).deletable_entry_ids.sort(), [first.id, second.id].sort());
  await service.deleteEntry(adminId, second.id, {});
  const secondWithdrawal = await service.withdraw(authorId, secondEdit.id, {});
  await service.reviewWithdrawal(adminId, secondEdit.id, secondWithdrawal.id, { decision: "approve" }, {});
  await assert.rejects(service.taskEntry(reader, second.id), { code: "NOT_FOUND" });
  assert.equal((await service.snapshot()).entries.some(({ id }) => id === second.id), false);
  assert.equal((await service.adminSnapshot()).deletable_entry_ids.includes(second.id), false);
  assert.equal(await prisma.organizationMemoryRevision.count({ where: { entryId: second.id } }), 2);
  console.log("Organization memory PostgreSQL smoke passed.");
} finally {
  await prisma.$disconnect();
}
