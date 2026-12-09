import { describe, expect, it } from "vitest";
import {
  adminOrganizationMemorySnapshotSchema,
  organizationMemoryChangeSchema,
  organizationMemorySnapshotSchema,
  organizationMemoryTaskProposalSchema,
} from "../src/organization-memory.js";

const entryId = "10000000-0000-4000-8000-000000000001";
const revisionId = "10000000-0000-4000-8000-000000000002";
const content = { title: "Official school name", body: "Harbor Secondary School" };

describe("organization memory contracts", () => {
  it("accepts new entries and requires the previous revision for edits", () => {
    expect(organizationMemoryChangeSchema.parse(content)).toEqual(content);
    const edit = { ...content, entry_id: entryId, base_revision_id: revisionId };
    expect(organizationMemoryChangeSchema.parse(edit)).toEqual(edit);
    expect(organizationMemoryChangeSchema.safeParse({ ...content, entry_id: entryId }).success).toBe(false);
    expect(organizationMemoryChangeSchema.safeParse({ ...content, base_revision_id: revisionId }).success).toBe(false);
  });

  it("trims user input and rejects blank or oversized memory bodies", () => {
    expect(organizationMemoryChangeSchema.parse({ ...content, title: "  School name  " }).title).toBe("School name");
    expect(organizationMemoryChangeSchema.safeParse({ ...content, body: " \n " }).success).toBe(false);
    expect(organizationMemoryChangeSchema.safeParse({ ...content, body: "x".repeat(3001) }).success).toBe(false);
    expect(organizationMemoryChangeSchema.safeParse({ ...content, body: "invalid\0text" }).success).toBe(false);
  });

  it("carries every published entry in a full snapshot with stable revision identifiers", () => {
    const first = { ...content, id: entryId, revision_id: revisionId, applies_to: null, published_at: "2026-12-09T00:00:00.000Z" };
    const second = { ...first, id: revisionId, revision_id: entryId, title: "School motto" };
    expect(organizationMemorySnapshotSchema.parse({ enabled: true, entries: [first, second] }).entries).toEqual([first, second]);
    expect(organizationMemorySnapshotSchema.safeParse({ enabled: true, entries: [{ ...first, status: "pending" }] }).success).toBe(false);
  });

  it("only includes deletion permissions in the administrator snapshot", () => {
    const snapshot = { enabled: true, entries: [] };
    const adminSnapshot = { ...snapshot, deletable_entry_ids: [entryId] };
    expect(adminOrganizationMemorySnapshotSchema.parse(adminSnapshot)).toEqual(adminSnapshot);
    expect(organizationMemorySnapshotSchema.safeParse(adminSnapshot).success).toBe(false);
    expect(organizationMemorySnapshotSchema.parse(snapshot)).toEqual(snapshot);
  });

  it("rejects unexpected publication or identity fields in the proposed change", () => {
    const task = { conversationId: revisionId, turnId: entryId, submissionId: revisionId };
    expect(organizationMemoryTaskProposalSchema.safeParse({ ...task, change: content }).success).toBe(true);
    expect(organizationMemoryTaskProposalSchema.safeParse({ ...task, change: { ...content, status: "approved" } }).success).toBe(false);
    expect(organizationMemoryTaskProposalSchema.safeParse({ ...task, change: { ...content, owner_id: revisionId } }).success).toBe(false);
  });
});
