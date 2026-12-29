import { z } from "zod";

export const organizationMemoryToolNames = {
  full: "get_full_organization_memory",
  entry: "get_organization_memory_entry",
  propose: "propose_organization_memory_update",
} as const;

export const organizationMemoryFieldLimits = {
  title: 160,
  body: 3000,
  appliesTo: 500,
  reviewComment: 1000,
} as const;

const memoryTextSchema = z.string().trim().refine((value) => !value.includes("\0"));
const memoryTitleSchema = memoryTextSchema.min(1).max(organizationMemoryFieldLimits.title);
const memoryBodySchema = memoryTextSchema.min(1).max(organizationMemoryFieldLimits.body);
const memoryAppliesToSchema = memoryTextSchema.max(organizationMemoryFieldLimits.appliesTo).nullable();
const memoryReviewCommentSchema = memoryTextSchema.max(organizationMemoryFieldLimits.reviewComment);

export const organizationMemoryContentSchema = z.strictObject({
  title: memoryTitleSchema,
  body: memoryBodySchema,
  applies_to: memoryAppliesToSchema.optional(),
});

export const organizationMemoryChangeSchema = organizationMemoryContentSchema
  .extend({ entry_id: z.uuid().optional(), base_revision_id: z.uuid().optional() })
  .refine((change) => Boolean(change.entry_id) === Boolean(change.base_revision_id), {
    path: ["base_revision_id"],
  });

export const organizationMemoryEntrySchema = organizationMemoryContentSchema.extend({
  id: z.uuid(),
  revision_id: z.uuid(),
  applies_to: memoryAppliesToSchema,
  published_at: z.iso.datetime(),
});

export const organizationMemorySettingsInputSchema = z.strictObject({ enabled: z.boolean() });

export const organizationMemorySnapshotSchema = organizationMemorySettingsInputSchema.extend({
  entries: z.array(organizationMemoryEntrySchema),
});

export const adminOrganizationMemorySnapshotSchema = organizationMemorySnapshotSchema.extend({
  deletable_entry_ids: z.array(z.uuid()),
});

export const organizationMemoryProposalSchema = organizationMemoryContentSchema.extend({
  id: z.uuid(),
  entry_id: z.uuid().nullable(),
  base_revision_id: z.uuid().nullable(),
  applies_to: memoryAppliesToSchema,
  status: z.enum(["pending", "approved", "rejected"]),
  submitted_by: z.uuid(),
  submitted_by_name: z.string().nullable(),
  submitted_at: z.iso.datetime(),
  reviewed_at: z.iso.datetime().nullable(),
  review_comment: memoryReviewCommentSchema.nullable(),
});

export const organizationMemoryWithdrawalSchema = z.strictObject({
  id: z.uuid(),
  status: z.enum(["pending", "approved", "rejected"]),
  submitted_at: z.iso.datetime(),
  reviewed_at: z.iso.datetime().nullable(),
  review_comment: memoryReviewCommentSchema.nullable(),
});

export const organizationMemoryProposalRecordSchema = organizationMemoryProposalSchema.extend({
  withdrawal: organizationMemoryWithdrawalSchema.nullable(),
});

export const organizationMemoryProposalListSchema = z.strictObject({
  proposals: z.array(organizationMemoryProposalRecordSchema),
});

export const organizationMemoryReviewInputSchema = z.strictObject({
  decision: z.enum(["approve", "reject"]),
  comment: memoryReviewCommentSchema.optional(),
});

export const organizationMemoryConfirmationSchema = z.strictObject({
  message: z.string().min(1).max(120),
  decision_label: z.string().min(1).max(160),
  approve_label: z.string().min(1).max(500),
  reject_label: z.string().min(1).max(500),
  applies_to_label: z.string().min(1).max(40),
});

export const organizationMemoryTaskSchema = z.strictObject({
  conversationId: z.uuid(),
  turnId: z.uuid(),
});

export const organizationMemoryTaskEntrySchema = organizationMemoryTaskSchema.extend({
  entry_id: z.uuid(),
});

export const organizationMemoryTaskChangeSchema = organizationMemoryTaskSchema.extend({
  change: organizationMemoryChangeSchema,
});

export const organizationMemoryTaskProposalSchema = organizationMemoryTaskChangeSchema.extend({
  submissionId: z.uuid(),
});

export type OrganizationMemoryContent = z.infer<typeof organizationMemoryContentSchema>;
export type OrganizationMemoryChange = z.infer<typeof organizationMemoryChangeSchema>;
export type OrganizationMemoryEntry = z.infer<typeof organizationMemoryEntrySchema>;
export type OrganizationMemorySnapshot = z.infer<typeof organizationMemorySnapshotSchema>;
export type AdminOrganizationMemorySnapshot = z.infer<typeof adminOrganizationMemorySnapshotSchema>;
export type OrganizationMemorySettingsInput = z.infer<typeof organizationMemorySettingsInputSchema>;
export type OrganizationMemoryProposal = z.infer<typeof organizationMemoryProposalSchema>;
export type OrganizationMemoryWithdrawal = z.infer<typeof organizationMemoryWithdrawalSchema>;
export type OrganizationMemoryProposalRecord = z.infer<typeof organizationMemoryProposalRecordSchema>;
export type OrganizationMemoryProposalList = z.infer<typeof organizationMemoryProposalListSchema>;
export type OrganizationMemoryReviewInput = z.infer<typeof organizationMemoryReviewInputSchema>;
export type OrganizationMemoryTask = z.infer<typeof organizationMemoryTaskSchema>;
