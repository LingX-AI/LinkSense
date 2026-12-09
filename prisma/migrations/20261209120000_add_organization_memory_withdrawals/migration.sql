ALTER TABLE "organization_memory_entries" ADD COLUMN "unpublished_at" TIMESTAMPTZ(6);
ALTER TABLE "organization_memory_revisions" ADD COLUMN "deleted_at" TIMESTAMPTZ(6);

CREATE TABLE "organization_memory_withdrawals" (
    "id" UUID NOT NULL,
    "revision_id" UUID NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "submitted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewer_id" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "review_comment" TEXT,
    CONSTRAINT "organization_memory_withdrawals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "organization_memory_withdrawals_state_check" CHECK (
        ("status" = 'pending' AND "reviewer_id" IS NULL AND "reviewed_at" IS NULL AND "review_comment" IS NULL)
        OR ("status" IN ('approved', 'rejected') AND "reviewer_id" IS NOT NULL AND "reviewed_at" IS NOT NULL)
    )
);

CREATE INDEX "organization_memory_withdrawals_revision_submitted_idx"
    ON "organization_memory_withdrawals"("revision_id", "submitted_at" DESC, "id");
CREATE UNIQUE INDEX "organization_memory_withdrawals_active_revision_key"
    ON "organization_memory_withdrawals"("revision_id") WHERE "status" IN ('pending', 'approved');
