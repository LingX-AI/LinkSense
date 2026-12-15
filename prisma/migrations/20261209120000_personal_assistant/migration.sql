-- CreateTable
CREATE TABLE "assistant_profiles" (
    "owner_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "instructions" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_profiles_pkey" PRIMARY KEY ("owner_id")
);

-- CreateTable
CREATE TABLE "assistant_todos" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "notes" TEXT,
    "status" VARCHAR(20) NOT NULL DEFAULT 'pending',
    "priority" VARCHAR(20) NOT NULL DEFAULT 'normal',
    "due_at" TIMESTAMPTZ(6),
    "conversation_id" UUID,
    "completed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_todos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "assistant_profiles_conversation_id_key" ON "assistant_profiles"("conversation_id");

-- CreateIndex
CREATE INDEX "assistant_todos_owner_status_due_idx" ON "assistant_todos"("owner_id", "status", "due_at");

-- CreateIndex
CREATE INDEX "assistant_todos_conversation_id_idx" ON "assistant_todos"("conversation_id");
