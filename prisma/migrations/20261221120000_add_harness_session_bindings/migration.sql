BEGIN;

CREATE TABLE "harness_session_bindings" (
    "conversation_id" UUID NOT NULL,
    "runtime_generation" UUID NOT NULL,
    "harness" VARCHAR(16) NOT NULL,
    "owner_id" UUID NOT NULL,
    "agent_id" VARCHAR(120) NOT NULL,
    "session_id" UUID NOT NULL,
    "sandbox_id" UUID NOT NULL,
    "run_id" TEXT,
    "deployment_id" VARCHAR(120) NOT NULL,
    "projection_turn_id" UUID NOT NULL,
    "submission_id" VARCHAR(240),
    "operation_fingerprint" VARCHAR(128) NOT NULL,
    "phase" VARCHAR(24) NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "provider_revision" VARCHAR(120),
    "capability_generation" VARCHAR(64),
    "mcp_generation" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "harness_session_bindings_pkey" PRIMARY KEY ("conversation_id", "runtime_generation", "harness"),
    CONSTRAINT "harness_session_bindings_harness_check" CHECK ("harness" IN ('codex', 'pi', 'dsh', 'claude', 'ai-sdk')),
    CONSTRAINT "harness_session_bindings_phase_check" CHECK ("phase" IN ('reserved', 'active', 'idle', 'interrupted', 'failed')),
    CONSTRAINT "harness_session_bindings_revision_check" CHECK ("revision" >= 1)
);

CREATE UNIQUE INDEX "harness_session_bindings_run_id_key" ON "harness_session_bindings"("run_id");
CREATE INDEX "harness_session_bindings_owner_phase_updated_idx" ON "harness_session_bindings"("owner_id", "phase", "updated_at");
CREATE INDEX "harness_session_bindings_phase_updated_idx" ON "harness_session_bindings"("phase", "updated_at");
CREATE INDEX "harness_session_bindings_projection_turn_idx" ON "harness_session_bindings"("projection_turn_id");

COMMIT;
