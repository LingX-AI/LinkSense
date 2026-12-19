BEGIN;

CREATE TABLE "desktop_handoff_devices" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "key_hash" VARCHAR(64) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    CONSTRAINT "desktop_handoff_devices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "desktop_handoff_devices_owner_key_idx" ON "desktop_handoff_devices"("owner_id", "key_hash");

CREATE TABLE "desktop_handoff_tasks" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "local_task_id" VARCHAR(128) NOT NULL,
    "title" VARCHAR(240) NOT NULL,
    "status" VARCHAR(24) NOT NULL,
    "messages_json" JSONB NOT NULL,
    "history_truncated" BOOLEAN NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "desktop_handoff_tasks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "desktop_handoff_tasks_status_check" CHECK (
      "status" IN ('idle', 'running', 'waiting_for_approval', 'completed', 'interrupted', 'failed')
    )
);

CREATE UNIQUE INDEX "desktop_handoff_tasks_device_task_idx" ON "desktop_handoff_tasks"("device_id", "local_task_id");
CREATE INDEX "desktop_handoff_tasks_owner_updated_idx" ON "desktop_handoff_tasks"("owner_id", "updated_at" DESC, "id");

CREATE TABLE "desktop_handoff_commands" (
    "owner_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "lease_id" UUID NOT NULL,
    "text" TEXT,
    "text_hash" VARCHAR(64) NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "claimed_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "desktop_handoff_commands_pkey" PRIMARY KEY ("owner_id", "request_id"),
    CONSTRAINT "desktop_handoff_commands_status_check" CHECK (
      "status" IN ('pending', 'accepted', 'rejected', 'unconfirmed')
    )
);

CREATE INDEX "desktop_handoff_commands_delivery_idx" ON "desktop_handoff_commands"("device_id", "lease_id", "status", "claimed_at", "created_at");
CREATE INDEX "desktop_handoff_commands_expiration_idx" ON "desktop_handoff_commands"("device_id", "status", "expires_at");
CREATE INDEX "desktop_handoff_commands_task_idx" ON "desktop_handoff_commands"("task_id");

COMMIT;
