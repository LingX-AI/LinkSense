CREATE TABLE "organization_memory_entries" (
    "id" UUID NOT NULL,
    "current_revision_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "organization_memory_entries_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "organization_memory_revisions" (
    "id" UUID NOT NULL,
    "entry_id" UUID,
    "base_revision_id" UUID,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "applies_to" TEXT,
    "status" VARCHAR(16) NOT NULL,
    "source" VARCHAR(16) NOT NULL,
    "origin_turn_id" UUID,
    "submitted_by" UUID NOT NULL,
    "reviewer_id" UUID,
    "review_comment" TEXT,
    "submitted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_at" TIMESTAMPTZ(6),
    CONSTRAINT "organization_memory_revisions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "organization_memory_revisions_state_check" CHECK (
      ("status" = 'pending' AND "reviewer_id" IS NULL AND "reviewed_at" IS NULL AND "review_comment" IS NULL)
      OR ("status" IN ('approved', 'rejected') AND "reviewer_id" IS NOT NULL AND "reviewed_at" IS NOT NULL)
    ),
    CONSTRAINT "organization_memory_revisions_entry_check" CHECK (
      ("entry_id" IS NULL AND "base_revision_id" IS NULL AND "status" <> 'approved')
      OR ("entry_id" IS NOT NULL AND ("base_revision_id" IS NOT NULL OR "status" = 'approved'))
    ),
    CONSTRAINT "organization_memory_revisions_source_check" CHECK (
      ("source" = 'admin' AND "status" = 'approved' AND "origin_turn_id" IS NULL)
      OR ("source" = 'member' AND "origin_turn_id" IS NULL)
      OR ("source" = 'core_mcp' AND "origin_turn_id" IS NOT NULL)
    )
);

CREATE UNIQUE INDEX "organization_memory_entries_current_revision_key" ON "organization_memory_entries"("current_revision_id");
CREATE INDEX "organization_memory_revisions_status_submitted_idx" ON "organization_memory_revisions"("status", "submitted_at" DESC, "id");
CREATE INDEX "organization_memory_revisions_submitter_submitted_idx" ON "organization_memory_revisions"("submitted_by", "submitted_at" DESC, "id");
CREATE INDEX "organization_memory_revisions_entry_submitted_idx" ON "organization_memory_revisions"("entry_id", "submitted_at" DESC, "id");
