-- Pi and DeepSeek Harness have LinkSense identities, not Codex item/thread ids.
ALTER TABLE "conversation_plan_reviews" ALTER COLUMN "codex_item_id" DROP NOT NULL;
ALTER TABLE "conversation_turn_start_intents" ADD COLUMN "approved_plan_text" TEXT;
ALTER TABLE "conversation_goals"
  ALTER COLUMN "codex_thread_id" DROP NOT NULL,
  ADD COLUMN "managed_rounds" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "continuation_after_turn_id" UUID;
