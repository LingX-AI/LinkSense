BEGIN;

ALTER TABLE "conversations"
    ADD COLUMN "ai_harness" VARCHAR(16) NOT NULL DEFAULT 'codex',
    ADD CONSTRAINT "conversations_ai_harness_check" CHECK (
        "ai_harness" = 'codex'
        OR ("ai_harness" IN ('pi', 'dsh') AND "codex_thread_id" IS NULL)
    );

ALTER TABLE "conversation_turn_start_intents"
    ADD COLUMN "ai_harness" VARCHAR(16) NOT NULL DEFAULT 'codex',
    DROP CONSTRAINT "conversation_turn_start_intents_runner_result_check",
    ADD CONSTRAINT "conversation_turn_start_intents_runner_result_check" CHECK (
        (
            "ai_harness" = 'codex'
            AND (
                ("runner_status" = 'runner_succeeded' AND "codex_thread_id" IS NOT NULL AND "codex_turn_id" IS NOT NULL)
                OR ("runner_status" <> 'runner_succeeded' AND "codex_thread_id" IS NULL AND "codex_turn_id" IS NULL)
            )
        )
        OR ("ai_harness" IN ('pi', 'dsh') AND "codex_thread_id" IS NULL AND "codex_turn_id" IS NULL)
    );

ALTER TABLE "conversation_turns"
    ALTER COLUMN "codex_thread_id" DROP NOT NULL,
    ALTER COLUMN "codex_turn_id" DROP NOT NULL,
    ADD CONSTRAINT "conversation_turns_native_ids_pair_check" CHECK (
        ("codex_thread_id" IS NULL) = ("codex_turn_id" IS NULL)
    );

ALTER TABLE "model_usage_records"
    DROP CONSTRAINT "model_usage_records_workload_check",
    DROP CONSTRAINT "model_usage_records_model_kind_check",
    ADD CONSTRAINT "model_usage_records_workload_check" CHECK (
        "workload" IN ('assistant_response', 'document_embedding', 'query_embedding', 'rerank',
                       'memory_generation', 'task_title_generation', 'image_generation')
    ),
    ADD CONSTRAINT "model_usage_records_model_kind_check" CHECK (
        ("workload" IN ('document_embedding', 'query_embedding') AND "model_kind" = 'embedding')
        OR ("workload" = 'rerank' AND "model_kind" = 'rerank')
        OR ("workload" IN ('assistant_response', 'memory_generation', 'task_title_generation') AND "model_kind" = 'generation')
        OR ("workload" = 'image_generation' AND "model_kind" = 'image')
    );

COMMIT;
