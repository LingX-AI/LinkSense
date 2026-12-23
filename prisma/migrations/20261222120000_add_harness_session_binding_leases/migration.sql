BEGIN;

ALTER TABLE "harness_session_bindings"
    ADD COLUMN "owner_instance_id" VARCHAR(120),
    ADD COLUMN "owner_lease_epoch" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "owner_lease_expires_at" TIMESTAMPTZ(6),
    ADD COLUMN "run_incarnation_id" VARCHAR(120),
    ADD COLUMN "execution_scope_json" JSONB;

ALTER TABLE "harness_session_bindings"
    ADD CONSTRAINT "harness_session_bindings_owner_lease_epoch_check" CHECK ("owner_lease_epoch" >= 0);

CREATE INDEX "harness_session_bindings_owner_lease_idx" ON "harness_session_bindings"("owner_instance_id", "owner_lease_expires_at");
CREATE INDEX "harness_session_bindings_lease_expiry_idx" ON "harness_session_bindings"("owner_lease_expires_at");

COMMIT;
